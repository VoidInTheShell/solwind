// 调试页：沿用 SnowLuma 开发者工具的四个子页（测试台 / 消息构建 / 实时活动 / API 浏览器），
// 对象换成 SolWind 的单个微信账号 + 多个 OneBot 端点。设计见设计文档“调试工具”一节。
// 测试台、消息构建、实时活动始终挂载、用 CSS 切换，保证实时活动的 SSE 不断、未完成的输入不丢。
import * as React from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  AtSign,
  BookOpen,
  ChevronRight,
  Download,
  FileText,
  Film,
  FlaskConical,
  History,
  Image as ImageIcon,
  Link2,
  Loader2,
  MessageSquarePlus,
  Mic,
  Play,
  PlayCircle,
  Plus,
  Quote,
  RadioTower,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Type,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dot, LiveStatus, LiveToggle, LevelBadge, LoadError, Loading, Mono, PageHeader, Reconnecting, fmtBytes, fmtTime } from "@/components/common";
import { api, errorText, useQuery } from "@/lib/api";
import { openStream, type StreamStatus } from "@/lib/sse";
import { onSendStatus, useEndpoints } from "@/lib/session";
import type { Chat, ConfigSnapshot, Endpoint, Page } from "@/lib/types";
import {
  SUPPORT_LABEL,
  categoriesOf,
  type ActionDoc,
  type ActionParam,
  type ActivityRow,
  type InvokeResult,
  type Support,
} from "@/lib/debug-catalog";
import { cn } from "@/lib/utils";
import { Pager } from "@/components/data-table";

type Tab = "tester" | "compose" | "activity" | "api";

