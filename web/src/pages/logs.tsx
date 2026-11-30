import * as React from "react";
import { ArrowDownToLine, Search, WrapText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LiveStatus, LiveToggle, Loading, PageHeader, Reconnecting, fmtTime } from "@/components/common";
import { Pager } from "@/components/data-table";
import { api } from "@/lib/api";
import { openStream, type StreamStatus } from "@/lib/sse";
import type { LogLine, Page } from "@/lib/types";
import { cn } from "@/lib/utils";
import { pref } from "@/lib/preferences";

const LEVELS: LogLine["level"][] = ["debug", "info", "warn", "error"];
const LEVEL_CLASS: Record<LogLine["level"], string> = {
  debug: "text-muted-foreground",
  info: "text-progress",
  warn: "text-warn",
  error: "text-error",
};
const SOURCE_LABEL: Record<LogLine["source"], string> = {
  native: "上游",
  pipeline: "入站管线",
  endpoint: "端点",
  media: "媒体",
  manager: "管理面板",
  "panel-debug": "调试",
};
const PAGE_SIZES = [50, 100, 200];
const FETCH_SIZE = 100;
const keyOf = (l: LogLine) => `${l.at}|${l.level}|${l.source}|${l.text}`;
/** 后端日志环最多 3000 条；浏览器保留同样多。 */
const CAP = 3000;

/**
 * 日志流：每次（重新）连接用 after=最后一条的时间续上；ready 只带第一页，其余历史按页补齐。
 * 列表按时间正序（旧 → 新），按内容去重。
 */
function useLogStream() {
  const [all, setAll] = React.useState<LogLine[] | null>(null);
  const [pending, setPending] = React.useState<LogLine[]>([]);
  const [status, setStatus] = React.useState<StreamStatus>("connecting");
  const [dropped, setDropped] = React.useState(0);
  const lastAt = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    const merge = (lines: LogLine[]) => {
      if (!lines.length) return;
      const last = lines[lines.length - 1].at;
      if (!lastAt.current || last > lastAt.current) lastAt.current = last;
      setPending((p) => [...p, ...lines]);
    };
    const stop = openStream(
      () => `/api/logs/stream?pageSize=${FETCH_SIZE}${lastAt.current ? `&after=${encodeURIComponent(lastAt.current)}` : ""}`,
      {
        ready: async (d) => {
          const first = d as Page<LogLine>;
          const after = lastAt.current;
          setAll((a) => a ?? []);
          merge(first.items);
          for (let page = 2; (page - 1) * FETCH_SIZE < first.total; page++) {
            try {
              const next = await api.get<Page<LogLine>>("/api/logs", { page, pageSize: FETCH_SIZE, after });
              merge(next.items);
            } catch {
              break; // 补历史失败不影响实时流
            }
          }
        },
        log: (d) => merge([d as LogLine]),
        dropped: (d) => setDropped((n) => n + (d as { count: number }).count),
      },
      setStatus,
    );
    return stop;
  }, []);
  const flush = React.useCallback(() => {
    setPending((p) => {
      if (p.length)
        setAll((a) => {
          const seen = new Set((a ?? []).map(keyOf));
          const add = p.filter((l) => !seen.has(keyOf(l)) && (seen.add(keyOf(l)), true));
          return [...(a ?? []), ...add].sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0)).slice(-CAP);
        });
      return [];
    });
  }, []);
  return { all, pending, flush, status, dropped };
}

