import * as React from "react";
import { ArrowDownToLine, Search, WrapText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LiveStatus, LiveToggle, PageHeader } from "@/components/common";
import { Pager } from "@/components/data-table";
import { logs, type LogLine } from "@/lib/mock";
import { cn } from "@/lib/utils";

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
};
const PAGE_SIZES = [50, 100, 200];
const REFRESH_MS = 5000;

// MVP：示例日志模板，用来演示分页和自动刷新。真实环境由日志 SSE 推送。
const TEMPLATES: Omit<LogLine, "at">[] = [
  { level: "info", source: "pipeline", text: "E01 message.committed → M01 群聊，写入 3 个端点 outbox" },
  { level: "debug", source: "native", text: "事件流心跳，游标前进" },
  { level: "info", source: "endpoint", text: "MaiBot ← get_group_member_info（Solwind 测试群）14 ms" },
  { level: "info", source: "endpoint", text: "Hermes ← send_group_msg 已提交，等待受理" },
  { level: "info", source: "media", text: "M02 图片 312 KB：令牌链接已签发，1 小时有效" },
  { level: "warn", source: "endpoint", text: "AstrBot 反向 WS 断开，8 秒后重连" },
];
let seq = 0;
/** 示例时间统一写成 +08:00，和 mock 里的日志一致。 */
const cst = (d: Date) => new Date(d.getTime() + 8 * 3600_000).toISOString().replace("Z", "+08:00");
const synth = (at: Date): LogLine => ({ ...TEMPLATES[seq++ % TEMPLATES.length], at: cst(at) });

/** 时间正序（旧 → 新）。初始放约 260 条，覆盖多页。 */
function initialLogs(): LogLine[] {
  const base = Date.parse("2026-11-24T08:13:00+08:00");
  const filler = Array.from({ length: 250 }, (_, i) => synth(new Date(base + i * 75_000)));
  return [...filler, ...[...logs].reverse()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function LogsPage() {
  const [all, setAll] = React.useState<LogLine[]>(initialLogs);
  const [pending, setPending] = React.useState<LogLine[]>([]);
  const [levels, setLevels] = React.useState<LogLine["level"][]>(["info", "warn", "error"]);
  const [source, setSource] = React.useState("all");
  const [q, setQ] = React.useState("");
  const [wrap, setWrap] = React.useState(true);
  const [follow, setFollow] = React.useState(true);
  const [paused, setPaused] = React.useState(false);
  const [size, setSize] = React.useState(PAGE_SIZES[0]);
  const [page, setPage] = React.useState(0);
  const scrollRef = React.useRef<HTMLDivElement>(null);

  // 日志流一直在收，新日志先进缓冲；未暂停时立即并入列表（只更新列表区域），暂停时攒着，继续时一次追加。
  React.useEffect(() => {
    const t = setInterval(() => setPending((p) => [...p, synth(new Date())]), REFRESH_MS);
    return () => clearInterval(t);
  }, []);
  React.useEffect(() => {
    if (!paused && pending.length) {
      setAll((a) => [...a, ...pending]);
      setPending([]);
    }
  }, [paused, pending]);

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
      <PageHeader title="运行日志" description="solwind 自身的运行记录，时间正序，新日志追加在最后一页底部。" />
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
              <span className="shrink-0 text-muted-foreground tabular">{l.at.slice(11, 23)}</span>
              <span className={cn("w-11 shrink-0 font-semibold uppercase", LEVEL_CLASS[l.level])}>{l.level}</span>
              <span className="w-16 shrink-0 font-sans text-xs leading-5 text-muted-foreground">{SOURCE_LABEL[l.source]}</span>
              <span className={cn("min-w-0", wrap && "break-words")}>{l.text}</span>
            </div>
          ))}
          {view.length === 0 && <div className="px-4 py-10 text-center font-sans text-sm text-muted-foreground">没有符合条件的日志。</div>}
        </div>
        <Pager total={rows.length} page={cur} size={size} sizes={PAGE_SIZES} onPage={goPage} onSize={setSize} className="shrink-0" />
      </div>
    </div>
  );
}