export function DebugPage() {
  const [tab, setTab] = React.useState<Tab>("tester");
  const catalog = useQuery(() => api.get<ActionDoc[]>("/api/debug/actions"), []);
  const actions = catalog.data ?? [];
  const pending = !catalog.data && <div className="rounded-lg border bg-card">{catalog.error ? <LoadError error={catalog.error} onRetry={catalog.reload} /> : <Loading />}</div>;
  const [preset, setPreset] = React.useState<{ name: string; nonce: number }>();
  const tryAction = (name: string) => {
    setPreset((p) => ({ name, nonce: (p?.nonce ?? 0) + 1 }));
    setTab("tester");
  };
  return (
    <div className="flex flex-col">
      <PageHeader title="调试" description="接口测试 · 消息构建 · 实时观测 · API 参考。调用走网关的同一个动作分发器，和后端调用结果一致。" />
      <div className="mb-4 flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/8 px-3 py-2 text-sm" role="note">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />
        <span>
          调用<strong className="font-semibold">真实生效</strong>：会真的发消息、撤回、踢人。每次调用都写入运行日志（来源 panel-debug）。
        </span>
      </div>
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          <TabsTrigger value="tester">
            <FlaskConical />
            测试台
          </TabsTrigger>
          <TabsTrigger value="compose">
            <MessageSquarePlus />
            消息构建
          </TabsTrigger>
          <TabsTrigger value="activity">
            <RadioTower />
            实时活动
          </TabsTrigger>
          <TabsTrigger value="api">
            <BookOpen />
            API 浏览器
            <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground tabular in-data-[state=active]:bg-primary-foreground/20 in-data-[state=active]:text-primary-foreground">{actions.length}</span>
          </TabsTrigger>
        </TabsList>
        <TabsContent value="tester" forceMount className="data-[state=inactive]:hidden">
          {pending || <ActionTester preset={preset} actions={actions} />}
        </TabsContent>
        <TabsContent value="compose" forceMount className="data-[state=inactive]:hidden">
          <MessageComposer />
        </TabsContent>
        <TabsContent value="activity" forceMount className="data-[state=inactive]:hidden">
          <LiveActivity />
        </TabsContent>
        <TabsContent value="api">
          {pending || <ApiBrowser onTry={tryAction} actions={actions} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

// —— 共用 ——

function Panel({ title, icon: Icon, actions, children, className }: { title: string; icon?: React.ComponentType<{ className?: string }>; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border bg-card", className)}>
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        {Icon && <Icon className="size-[18px] text-primary" />}
        <h2 className="text-sm font-semibold">{title}</h2>
        <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

function FieldLabel({ label, hint, children }: { label: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

/** ≤3 个短选项的分段按钮（视觉规范：更长的用下拉）。 */
function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div className="inline-flex rounded-lg border bg-card p-0.5" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn("h-8 rounded-md px-3 text-sm whitespace-nowrap", value === o.value ? "bg-primary font-medium text-primary-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Json({ value, className }: { value: unknown; className?: string }) {
  return <pre className={cn("max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap break-all", className)}>{JSON.stringify(value, null, 2)}</pre>;
}

const SUPPORT_LEVEL: Record<Support, "ok" | "warn" | "progress"> = { full: "ok", partial: "warn", ext: "progress" };

function ActionBadges({ doc }: { doc: ActionDoc }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {doc.readOnly ? (
        <span className="inline-flex items-center gap-1 rounded-md border border-ok/25 bg-ok/10 px-2 py-0.5 text-xs font-medium text-ok">
          <ShieldCheck className="size-3.5" />
          只读
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 rounded-md border border-warn/30 bg-warn/12 px-2 py-0.5 text-xs font-medium text-warn">
          <AlertTriangle className="size-3.5" />
          {doc.destructive ? "破坏性" : "有副作用"}
        </span>
      )}
      <LevelBadge level={SUPPORT_LEVEL[doc.support]}>{SUPPORT_LABEL[doc.support]}</LevelBadge>
      {doc.tracksSend && <span className="rounded-md border px-2 py-0.5 text-xs text-muted-foreground">跟踪发送状态</span>}
      <span className="rounded-md border px-2 py-0.5 text-xs text-muted-foreground tabular">{doc.phase}</span>
      {!doc.implemented && <span className="rounded-md border border-dashed px-2 py-0.5 text-xs text-muted-foreground">未实现</span>}
    </div>
  );
}

const identitiesOf = (endpoints: Endpoint[]) => [
  { value: "panel", label: "面板", sub: "不经端点权限和过滤，对外身份为 SolWind" },
  ...endpoints.map((e) => ({ value: e.id, label: e.name, sub: e.enabled ? "套用该端点的权限、过滤和对外身份" : "端点已停用，仍可模拟" })),
];

/** 群和好友候选：取会话列表的前 100 个（GET /api/chats）。群成员没有面板接口，成员号手动填写。 */
type Target = { num: number; name: string; wxid: string };
let targetsCache: Promise<{ groups: Target[]; friends: Target[] }> | null = null;
function useTargets() {
  const [t, setT] = React.useState<{ groups: Target[]; friends: Target[] }>({ groups: [], friends: [] });
  React.useEffect(() => {
    const load = (kind: string) => api.get<Page<Chat>>("/api/chats", { kind, pageSize: 100 }).then((p) => p.items.map((c) => ({ num: c.num, name: c.name, wxid: c.id })));
    targetsCache ??= Promise.all([load("T02"), load("T03"), load("T01")]).then(([a, b, f]) => ({ groups: [...a, ...b], friends: f }));
    targetsCache.then(setT, () => (targetsCache = null));
  }, []);
  return t;
}

// —— 测试台 ——

interface HistoryRec {
  at: number;
  identity: string;
  action: string;
  params: Record<string, unknown>;
  ok: boolean;
  ms: number;
}
const HISTORY_KEY = "solwind.debug.history";
const loadHistory = (): HistoryRec[] => {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
  } catch {
    return [];
  }
};
const saveHistory = (h: HistoryRec[]) => {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(0, 50)));
  } catch {
    /* 存储不可用时只保留在内存 */
  }
};

function buildParams(doc: ActionDoc, fields: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of doc.params) {
    const raw = fields[p.name];
    if (raw === undefined || raw === "") {
      if (p.required) throw new Error(`缺少必填参数 ${p.name}`);
      continue;
    }
    if (p.type === "number") {
      if (!/^\d+$/.test(raw)) throw new Error(`${p.name} 必须是整数`);
      out[p.name] = Number(raw);
    } else if (p.type === "boolean") out[p.name] = raw === "true";
    else if (p.type === "message") {
      try {
        out[p.name] = raw.trim().startsWith("[") ? JSON.parse(raw) : raw;
      } catch {
        throw new Error(`${p.name} 不是合法的消息段 JSON`);
      }
    } else out[p.name] = raw;
  }
  return out;
}

function ParamInput({ p, value, onChange }: { p: ActionParam; value: string; onChange: (v: string) => void }) {
  const targets = useTargets();
  const opts = p.role === "group_id" ? targets.groups : p.role === "user_id" ? targets.friends : [];
  if ((p.role === "group_id" || p.role === "user_id") && opts.length > 0) {
    return (
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={p.name}>
          <SelectValue placeholder={p.role === "group_id" ? "选择群…" : p.role === "user_id" ? "选择好友…" : "选择群成员…"} />
        </SelectTrigger>
        <SelectContent>
          {opts.map((o) => (
            <SelectItem key={o.num} value={String(o.num)}>
              {o.name} <span className="ml-1 font-mono text-xs text-muted-foreground">{o.num} · {o.wxid}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  if (p.role === "file" || p.role === "image" || p.role === "record" || p.role === "video") return <FileSource value={value} onChange={onChange} />;
  if (p.type === "enum" || p.type === "boolean") {
    const values = p.type === "boolean" ? ["true", "false"] : (p.values ?? []);
    return (
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={p.name}>
          <SelectValue placeholder={p.default !== undefined ? `默认 ${String(p.default)}` : "不填"} />
        </SelectTrigger>
        <SelectContent>
          {values.map((v) => (
            <SelectItem key={v} value={v}>
              {v}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  if (p.type === "message") return <Textarea value={value} onChange={(e) => onChange(e.target.value)} rows={4} className="font-mono text-[13px]" placeholder='[{"type":"text","data":{"text":"你好"}}]  或去“消息构建”可视化拼装' />;
  return <Input value={value} onChange={(e) => onChange(e.target.value)} inputMode={p.type === "number" ? "numeric" : undefined} placeholder={p.role === "message_id" ? "可从实时活动里复制" : p.role === "member_id" ? "成员的 OneBot 号" : p.default !== undefined ? `默认 ${String(p.default)}` : undefined} className={p.type === "number" ? "font-mono" : undefined} />;
}

/** 调试上传的上限取 media.upload.maxBytes（0 = 跟随 agent-wechat 报告的上限；非 0 时取两者较小的）。 */
let uploadLimit: Promise<number | null> | null = null;
function useUploadLimit() {
  const [v, setV] = React.useState<number | null | undefined>(undefined);
  React.useEffect(() => {
    uploadLimit ??= api.get<ConfigSnapshot>("/api/config").then(
      (c) => c.values["media.upload.maxBytes"],
      () => {
        uploadLimit = null;
        return null;
      },
    );
    let live = true;
    void uploadLimit.then((n) => live && setV(n));
    return () => {
      live = false;
    };
  }, []);
  return v;
}

/** 文件来源：URL / 网关机器上的白名单路径 / 浏览器上传（先写到网关调试暂存目录）。 */
function FileSource({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [mode, setMode] = React.useState<"url" | "path" | "upload">("url");
  const [uploading, setUploading] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const limit = useUploadLimit();
  const limitText = limit === undefined || limit === null ? "上限取上游媒体上限" : limit === 0 ? "上限跟随上游（agent-wechat 报告的上限）" : `上限 ${fmtBytes(limit)}（且不超过上游上限）`;
  return (
    <div className="flex flex-col gap-2">
      <Segmented label="文件来源" value={mode} onChange={setMode} options={[{ value: "url", label: "URL" }, { value: "path", label: "服务器路径" }, { value: "upload", label: "上传" }]} />
      {mode === "url" && <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="https://… 或 base64://…" className="font-mono text-[13px]" />}
      {mode === "path" && <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="file:///srv/solwind/media/…（须在白名单目录内）" className="font-mono text-[13px]" />}
      {mode === "upload" && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setUploading(true);
              const form = new FormData();
              form.append("file", f, f.name);
              api
                .upload<{ file: string }>("/api/debug/upload", form)
                .then((r) => onChange(r.file), (err) => toast.error("上传失败", { description: errorText(err) }))
                .finally(() => {
                  setUploading(false);
                  e.target.value = "";
                });
            }}
          />
          <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()} disabled={uploading}>
            {uploading ? <Loader2 className="animate-spin" /> : <Upload />}
            选择文件
          </Button>
          {value ? <Mono className="truncate text-xs text-muted-foreground">{value}</Mono> : <span className="text-xs text-muted-foreground">暂存 24 小时；{limitText}</span>}
        </div>
      )}
    </div>
  );
}

const SEND_STAGE_LABEL: Record<string, string> = { queued: "排队中", submitting: "提交中", prepared: "已准备", inflight: "上游处理中", accepted: "微信已接收", failed: "微信拒绝", needs_review: "结果未知", cancelled: "已取消" };

const SEND_SETTLED = new Set(["accepted", "failed", "cancelled", "conflict", "needs_review"]);
/** 缺省的幂等键：调试目录约定为 debug-<uuid>，跟踪发送状态靠它。 */
const debugKey = () => `debug-${crypto.randomUUID()}`;

/** 调用返回时已有的阶段 + 之后状态流推来的 send-status（上游 send.updated / job.updated）。 */
function SendTracker({ stages: initial, sendKey }: { stages: NonNullable<InvokeResult["sendStages"]>; sendKey: string }) {
  const [stages, setStages] = React.useState(initial);
  React.useEffect(() => {
    setStages(initial);
    const started = Date.now() - (initial.at(-1)?.at ?? 0);
    return onSendStatus((s) => {
      if (s.idempotency_key !== sendKey) return;
      const values = s.parts.map((p) => p.progress).filter((p): p is number => typeof p === "number");
      const progress = values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
      setStages((xs) => {
        const at = Date.now() - started;
        const next = { state: s.state, at, ...(progress !== undefined ? { progress } : {}) };
        return xs.at(-1)?.state === s.state ? [...xs.slice(0, -1), next] : [...xs, next];
      });
    });
  }, [initial, sendKey]);
  const step = stages.length - 1;
  const cur = stages[step];
  const done = SEND_SETTLED.has(cur.state);
  return (
    <div className="flex flex-col gap-2 rounded-md border px-3 py-2.5">
      <div className="flex items-center gap-2 text-sm">
        {done ? <Dot level={cur.state === "accepted" ? "ok" : "review"} /> : <Loader2 className="size-4 animate-spin text-progress" />}
        <span className="font-medium">{SEND_STAGE_LABEL[cur.state] ?? cur.state}</span>
        <span className="text-xs text-muted-foreground">来自 send.updated / job.updated</span>
      </div>
      <ol className="flex flex-wrap items-center gap-1 text-xs">
        {stages.map((s, i) => (
          <li key={`${i}-${s.state}`} className="flex items-center gap-1">
            <span className={cn("rounded px-1.5 py-0.5 font-mono", i <= step ? "bg-primary/12 text-primary" : "bg-muted text-muted-foreground")}>{s.state}</span>
            {i < stages.length - 1 && <ChevronRight className="size-3 text-muted-foreground" />}
          </li>
        ))}
      </ol>
      {cur.progress !== undefined && !done && (
        <div className="h-1.5 overflow-hidden rounded bg-muted">
          <div className="h-full bg-progress" style={{ width: `${cur.progress * 100}%` }} />
        </div>
      )}
    </div>
  );
}

function ActionTester({ preset, actions }: { preset?: { name: string; nonce: number }; actions: ActionDoc[] }) {
  const IDENTITIES = identitiesOf(useEndpoints());
  const CATEGORIES = categoriesOf(actions);
  const [identity, setIdentity] = React.useState("panel");
  const [actionName, setActionName] = React.useState("get_login_info");
  const [mode, setMode] = React.useState<"form" | "json">("form");
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [raw, setRaw] = React.useState("{}");
  const [running, setRunning] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [result, setResult] = React.useState<(InvokeResult & { sendKey?: unknown }) | { error: string } | null>(null);
  const [history, setHistory] = React.useState<HistoryRec[]>(loadHistory);
  const [showHistory, setShowHistory] = React.useState(false);

  const doc = actions.find((a) => a.name === actionName);
  React.useEffect(() => {
    if (!preset) return;
    setActionName(preset.name);
    setFields({});
    setMode("form");
    setResult(null);
    setShowHistory(false);
  }, [preset]);

  const blocked = !doc || !doc.implemented;

  const run = () => {
    if (!doc) return;
    let params: Record<string, unknown>;
    try {
      if (mode === "json") {
        const parsed = JSON.parse(raw || "{}");
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("params 必须是对象");
        params = parsed;
      } else params = buildParams(doc, fields);
      if (doc.tracksSend && doc.params.some((p) => p.name === "idempotency_key") && !params.idempotency_key) params = { ...params, idempotency_key: debugKey() };
    } catch (e) {
      setResult({ error: e instanceof Error ? (e.message.startsWith("Unexpected") ? "params JSON 无效" : e.message) : String(e) });
      return;
    }
    setRunning(true);
    setResult(null);
    const started = Date.now();
    api
      .post<InvokeResult>("/api/debug/invoke", { action: doc.name, params, ...(identity === "panel" ? {} : { as_endpoint: identity }) })
      .then(
        (r) => {
          setResult({ ...r, sendKey: params.idempotency_key });
          const rec: HistoryRec = { at: Date.now(), identity, action: doc.name, params, ok: r.response.status === "ok", ms: r.ms };
          const next = [rec, ...history].slice(0, 50);
          setHistory(next);
          saveHistory(next);
        },
        (e) => {
          setResult({ error: errorText(e) });
          const rec: HistoryRec = { at: Date.now(), identity, action: doc.name, params, ok: false, ms: Date.now() - started };
          const next = [rec, ...history].slice(0, 50);
          setHistory(next);
          saveHistory(next);
        },
      )
      .finally(() => setRunning(false));
  };

  const onRun = () => {
    if (doc?.destructive && !confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    run();
  };

  const replay = (h: HistoryRec) => {
    setIdentity(h.identity);
    setActionName(h.action);
    setMode("json");
    setRaw(JSON.stringify(h.params, null, 2));
    setResult(null);
    setShowHistory(false);
  };

  const failed = !!result && ("error" in result || result.response.status !== "ok");

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Panel
        title="Action 测试台"
        icon={FlaskConical}
        actions={
          <Button variant={showHistory ? "secondary" : "ghost"} size="sm" onClick={() => setShowHistory((v) => !v)} aria-pressed={showHistory}>
            <History />
            历史
            {history.length > 0 && <span className="rounded bg-muted px-1.5 text-[11px] tabular">{history.length}</span>}
          </Button>
        }
      >
        {showHistory ? (
          <div className="flex flex-col gap-1">
            {history.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">还没有调用记录。</p>}
            {history.map((h) => (
              <button key={h.at} type="button" onClick={() => replay(h)} className="flex items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-accent">
                <Dot level={h.ok ? "ok" : "error"} />
                <Mono className="min-w-0 flex-1 truncate">{h.action}</Mono>
                <span className="text-xs text-muted-foreground">{IDENTITIES.find((i) => i.value === h.identity)?.label}</span>
                <span className="w-14 text-right text-xs text-muted-foreground tabular">{h.ms} ms</span>
                <span className="w-16 text-right text-xs text-muted-foreground tabular">{fmtTime(new Date(h.at).toISOString())}</span>
                <RotateCcw className="size-3.5 text-muted-foreground" />
              </button>
            ))}
            {history.length > 0 && (
              <Button variant="ghost" size="sm" className="mt-2 self-start text-muted-foreground" onClick={() => { setHistory([]); saveHistory([]); }}>
                <Trash2 />
                清空历史
              </Button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <FieldLabel label="调用身份" hint={IDENTITIES.find((i) => i.value === identity)?.sub}>
                <Select value={identity} onValueChange={setIdentity}>
                  <SelectTrigger aria-label="调用身份">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {IDENTITIES.map((i) => (
                      <SelectItem key={i.value} value={i.value}>
                        {i.value === "panel" ? "面板（不套端点策略）" : `端点 · ${i.label}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FieldLabel>
              <FieldLabel label="Action">
                <Select value={actionName} onValueChange={(v) => { setActionName(v); setFields({}); setResult(null); setConfirming(false); }}>
                  <SelectTrigger aria-label="选择 action" className="font-mono text-[14px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-96">
                    {CATEGORIES.map((c) => (
                      <SelectGroup key={c}>
                        <SelectLabel>{c}</SelectLabel>
                        {actions.filter((a) => a.category === c).map((a) => (
                          <SelectItem key={a.name} value={a.name}>
                            <span className="font-mono">{a.name}</span>
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
              </FieldLabel>
            </div>
            {doc && (
              <div className="flex flex-col gap-2">
                <ActionBadges doc={doc} />
                <p className="text-sm text-muted-foreground">
                  {doc.summary}
                  {doc.note && <span className="text-warn"> · {doc.note}</span>}
                </p>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">参数</span>
              <Segmented label="参数模式" value={mode} onChange={setMode} options={[{ value: "form", label: "表单" }, { value: "json", label: "JSON" }]} />
            </div>
            {mode === "json" ? (
              <Textarea value={raw} onChange={(e) => setRaw(e.target.value)} rows={8} className="font-mono text-[13px]" aria-label="params JSON" />
            ) : doc && doc.params.length > 0 ? (
              <div className="grid gap-3">
                {doc.params.map((p) => (
                  <FieldLabel
                    key={p.name}
                    label={
                      <>
                        <span className="font-mono text-foreground">{p.name}</span>
                        {p.required && <span className="text-error"> *</span>}
                        <span className="ml-1.5 font-normal">{p.type}{p.desc ? ` · ${p.desc}` : ""}</span>
                      </>
                    }
                  >
                    <ParamInput p={p} value={fields[p.name] ?? ""} onChange={(v) => setFields((f) => ({ ...f, [p.name]: v }))} />
                  </FieldLabel>
                ))}
              </div>
            ) : (
              <p className="rounded-md border border-dashed py-4 text-center text-sm text-muted-foreground">无参数</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={onRun} disabled={running || blocked} variant={confirming ? "destructive" : "default"} className="min-w-28">
                {running ? <Loader2 className="animate-spin" /> : <Play />}
                {confirming ? "确认执行" : "执行"}
              </Button>
              {confirming && (
                <Button variant="outline" onClick={() => setConfirming(false)} className="min-w-28">
                  取消
                </Button>
              )}
              {blocked && doc && <span className="text-xs text-muted-foreground">本阶段未实现</span>}
              {confirming && <span className="text-xs text-error">这是破坏性操作，确认后立即生效。</span>}
            </div>
          </div>
        )}
      </Panel>

      <Panel
        title="响应"
        actions={
          result && !("error" in result) ? (
            <>
              <LevelBadge level={failed ? "error" : "ok"}>{String(result.response.status)} · retcode {String(result.response.retcode)}</LevelBadge>
              <span className="text-xs text-muted-foreground tabular">{result.ms} ms</span>
            </>
          ) : null
        }
      >
        {!result && !running && <p className="py-10 text-center text-sm text-muted-foreground">执行后在这里显示 OneBot 响应和本次触发的上游请求。</p>}
        {running && (
          <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            调用中…
          </p>
        )}
        {result && "error" in result && <div className="rounded-md border border-error/30 bg-error/8 px-3 py-2 text-sm text-error">{result.error}</div>}
        {result && !("error" in result) && (
          <div className="flex flex-col gap-4">
            {result.sendStages && <SendTracker stages={result.sendStages} sendKey={String(result.sendKey)} />}
            <Json value={result.response} />
            <div>
              <div className="mb-1.5 text-xs font-medium text-muted-foreground">上游调用（agent-wechat）· {result.upstream.length} 次</div>
              {result.upstream.length === 0 ? (
                <p className="text-xs text-muted-foreground">网关本地处理，未调用上游。</p>
              ) : (
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-[13px]">
                    <thead className="bg-muted/50 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-1.5 text-left font-medium">请求</th>
                        <th className="px-3 py-1.5 text-right font-medium">状态</th>
                        <th className="px-3 py-1.5 text-right font-medium">耗时</th>
                        <th className="px-3 py-1.5 text-left font-medium">Idempotency-Key</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.upstream.map((u, i) => (
                        <tr key={i} className="border-t">
                          <td className="px-3 py-1.5 font-mono whitespace-nowrap">
                            <span className="mr-1.5 text-muted-foreground">{u.method}</span>
                            {u.path}
                          </td>
                          <td className={cn("px-3 py-1.5 text-right font-mono", u.status < 300 ? "text-ok" : "text-error")}>{u.status}</td>
                          <td className="px-3 py-1.5 text-right tabular text-muted-foreground">{u.ms} ms</td>
                          <td className="px-3 py-1.5 font-mono text-xs text-muted-foreground">{u.key ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}

// —— 消息构建 ——

type Seg =
  | { id: number; k: "text"; text: string }
  | { id: number; k: "at"; qq: string }
  | { id: number; k: "reply"; msgId: string }
  | { id: number; k: "image"; file: string; quality: "standard" | "original" }
  | { id: number; k: "record"; file: string }
  | { id: number; k: "video"; file: string }
  | { id: number; k: "file"; file: string; name: string }
  | { id: number; k: "share"; url: string; title: string; desc: string };
type SegKind = Seg["k"];

const SEG_META: Record<SegKind, { label: string; icon: React.ComponentType<{ className?: string }>; group: "common" | "media" | "ext" }> = {
  text: { label: "文本", icon: Type, group: "common" },
  at: { label: "@", icon: AtSign, group: "common" },
  reply: { label: "引用", icon: Quote, group: "common" },
  image: { label: "图片", icon: ImageIcon, group: "media" },
  record: { label: "语音", icon: Mic, group: "media" },
  video: { label: "视频", icon: Film, group: "media" },
  file: { label: "文件", icon: FileText, group: "media" },
  share: { label: "链接卡片", icon: Link2, group: "ext" },
};

let segSeq = 1;
const blank = (k: SegKind): Seg => {
  const id = segSeq++;
  switch (k) {
    case "text": return { id, k, text: "" };
    case "at": return { id, k, qq: "" };
    case "reply": return { id, k, msgId: "" };
    case "image": return { id, k, file: "", quality: "standard" };
    case "file": return { id, k, file: "", name: "" };
    case "share": return { id, k, url: "", title: "", desc: "" };
    default: return { id, k, file: "" } as Seg;
  }
};

function toOneBot(segs: Seg[]) {
  return segs.map((s) => {
    switch (s.k) {
      case "text": return { type: "text", data: { text: s.text } };
      case "at": return { type: "at", data: { qq: s.qq } };
      case "reply": return { type: "reply", data: { id: s.msgId } };
      case "image": return { type: "image", data: { file: s.file, ...(s.quality === "original" ? { wechat_quality: "original" } : {}) } };
      case "file": return { type: "file", data: { file: s.file, name: s.name } };
      case "share": return { type: "share", data: { url: s.url, title: s.title, content: s.desc } };
      default: return { type: s.k, data: { file: s.file } };
    }
  });
}

/** 拆分规则：连续的 text/at/reply 合成一条文本发送；每个媒体段、链接卡片各自一条。 */
function splitSends(segs: Seg[]) {
  const out: { kind: string; segs: Seg[] }[] = [];
  for (const s of segs) {
    const textual = s.k === "text" || s.k === "at" || s.k === "reply";
    const last = out[out.length - 1];
    if (textual && last?.kind === "text") last.segs.push(s);
    else out.push({ kind: textual ? "text" : s.k, segs: [s] });
  }
  return out;
}

function validate(segs: Seg[], target: { kind: "group" | "private"; id: string }) {
  const errs: string[] = [];
  if (!target.id) errs.push("请选择发送目标");
  if (segs.length === 0) errs.push("消息为空");
  splitSends(segs).forEach((g, i) => {
    if (g.kind === "text" && g.segs.some((s) => s.k === "reply") && !g.segs.some((s) => s.k === "text" && s.text.trim())) errs.push(`第 ${i + 1} 条：引用只能跟文本一起发`);
  });
  if (target.kind === "private" && segs.some((s) => s.k === "at")) errs.push("私聊里不能 @");
  for (const s of segs) {
    if ((s.k === "image" || s.k === "record" || s.k === "video" || s.k === "file") && !s.file) errs.push(`${SEG_META[s.k].label}段缺少文件`);
    if (s.k === "share" && (!s.url || !s.title)) errs.push("链接卡片需要 URL 和标题");
    if (s.k === "at" && !/^\d+$/.test(s.qq)) errs.push("@ 段需要成员的 OneBot 号");
  }
  return [...new Set(errs)];
}

function SegEditor({ seg, onChange, isGroup }: { seg: Seg; onChange: (s: Seg) => void; isGroup: boolean }) {
  switch (seg.k) {
    case "text":
      return <Textarea value={seg.text} onChange={(e) => onChange({ ...seg, text: e.target.value })} rows={2} placeholder="文本内容" />;
    case "at":
      // 群成员没有面板接口：直接填成员的 OneBot 号
      return <Input value={seg.qq} onChange={(e) => onChange({ ...seg, qq: e.target.value.trim() })} disabled={!isGroup} placeholder={isGroup ? "成员的 OneBot 号" : "私聊不能 @"} className="font-mono" inputMode="numeric" />;
    case "reply":
      return <Input value={seg.msgId} onChange={(e) => onChange({ ...seg, msgId: e.target.value })} placeholder="被引用的 message_id" className="font-mono" inputMode="numeric" />;
    case "image":
      return (
        <div className="flex flex-col gap-2">
          <FileSource value={seg.file} onChange={(v) => onChange({ ...seg, file: v })} />
          <Segmented label="图片质量" value={seg.quality} onChange={(v) => onChange({ ...seg, quality: v })} options={[{ value: "standard", label: "标准" }, { value: "original", label: "原图" }]} />
        </div>
      );
    case "file":
      return (
        <div className="flex flex-col gap-2">
          <FileSource value={seg.file} onChange={(v) => onChange({ ...seg, file: v })} />
          <Input value={seg.name} onChange={(e) => onChange({ ...seg, name: e.target.value })} placeholder="显示的文件名（可选）" />
        </div>
      );
    case "share":
      return (
        <div className="grid gap-2">
          <Input value={seg.url} onChange={(e) => onChange({ ...seg, url: e.target.value })} placeholder="https://…（必填）" className="font-mono text-[13px]" />
          <Input value={seg.title} onChange={(e) => onChange({ ...seg, title: e.target.value })} placeholder="标题（必填）" />
          <Input value={seg.desc} onChange={(e) => onChange({ ...seg, desc: e.target.value })} placeholder="描述（可选）" />
        </div>
      );
    default:
      return <FileSource value={seg.file} onChange={(v) => onChange({ ...seg, file: v } as Seg)} />;
  }
}

function segPreview(s: Seg) {
  switch (s.k) {
    case "text": return s.text || "（空文本）";
    case "at": return `@${s.qq || "?"} `;
    case "reply": return `[引用 ${s.msgId || "?"}] `;
    case "share": return `[链接] ${s.title || s.url}`;
    case "image": return `[图片${s.quality === "original" ? "·原图" : ""}]`;
    default: return `[${SEG_META[s.k].label}] ${("file" in s && s.file.split("/").pop()) || ""}`;
  }
}

function MessageComposer() {
  const { groups: GROUPS, friends: FRIENDS } = useTargets();
  const [kind, setKind] = React.useState<"group" | "private">("group");
  const [target, setTarget] = React.useState("");
  const [segs, setSegs] = React.useState<Seg[]>([{ id: segSeq++, k: "text", text: "" }]);
  const [sending, setSending] = React.useState(false);
  const [result, setResult] = React.useState<(InvokeResult & { sendKey: string }) | null>(null);
  const [showJson, setShowJson] = React.useState(false);

  const list = kind === "group" ? GROUPS : FRIENDS;
  const errs = validate(segs, { kind, id: target });
  const groups = splitSends(segs);
  const payload = { [kind === "group" ? "group_id" : "user_id"]: Number(target), message: toOneBot(segs) };

  const update = (s: Seg) => setSegs((xs) => xs.map((x) => (x.id === s.id ? s : x)));
  const move = (i: number, d: -1 | 1) => setSegs((xs) => {
    const j = i + d;
    if (j < 0 || j >= xs.length) return xs;
    const next = [...xs];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });

  const send = () => {
    setSending(true);
    setResult(null);
    const sendKey = debugKey();
    api
      .post<InvokeResult>("/api/debug/invoke", { action: kind === "group" ? "send_group_msg" : "send_private_msg", params: { ...payload, idempotency_key: sendKey } })
      .then(
        (r) => {
          setResult({ ...r, sendKey });
          if (r.response.status === "ok") toast.success(`已提交 ${groups.length} 条微信发送`);
          else toast.error("发送失败", { description: `retcode ${String(r.response.retcode)}${"wording" in r.response && r.response.wording ? ` · ${String(r.response.wording)}` : ""}` });
        },
        (e) => toast.error("发送失败", { description: errorText(e) }),
      )
      .finally(() => setSending(false));
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
      <Panel title="消息构建" icon={MessageSquarePlus}>
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-end">
            <FieldLabel label="目标类型">
              <Segmented label="目标类型" value={kind} onChange={(v) => { setKind(v); setTarget(String((v === "group" ? GROUPS : FRIENDS)[0]?.num ?? "")); }} options={[{ value: "group", label: "群聊" }, { value: "private", label: "私聊" }]} />
            </FieldLabel>
            <FieldLabel label={kind === "group" ? "群" : "好友"}>
              <Select value={target} onValueChange={setTarget}>
                <SelectTrigger aria-label="发送目标">
                  <SelectValue placeholder="选择目标…" />
                </SelectTrigger>
                <SelectContent>
                  {list.map((c) => (
                    <SelectItem key={c.num} value={String(c.num)}>
                      {c.name} <span className="ml-1 font-mono text-xs text-muted-foreground">{c.num}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FieldLabel>
          </div>

          <ol className="flex flex-col gap-2">
            {segs.map((s, i) => {
              const M = SEG_META[s.k];
              return (
                <li key={s.id} className="flex gap-2 rounded-md border bg-background p-2.5">
                  <div className="flex w-16 shrink-0 flex-col items-start gap-1 pt-1">
                    <span className="inline-flex items-center gap-1 text-xs font-medium">
                      <M.icon className="size-3.5 text-primary" />
                      {M.label}
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">{s.k}</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <SegEditor seg={s} onChange={update} isGroup={kind === "group"} />
                  </div>
                  <div className="flex shrink-0 flex-col gap-0.5">
                    <Button variant="ghost" size="icon-sm" className="size-7" onClick={() => move(i, -1)} disabled={i === 0} aria-label="上移"><ArrowUp className="size-3.5" /></Button>
                    <Button variant="ghost" size="icon-sm" className="size-7" onClick={() => move(i, 1)} disabled={i === segs.length - 1} aria-label="下移"><ArrowDown className="size-3.5" /></Button>
                    <Button variant="ghost" size="icon-sm" className="size-7 text-muted-foreground hover:text-error" onClick={() => setSegs((xs) => xs.filter((x) => x.id !== s.id))} aria-label="删除"><Trash2 className="size-3.5" /></Button>
                  </div>
                </li>
              );
            })}
            {segs.length === 0 && <li className="rounded-md border border-dashed py-6 text-center text-sm text-muted-foreground">从下方添加消息段</li>}
          </ol>

          <div className="flex flex-col gap-2">
            {(["common", "media", "ext"] as const).map((g) => (
              <div key={g} className="flex flex-wrap items-center gap-1.5">
                <span className="w-12 text-xs text-muted-foreground">{{ common: "常用", media: "媒体", ext: "扩展" }[g]}</span>
                {(Object.keys(SEG_META) as SegKind[]).filter((k) => SEG_META[k].group === g).map((k) => {
                  const M = SEG_META[k];
                  return (
                    <Button key={k} variant="outline" size="sm" onClick={() => setSegs((xs) => [...xs, blank(k)])}>
                      <Plus className="size-3.5" />
                      <M.icon />
                      {M.label}
                    </Button>
                  );
                })}
              </div>
            ))}
            <p className="text-xs text-muted-foreground">微信没有合并转发、QQ 表情、戳一戳、JSON/XML 卡片和位置发送，这些段不提供。</p>
          </div>
        </div>
      </Panel>

      <Panel
        title="预览"
        actions={<span className="text-xs text-muted-foreground">将拆成 <strong className="text-foreground tabular">{groups.length}</strong> 条微信发送</span>}
      >
        <div className="flex flex-col gap-4">
          <ol className="flex flex-col gap-2">
            {groups.map((g, i) => (
              <li key={i} className="flex items-start gap-2">
                <span className="mt-1.5 w-5 shrink-0 text-right font-mono text-xs text-muted-foreground">#{i}</span>
                <div className="min-w-0 flex-1 rounded-lg rounded-tl-sm bg-primary/10 px-3 py-2 text-sm break-words">
                  {g.segs.map((s) => (
                    <span key={s.id} className={cn(s.k === "at" && "text-primary", s.k === "reply" && "text-muted-foreground")}>{segPreview(s)}</span>
                  ))}
                  <div className="mt-1 font-mono text-[11px] text-muted-foreground">sends {"{"}kind: {g.kind === "text" ? "text" : g.kind === "record" ? "voice" : g.kind}{"}"}</div>
                </div>
              </li>
            ))}
          </ol>
          {errs.length > 0 && (
            <ul className="flex flex-col gap-1 rounded-md border border-error/30 bg-error/8 px-3 py-2 text-sm text-error">
              {errs.map((e) => <li key={e}>{e}</li>)}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={send} disabled={errs.length > 0 || sending} className="min-w-28">
              {sending ? <Loader2 className="animate-spin" /> : <Send />}
              发送
            </Button>
            <Button variant="outline" onClick={() => setShowJson((v) => !v)} aria-pressed={showJson} className="min-w-28">
              {showJson ? "隐藏" : "查看"} OneBot JSON
            </Button>
            <span className="font-mono text-xs text-muted-foreground">{kind === "group" ? "send_group_msg" : "send_private_msg"}</span>
          </div>
          {showJson && <Json value={payload} />}
          {result?.sendStages && <SendTracker stages={result.sendStages} sendKey={result.sendKey} />}
          {result && <Json value={result.response} />}
        </div>
      </Panel>
    </div>
  );
}

// —— 实时活动 ——

const STREAM_CAP = 300;
const KIND_LABEL: Record<ActivityRow["kind"], string> = { upstream: "上游", event: "事件", action: "调用" };
const KIND_CLASS: Record<ActivityRow["kind"], string> = {
  upstream: "bg-waiting/10 text-waiting border-waiting/25",
  event: "bg-progress/10 text-progress border-progress/25",
  action: "bg-primary/10 text-primary border-primary/25",
};

const PAGE_SIZES = [20, 50, 100];

/** 按 id 去重并保持新的在前（重连时服务端在 ready 之后重放保留的记录）。 */
const mergeRows = (add: ActivityRow[], rows: ActivityRow[]) => {
  const seen = new Set<number>();
  return [...add, ...rows].filter((r) => !seen.has(r.id) && (seen.add(r.id), true)).sort((x, y) => y.id - x.id);
};

function LiveActivity() {
  const endpoints = useEndpoints();
  const [rows, setRows] = React.useState<ActivityRow[]>([]);
  const [pending, setPending] = React.useState<ActivityRow[]>([]);
  const [paused, setPaused] = React.useState(false);
  const [kind, setKind] = React.useState("all");
  const [ep, setEp] = React.useState("all");
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState<Set<number>>(new Set());
  const [dropped, setDropped] = React.useState(0);
  const [size, setSize] = React.useState(PAGE_SIZES[0]);
  const [page, setPage] = React.useState(0);
  const [status, setStatus] = React.useState<StreamStatus>("connecting");
  const scrollRef = React.useRef<HTMLDivElement>(null);

  // 页面打开期间一直接收（SSE 不断）；新记录先进缓冲。
  React.useEffect(() => {
    const add = (d: unknown) => setPending((p) => [d as ActivityRow, ...p]);
    return openStream(
      () => "/api/debug/stream",
      { ready: () => undefined, upstream: add, event: add, action: add, dropped: (d) => setDropped((n) => n + (d as { count: number }).count) },
      setStatus,
    );
  }, []);

  const flush = React.useCallback(() => {
    setPending((p) => {
      if (p.length) {
        setRows((r) => {
          const next = mergeRows(p, r);
          if (next.length > STREAM_CAP) setDropped((d) => d + next.length - STREAM_CAP);
          return next.slice(0, STREAM_CAP);
        });
      }
      return [];
    });
  }, []);

  // 未暂停且在第一页时新记录直接并入（只更新列表区域）。翻到后面的页等同暂停，避免正在看的内容移位。
  const frozen = paused || page > 0;
  React.useEffect(() => {
    if (!frozen && pending.length) flush();
  }, [frozen, pending, flush]);

  const filtered = rows.filter(
    (r) =>
      (kind === "all" || r.kind === kind) &&
      (ep === "all" || r.endpoint === ep || r.endpoint === endpoints.find((e) => e.id === ep)?.name) &&
      (!q || r.label.includes(q) || r.summary.includes(q) || r.cursor === q || JSON.stringify(r.payload).includes(q)),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / size));
  const cur = Math.min(page, pages - 1);
  const view = filtered.slice(cur * size, cur * size + size);

  React.useEffect(() => {
    setPage(0);
  }, [kind, ep, q]);

  const goPage = (p: number) => {
    setPage(p);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `solwind-activity-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const toggle = (id: number) => setOpen((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3">
        <LiveStatus paused={frozen} />
        {status === "reconnecting" && <Reconnecting />}
        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger className="w-32" aria-label="类型">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部类型</SelectItem>
            <SelectItem value="upstream">上游事件</SelectItem>
            <SelectItem value="event">OneBot 事件</SelectItem>
            <SelectItem value="action">动作调用</SelectItem>
          </SelectContent>
        </Select>
        <Select value={ep} onValueChange={setEp}>
          <SelectTrigger className="w-32" aria-label="端点">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部端点</SelectItem>
            {endpoints.map((e) => (
              <SelectItem key={e.id} value={e.id}>
                {e.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative min-w-40 flex-1">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索 action、事件、cursor 或内容" className="pl-8" />
        </div>
        <LiveToggle paused={frozen} pending={pending.length} onChange={(p) => { setPaused(p); if (!p) goPage(0); }} />
        <Button variant="outline" size="sm" onClick={() => { setRows([]); setPending([]); setDropped(0); setPage(0); }} className="min-w-20">
          <Trash2 />
          清空
        </Button>
        <Button variant="outline" size="sm" onClick={exportJson} className="min-w-20">
          <Download />
          导出
        </Button>
      </div>
      <p className="px-1 text-xs text-muted-foreground">
        只在本页打开时接收，最多保留 {STREAM_CAP} 条，新的在前；浏览器跟不上时网关丢帧并标注丢弃数。持久的每端点记录在端点卡片的“日志”里。
        {dropped > 0 && <span className="ml-1 text-warn">已丢弃 {dropped} 条。</span>}
      </p>
      <div className="flex h-[640px] flex-col overflow-hidden rounded-lg border bg-card">
                <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
          {view.map((r) => {
            const isOpen = open.has(r.id);
            const linked = r.kind === "upstream" && r.cursor ? rows.filter((x) => x.kind === "event" && x.cursor === r.cursor).length : 0;
            return (
              <div key={r.id} className="border-b last:border-b-0">
                <button type="button" onClick={() => toggle(r.id)} className="flex h-10 w-full items-center gap-3 px-3 text-left hover:bg-accent/50">
                  <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
                  <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground tabular">{fmtTime(r.at)}</span>
                  <span className={cn("w-11 shrink-0 rounded border px-1 text-center text-[11px] font-medium", KIND_CLASS[r.kind])}>{KIND_LABEL[r.kind]}</span>
                  <span className="w-24 shrink-0 truncate text-xs text-muted-foreground">{r.endpoint ?? "agent-wechat"}</span>
                  <Mono className="w-44 shrink-0 truncate">{r.label}</Mono>
                  <span className="min-w-0 flex-1 truncate text-sm">{r.summary}</span>
                  {r.kind === "action" && (
                    <span className={cn("shrink-0 text-xs tabular", r.ok ? "text-muted-foreground" : "text-error")}>{r.ok ? `${r.ms} ms` : "失败"}</span>
                  )}
                </button>
                {isOpen && (
                  <div className="flex flex-col gap-2 px-3 pb-3 pl-10">
                    {r.cursor && (
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        cursor <Mono className="text-xs">{r.cursor}</Mono>
                        {r.kind === "upstream" && linked > 0 && (
                          <Button variant="link" size="sm" className="h-auto px-0 text-xs" onClick={() => { setQ(r.cursor!); setKind("event"); }}>
                            查看它生成的 {linked} 条 OneBot 事件
                          </Button>
                        )}
                        {r.kind === "event" && (
                          <Button variant="link" size="sm" className="h-auto px-0 text-xs" onClick={() => { setQ(r.cursor!); setKind("upstream"); }}>
                            查看来源上游事件
                          </Button>
                        )}
                      </div>
                    )}
                    <Json value={r.payload} className="max-h-72" />
                  </div>
                )}
              </div>
            );
          })}
          {view.length === 0 && (status === "connecting" ? <Loading /> : <div className="py-10 text-center text-sm text-muted-foreground">{rows.length ? "没有符合条件的记录。" : "等待活动…"}</div>)}
        </div>
        <Pager total={filtered.length} page={cur} size={size} sizes={PAGE_SIZES} onPage={goPage} onSize={setSize} className="shrink-0" />
      </div>
    </div>
  );
}

// —— API 浏览器 ——

function ApiBrowser({ onTry, actions: ACTIONS }: { onTry: (name: string) => void; actions: ActionDoc[] }) {
  const CATEGORIES = categoriesOf(ACTIONS);
  const [q, setQ] = React.useState("");
  const [cat, setCat] = React.useState("all");
  const [support, setSupport] = React.useState("all");
  const [open, setOpen] = React.useState<string | null>(null);
  const list = ACTIONS.filter(
    (a) =>
      (cat === "all" || a.category === cat) &&
      (support === "all" || a.support === support) &&
      (!q || a.name.includes(q) || a.aliases.some((x) => x.includes(q)) || a.summary.includes(q) || (a.upstream ?? "").includes(q)),
  );
  const counts = (Object.keys(SUPPORT_LABEL) as Support[]).map((s) => [s, ACTIONS.filter((a) => a.support === s).length] as const);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3">
        <div className="relative min-w-48 flex-1">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索 action、别名、说明或上游路由" className="pl-8" />
        </div>
        <Select value={cat} onValueChange={setCat}>
          <SelectTrigger className="w-36" aria-label="分类">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部分类</SelectItem>
            {CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={support} onValueChange={setSupport}>
          <SelectTrigger className="w-36" aria-label="支持度">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部支持度</SelectItem>
            {counts.map(([s, n]) => <SelectItem key={s} value={s}>{SUPPORT_LABEL[s]} · {n}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <p className="px-1 text-xs text-muted-foreground">目录来自 GET /api/debug/actions，和测试台、实际分发器同源，不手写文档。微信无此能力的动作不列出（调用仍返回 1404）。</p>
      {CATEGORIES.filter((c) => list.some((a) => a.category === c)).map((c) => (
        <section key={c} className="flex flex-col gap-1.5">
          <h3 className="px-1 pt-2 text-xs font-medium tracking-wider text-muted-foreground uppercase">{c}</h3>
          {list.filter((a) => a.category === c).map((a) => {
            const isOpen = open === a.name;
            const canTry = a.implemented;
            return (
              <div key={a.name} className="rounded-lg border bg-card">
                <button type="button" onClick={() => setOpen(isOpen ? null : a.name)} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left">
                  <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
                  <Mono className="shrink-0 font-medium">{a.name}</Mono>
                  {a.readOnly ? <ShieldCheck className="size-3.5 shrink-0 text-ok" aria-label="只读" /> : <span className="size-1.5 shrink-0 rounded-full bg-warn" title="有副作用" />}
                  <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{a.summary}</span>
                  <LevelBadge level={SUPPORT_LEVEL[a.support]}>{SUPPORT_LABEL[a.support]}</LevelBadge>
                  <span className="hidden w-10 text-right text-xs text-muted-foreground tabular sm:inline">{a.phase}</span>
                </button>
                {isOpen && (
                  <div className="flex flex-col gap-3 border-t px-4 py-3 text-sm">
                    <ActionBadges doc={a} />
                    {a.aliases.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        别名：{a.aliases.map((x) => <code key={x} className="ml-1 font-mono">{x}</code>)}
                      </p>
                    )}
                    {a.note && <p className="text-warn">{a.note}</p>}
                    {a.upstream && (
                      <p className="text-xs text-muted-foreground">
                        上游：<Mono className="text-xs text-foreground">{a.upstream}</Mono>
                      </p>
                    )}
                    {a.params.length > 0 && (
                      <div className="overflow-x-auto rounded-md border">
                        <table className="w-full text-[13px]">
                          <thead className="bg-muted/50 text-xs text-muted-foreground">
                            <tr>
                              <th className="px-3 py-1.5 text-left font-medium">参数</th>
                              <th className="px-3 py-1.5 text-left font-medium">类型</th>
                              <th className="px-3 py-1.5 text-left font-medium">必填</th>
                              <th className="px-3 py-1.5 text-left font-medium">说明</th>
                            </tr>
                          </thead>
                          <tbody>
                            {a.params.map((p) => (
                              <tr key={p.name} className="border-t">
                                <td className="px-3 py-1.5 font-mono">{p.name}</td>
                                <td className="px-3 py-1.5 font-mono text-muted-foreground">{p.type}{p.role ? ` · ${p.role}` : ""}</td>
                                <td className="px-3 py-1.5">{p.required ? "是" : "—"}</td>
                                <td className="px-3 py-1.5 text-muted-foreground">{p.desc ?? (p.values ? p.values.join(" / ") : "—")}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {a.returns && (
                      <p className="text-xs text-muted-foreground">
                        返回：<Mono className="text-xs text-foreground">{a.returns}</Mono>
                      </p>
                    )}
                    <div>
                      <Button size="sm" variant={canTry ? "default" : "outline"} disabled={!canTry} onClick={() => onTry(a.name)} className="min-w-24">
                        <PlayCircle />
                        {canTry ? "试一下" : "未实现"}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      ))}
      {list.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">没有匹配的 action。</p>}
    </div>
  );
}