export function LogsPage() {
  const { all: loaded, pending, flush, status, dropped } = useLogStream();
  const all = loaded ?? [];
  const [levels, setLevels] = React.useState<LogLine["level"][]>(() => pref<LogLine["level"][]>("preferences.logs.levels", ["info", "warn", "error"]));
  const [source, setSource] = React.useState("all");
  const [q, setQ] = React.useState("");
  const [wrap, setWrap] = React.useState(() => pref("preferences.logs.autoScrollWrap", true));
  const [follow, setFollow] = React.useState(() => pref("preferences.logs.autoScrollWrap", true));
  const [paused, setPaused] = React.useState(false);
  const [size, setSize] = React.useState(PAGE_SIZES[0]);
  const [page, setPage] = React.useState(0);
  const scrollRef = React.useRef<HTMLDivElement>(null);

  // 日志流一直在收，新日志先进缓冲；未暂停时立即并入列表（只更新列表区域），暂停时攒着，继续时一次追加。
  React.useEffect(() => {
    if (!paused && pending.length) flush();
  }, [paused, pending, flush]);

  const rows = all.filter((l) => levels.includes(l.level) && (source === "all" || l.source === source) && (!q || l.text.includes(q)));
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const cur = follow ? pages - 1 : Math.min(page, pages - 1);
  const view = rows.slice(cur * size, cur * size + size);

  React.useEffect(() => {
    if (follow) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [follow, rows.length, cur]);
  React.useEffect(() => {
    setPage(0);
  }, [levels, source, q]);

  const goPage = (p: number) => {
    setFollow(p === pages - 1);
    setPage(p);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="运行日志"
        description="solwind 自身的运行记录，时间正序，新日志追加在最后一页底部。"
        actions={
          <>
            {dropped > 0 && <span className="text-xs text-warn">浏览器跟不上，已丢弃 {dropped} 条</span>}
            {status === "reconnecting" && <Reconnecting />}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3">
        <div className="inline-flex rounded-md border p-0.5">
          {LEVELS.map((l) => {
            const on = levels.includes(l);
            return (
              <button
                key={l}
                aria-pressed={on}
                onClick={() => setLevels(on ? levels.filter((x) => x !== l) : [...levels, l])}
                className={cn("rounded px-2 py-1 font-mono text-xs uppercase", on ? cn("bg-muted font-semibold", LEVEL_CLASS[l]) : "text-muted-foreground/60")}
              >
                {l}
              </button>
            );
          })}
        </div>
        <Select value={source} onValueChange={setSource}>
          <SelectTrigger className="w-36" aria-label="来源">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部来源</SelectItem>
            {Object.entries(SOURCE_LABEL).map(([k, v]) => (
              <SelectItem key={k} value={k}>
                {v}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative min-w-40 flex-1">
          <Search className="absolute top-1/2 left-3 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input id="log-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索日志" className="pl-8" />
        </div>
        <Button variant={wrap ? "secondary" : "ghost"} size="sm" onClick={() => setWrap(!wrap)} aria-pressed={wrap}>
          <WrapText />
          换行
        </Button>
        <Button variant={follow ? "secondary" : "ghost"} size="sm" onClick={() => setFollow(!follow)} aria-pressed={follow}>
          <ArrowDownToLine />
          跟随最新
        </Button>
        <LiveStatus paused={paused} />
        <LiveToggle paused={paused} pending={pending.length} onChange={setPaused} />
      </div>
      <div className="flex h-[640px] flex-col overflow-hidden rounded-lg border bg-card">
                <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto font-mono text-[12.5px] leading-relaxed">
          {view.map((l, i) => (
            <div key={`${l.at}-${i}`} className={cn("flex gap-3 border-b px-4 py-1.5 last:border-b-0", l.level === "error" && "bg-error/5", !wrap && "whitespace-nowrap")}>
              <span className="shrink-0 text-muted-foreground tabular">{fmtTime(l.at)}</span>
              <span className={cn("w-11 shrink-0 font-semibold uppercase", LEVEL_CLASS[l.level])}>{l.level}</span>
              <span className="w-16 shrink-0 font-sans text-xs leading-5 text-muted-foreground">{SOURCE_LABEL[l.source]}</span>
              <span className={cn("min-w-0", wrap && "break-words")}>{l.text}</span>
            </div>
          ))}
          {!loaded && <Loading className="font-sans" />}
          {loaded && view.length === 0 && <div className="px-4 py-10 text-center font-sans text-sm text-muted-foreground">{all.length ? "没有符合条件的日志。" : "还没有日志。"}</div>}
        </div>
        <Pager total={rows.length} page={cur} size={size} sizes={PAGE_SIZES} onPage={goPage} onSize={setSize} className="shrink-0" />
      </div>
    </div>
  );
}
