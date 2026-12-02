import * as React from "react";
import { ArrowDownLeft, ArrowUpRight, Check, Gauge, Globe, Loader2, Plus, Radio, ScrollText, Search, Send, Server, Settings2, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { LevelBadge, LoadError, Loading, Mono, PageHeader, Reconnecting, StateBadge, fmtBytes, fmtNum, fmtTime } from "@/components/common";
import { ConfigGroup, ENUM_LABEL, configuredOf, useConfigValues, type Values } from "@/components/config-form";
import { type ConfigItem } from "@/lib/config-schema";
import { ENDPOINT_SECTIONS, allEndpointItemsForKind, visibleEndpointSectionItems } from "@/lib/settings-tree";
import { ENDPOINT_KIND_LABEL } from "@/lib/labels";
import type { Endpoint, EndpointEditor, EndpointKind, EndpointLog, Page } from "@/lib/types";
import { ApiError, api, errorText, seg, useQuery } from "@/lib/api";
import { applyEndpointConfig, removeEndpoint, useLive } from "@/lib/session";
import { confirmDiscard, useLeaveGuard } from "@/lib/leave";
import { cn } from "@/lib/utils";
import { STATE_LEVEL, type Level } from "@/lib/catalog";

type SchemaType = "httpServer" | "httpPost" | "wsServer" | "wsClient";
const TO_SCHEMA: Record<EndpointKind, SchemaType> = { "http-server": "httpServer", "http-post": "httpPost", "ws-server": "wsServer", "ws-reverse": "wsClient" };

const KIND_META: Record<SchemaType, { icon: React.ComponentType<{ className?: string }>; who: string; desc: string }> = {
  wsClient: { icon: Radio, who: "solwind 主动连接后端", desc: "后端开着 WebSocket 服务时用，如 Hermes、AstrBot。" },
  wsServer: { icon: Server, who: "后端连接 solwind", desc: "后端作为 WebSocket 客户端时用，如 MaiBot。" },
  httpServer: { icon: Globe, who: "后端调用 solwind", desc: "后端通过 HTTP 调用 action，适合调试。" },
  httpPost: { icon: Send, who: "solwind 推送给后端", desc: "事件以 HTTP POST 推送，不重试已发出的请求。" },
};

const ep = (k: string) => `endpoints[].${k}`;

/** 后端读回的端点配置 → 表单值。密钥只回 {configured}，表单里留空（留空保存即保留现值）。 */
function formValues(values: EndpointEditor["values"]): Values {
  const out: Values = {};
  for (const [k, v] of Object.entries(values)) out[k] = v !== null && typeof v === "object" && !Array.isArray(v) && "configured" in v ? "" : v;
  return out;
}
/** 只提交改过的项；密钥留空表示保留，列表去掉空行。 */
function patchOf(items: ConfigItem[], values: Values, dirty: Set<string>): Values {
  const out: Values = {};
  for (const i of items) {
    if (!dirty.has(i.key)) continue;
    const v = values[i.key];
    if ((i.secret || i.type === "secret") && v === "") continue;
    out[i.key] = Array.isArray(v) ? v.filter((x) => x !== "") : v;
  }
  return out;
}
const savedToast = (restart: string[]) => toast.success(restart.length ? "已保存，部分设置重启后生效" : "已保存并应用");

function Editor({ endpoint, kind, onClose }: { endpoint: Endpoint | null; kind: SchemaType; onClose: () => void }) {
  const q = useQuery(() => (endpoint ? api.get<EndpointEditor>(`/api/endpoints/${seg(endpoint.id)}`) : Promise.resolve(null)), [endpoint?.id]);
  const loaded = !endpoint || (q.data !== undefined && !q.loading);
  const dirtyRef = React.useRef(false);
  return (
    <Sheet open onOpenChange={(o) => !o && confirmDiscard(dirtyRef.current) && onClose()}>
      <SheetContent className="sm:max-w-4xl">
        {loaded ? (
          <EditorForm key={q.data?.revision ?? "new"} endpoint={endpoint} editor={q.data ?? null} kind={kind} onClose={onClose} onConflict={q.reload} dirtyRef={dirtyRef} />
        ) : (
          <>
            <SheetHeader>
              <SheetTitle>{endpoint?.name}</SheetTitle>
              <SheetDescription>{KIND_META[kind].who}。</SheetDescription>
            </SheetHeader>
            <SheetBody>{q.error ? <LoadError error={q.error} onRetry={q.reload} /> : <Loading />}</SheetBody>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function EditorForm({
  endpoint,
  editor,
  kind,
  onClose,
  onConflict,
  dirtyRef,
}: {
  endpoint: Endpoint | null;
  editor: EndpointEditor | null;
  kind: SchemaType;
  onClose: () => void;
  onConflict: () => void;
  dirtyRef: React.MutableRefObject<boolean>;
}) {
  const all = React.useMemo(() => allEndpointItemsForKind(kind), [kind]);
  const { values, set, dirty, reset } = useConfigValues(all, editor ? formValues(editor.values) : { [ep("name")]: `新${ENUM_LABEL[kind]}`, [ep("type")]: kind });
  const configured = React.useMemo(() => configuredOf(editor?.values as Record<string, unknown> | undefined), [editor?.values]);
  const sections = ENDPOINT_SECTIONS
    .filter((sec) => !sec.tabWhen || sec.tabWhen(kind, values))
    .map((sec) => {
      const vis = visibleEndpointSectionItems(sec, kind, values, !endpoint);
      return { ...sec, common: vis.common, advanced: vis.advanced, items: [...vis.common, ...vis.advanced] };
    })
    .filter((sec) => sec.items.length > 0);
  const [cur, setCur] = React.useState(sections[0].id);
  const [saving, setSaving] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const active = sections.find((s) => s.id === cur) ?? sections[0];
  const Meta = KIND_META[kind];
  useLeaveGuard(dirty.size > 0);
  dirtyRef.current = dirty.size > 0;
  const close = () => confirmDiscard(dirty.size > 0) && onClose();
  const save = async () => {
    setSaving(true);
    try {
      if (editor && endpoint) {
        const r = await api.patch<EndpointEditor>(`/api/endpoints/${seg(endpoint.id)}`, { revision: editor.revision, values: patchOf(all, values, dirty) });
        applyEndpointConfig(r.endpoint);
        savedToast(r.restartRequired);
      } else {
        const r = await api.post<EndpointEditor>("/api/endpoints", { values: { ...patchOf(all, values, dirty), [ep("name")]: values[ep("name")], [ep("type")]: kind } });
        applyEndpointConfig(r.endpoint);
        toast.success("已创建端点", { description: r.endpoint.name });
      }
      reset();
      dirtyRef.current = false;
      onClose();
    } catch (e) {
      toast.error(editor ? "保存失败" : "创建失败", { description: errorText(e) });
      if (e instanceof ApiError && e.status === 409) onConflict();
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!endpoint || !editor) return;
    setSaving(true);
    try {
      await api.del(`/api/endpoints/${seg(endpoint.id)}`, { revision: editor.revision });
      removeEndpoint(endpoint.id);
      toast.success(`已删除端点 ${endpoint.name}`);
      reset();
      onClose();
    } catch (e) {
      toast.error("删除失败", { description: errorText(e) });
      setSaving(false);
    }
  };
  const dirtyIn = (s: (typeof sections)[number]) => s.items.filter((i) => dirty.has(i.key)).length;
  const errors = editor?.applyErrors ?? [];
  return (
    <>
      <SheetHeader>
        <SheetTitle className="flex items-center gap-2">
          <Meta.icon className="size-4 text-primary" />
          {endpoint ? endpoint.name : "新建端点"}
          <span className="rounded bg-primary/10 px-1.5 py-px text-xs font-normal text-primary">{ENUM_LABEL[kind]}</span>
        </SheetTitle>
        <SheetDescription>{Meta.who}。{Meta.desc}</SheetDescription>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav aria-label="端点设置分类" className="flex shrink-0 gap-1 overflow-x-auto border-b bg-muted/30 p-2 sm:w-44 sm:flex-col sm:overflow-y-auto sm:border-r sm:border-b-0">
          {sections.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setCur(s.id)}
              className={cn(
                "flex h-10 shrink-0 items-center justify-between gap-2 rounded-lg px-3 text-left text-[15px] whitespace-nowrap transition-colors",
                s.id === active.id ? "bg-primary font-medium text-primary-foreground shadow-sm" : "text-foreground/80 hover:bg-accent",
              )}
            >
              {s.label}
              {dirtyIn(s) > 0 && <span className="size-1.5 rounded-full bg-warn" title={`${dirtyIn(s)} 项未保存`} />}
            </button>
          ))}
        </nav>
        <SheetBody className="flex-1">
          {errors.length > 0 && (
            <p className="mb-3 rounded-md bg-error/8 px-3 py-2 text-xs text-error">
              {errors.map((x) => `${x.key ? `${x.key}：` : ""}${x.wording}`).join("；")}
            </p>
          )}
          <h3 className="text-sm font-semibold">{active.label}</h3>
          {active.description && <p className="mt-0.5 text-xs text-muted-foreground">{active.description}</p>}
          {active.note && <p className="mt-3 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{active.note}</p>}
          <ConfigGroup
            groupId={`ep:${endpoint?.id ?? "new"}:${active.id}`}
            common={active.common}
            advanced={active.advanced}
            values={values}
            set={set}
            dirty={dirty}
            configured={configured}
          />
        </SheetBody>
      </div>
      <SheetFooter className="justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {endpoint && (
            <>
              <Button variant={confirmDelete ? "destructive" : "outline"} disabled={saving} onClick={() => (confirmDelete ? void remove() : setConfirmDelete(true))}>
                <Trash2 />
                {confirmDelete ? "确认执行" : "删除端点"}
              </Button>
              {confirmDelete && <span className="text-xs text-error">删除后无法恢复，这个后端会立即断开。</span>}
            </>
          )}
          {!confirmDelete && <span className="text-xs text-muted-foreground">{dirty.size ? `${dirty.size} 项未保存` : "没有未保存的修改"}</span>}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => (confirmDelete ? setConfirmDelete(false) : close())}>
            取消
          </Button>
          <Button onClick={() => void save()} disabled={saving || (!!endpoint && dirty.size === 0)}>
            {saving && !confirmDelete && <Loader2 className="animate-spin" />}
            {endpoint ? "保存并应用" : "创建"}
          </Button>
        </div>
      </SheetFooter>
    </>
  );
}

function Picker({ onPick, onClose }: { onPick: (k: SchemaType) => void; onClose: () => void }) {
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>新建端点</SheetTitle>
          <SheetDescription>按机器人的连接方式选择对应类型。</SheetDescription>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-2">
          {(Object.keys(KIND_META) as SchemaType[]).map((k) => {
            const M = KIND_META[k];
            return (
              <button key={k} onClick={() => onPick(k)} className="flex items-start gap-3 rounded-lg border p-3 text-left hover:border-primary/50 hover:bg-accent/40">
                <M.icon className="mt-0.5 size-5 text-primary" />
                <span>
                  <span className="block text-sm font-medium">{ENUM_LABEL[k]}</span>
                  <span className="block text-xs text-muted-foreground">
                    {M.who}。{M.desc}
                  </span>
                </span>
              </button>
            );
          })}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

/** 连接方式的分类色（不表达好坏） */
const KIND_TINT: Record<SchemaType, string> = {
  wsClient: "bg-teal-500/12 text-teal-700 ring-teal-500/25 dark:text-teal-300",
  wsServer: "bg-sky-500/12 text-sky-700 ring-sky-500/25 dark:text-sky-300",
  httpServer: "bg-violet-500/12 text-violet-700 ring-violet-500/25 dark:text-violet-300",
  httpPost: "bg-amber-500/14 text-amber-700 ring-amber-500/25 dark:text-amber-300",
};
const STATE_BAR: Record<Level, string> = {
  ok: "bg-ok",
  progress: "bg-progress",
  waiting: "bg-waiting",
  warn: "bg-warn",
  error: "bg-error",
  review: "bg-review",
  neutral: "bg-neutral/60",
};

function Chip({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "ok" | "off" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs whitespace-nowrap",
        tone === "muted" && "bg-muted text-foreground/75",
        tone === "ok" && "bg-ok/10 text-ok ring-1 ring-ok/20 ring-inset",
        tone === "off" && "text-muted-foreground line-through decoration-muted-foreground/50",
      )}
    >
      {children}
    </span>
  );
}

const RESULT: Record<EndpointLog["result"], { label: string; level: Level }> = {
  ok: { label: "成功", level: "ok" },
  filtered: { label: "已过滤", level: "neutral" },
  pending: { label: "排队中", level: "progress" },
  unknown: { label: "结果未知", level: "review" },
  failed: { label: "失败", level: "error" },
  info: { label: "连接", level: "neutral" },
};
const KIND_LABEL: Record<EndpointLog["kind"], string> = { event: "事件推送", action: "动作调用", conn: "连接" };

/** 单个端点的发送日志：solwind → 后端的事件、后端 → solwind 的 action、连接变化。 */
const LOG_PAGE = 100;
function EndpointLogSheet({ e, onClose }: { e: Endpoint; onClose: () => void }) {
  const [kind, setKind] = React.useState("all");
  const [result, setResult] = React.useState("all");
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  const logs = useQuery(
    () => api.get<Page<EndpointLog>>(`/api/endpoints/${seg(e.id)}/logs`, { pageSize: LOG_PAGE, q: query, kind: kind === "all" ? undefined : kind, result: result === "all" ? undefined : result }),
    [e.id, kind, result, query],
  );
  const rows = logs.data?.items ?? [];
  const filtering = kind !== "all" || result !== "all" || !!query;
  const M = KIND_META[TO_SCHEMA[e.kind]];
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <M.icon className="size-4 text-primary" />
            {e.name} · 发送日志
            <StateBadge domain="endpoint" state={e.state} />
          </SheetTitle>
          <SheetDescription>
            推给 {e.backend} 的事件、它调用的动作和连接变化，最新在上。{ENDPOINT_KIND_LABEL[e.kind]} → <Mono>{e.target}</Mono>
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-wrap items-center gap-2 border-b px-5 py-3">
          <div className="relative min-w-40 flex-1">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(x) => setQ(x.target.value)} placeholder="搜索动作、会话或内容" className="pl-8" />
          </div>
          <Select value={kind} onValueChange={setKind}>
            <SelectTrigger className="w-32" aria-label="类型">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部类型</SelectItem>
              {Object.entries(KIND_LABEL).map(([k, v]) => (
                <SelectItem key={k} value={k}>
                  {v}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={result} onValueChange={setResult}>
            <SelectTrigger className="w-32" aria-label="结果">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部结果</SelectItem>
              {(["ok", "filtered", "pending", "unknown", "failed"] as const).map((k) => (
                <SelectItem key={k} value={k}>
                  {RESULT[k].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <SheetBody className="p-0">
          {logs.error && !logs.data ? (
            <LoadError error={logs.error} onRetry={logs.reload} />
          ) : !logs.data ? (
            <Loading />
          ) : (
          <ul className="divide-y">
            {rows.map((l, i) => (
              <li key={i} className={cn("flex gap-3 px-5 py-2.5", l.result === "failed" && "bg-error/4", l.result === "unknown" && "bg-review/5")}>
                <Mono className="w-[4.5rem] shrink-0 pt-px text-xs text-muted-foreground">{fmtTime(l.at)}</Mono>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground")}>
                      {l.kind === "event" ? <ArrowUpRight className="size-3.5" /> : l.kind === "action" ? <ArrowDownLeft className="size-3.5" /> : <Radio className="size-3.5" />}
                      {KIND_LABEL[l.kind]}
                    </span>
                    <Mono className="text-[13px] font-medium">{l.name}</Mono>
                    {l.result !== "info" && <LevelBadge level={RESULT[l.result].level}>{RESULT[l.result].label}</LevelBadge>}
                    {l.ms != null && <span className="ml-auto text-xs text-muted-foreground tabular">{l.ms} ms</span>}
                  </div>
                  <div className="mt-0.5 truncate text-sm" title={l.summary}>
                    {l.summary}
                  </div>
                  {l.detail && <div className="mt-0.5 text-xs text-muted-foreground">{l.detail}</div>}
                </div>
              </li>
            ))}
            {rows.length === 0 && <li className="px-5 py-12 text-center text-sm text-muted-foreground">{filtering ? "没有符合条件的记录。" : "这个端点还没有发送记录。"}</li>}
          </ul>
          )}
        </SheetBody>
        <SheetFooter className="justify-between">
          <span className="text-xs text-muted-foreground">{logs.data ? `${rows.length} / ${fmtNum(logs.data.total)} 条` : "—"}</span>
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: "warn" | "error" }) {
  return (
    <div className="min-w-0 px-3 py-1.5">
      <div className="truncate text-xs text-muted-foreground">{label}</div>
      <div className={cn("text-[15px] leading-6 font-semibold tabular", tone === "warn" && "text-warn", tone === "error" && "text-error")}>{value}</div>
    </div>
  );
}

function EndpointCard({ e, toggling, onToggle, onEdit, onLogs }: { e: Endpoint; toggling: boolean; onToggle: (v: boolean) => void; onEdit: () => void; onLogs: () => void }) {
  const kind = TO_SCHEMA[e.kind];
  const M = KIND_META[kind];
  const level = STATE_LEVEL.endpoint[e.state] ?? "neutral";
  const p = e.policy;
  const outward = kind === "wsClient" || kind === "httpPost";
  // 队列唯一上限是磁盘占用（outbox.maxMB），不限条数
  const usage = e.outbox.limitBytes ? e.outbox.bytes / e.outbox.limitBytes : 0;
  const actions: [string, boolean][] = [
    ["发送", p.actions.send],
    ["撤回", p.actions.recall],
    ["群管理", p.actions.groupAdmin],
    ["好友申请", p.actions.friendRequest],
  ];
  const on = actions.filter(([, v]) => v);
  return (
    <article className={cn("relative flex flex-col overflow-hidden rounded-xl border bg-card shadow-xs transition-shadow hover:shadow-md", !e.enabled && "opacity-75")}>
      <span aria-hidden className={cn("absolute inset-y-0 left-0 w-1", STATE_BAR[level])} />
      <header className="flex items-start gap-3 pt-3.5 pr-4 pl-5">
        <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg ring-1 ring-inset", KIND_TINT[kind])}>
          <M.icon className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold">{e.name}</h2>
            <StateBadge domain="endpoint" state={e.state} />
            {kind === "wsServer" && <span className={cn("text-xs", e.clients ? "text-ok" : "text-muted-foreground")}>{e.clients} 个客户端</span>}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className={cn("shrink-0 rounded px-1 py-px font-medium ring-1 ring-inset", KIND_TINT[kind])}>{ENDPOINT_KIND_LABEL[e.kind]}</span>
            <span className="shrink-0">{outward ? "→" : "←"}</span>
            <Mono className="truncate text-xs text-foreground/80" >{e.target}</Mono>
            <span className="shrink-0">· {e.role}</span>
          </div>
        </div>
        <Switch checked={e.enabled} disabled={toggling} aria-label={`${e.enabled ? "停用" : "启用"} ${e.name}`} onCheckedChange={onToggle} className="mt-0.5 shrink-0" />
      </header>

      <div className="mt-3 mr-4 ml-5 grid grid-cols-4 divide-x rounded-lg bg-muted/40">
        <Metric label="待投递" value={fmtNum(e.outbox.pending)} tone={e.outbox.pending ? "warn" : undefined} />
        <Metric label="事件 · 24h" value={fmtNum(e.stats.eventsOut24h)} />
        <Metric label="调用 · 24h" value={fmtNum(e.stats.actions24h)} />
        <Metric label="失败 · 24h" value={fmtNum(e.stats.failed24h)} tone={e.stats.failed24h ? "error" : undefined} />
      </div>
      {e.outbox.pending > 0 && (
        <div className="mt-2 mr-4 ml-5 flex items-center gap-2 text-xs text-muted-foreground">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
            <div className={cn("h-full rounded-full", usage > 0.8 ? "bg-error" : "bg-warn")} style={{ width: `${Math.max(2, usage * 100)}%` }} />
          </div>
          <span className="tabular">
            队列 {fmtBytes(e.outbox.bytes)} / {fmtBytes(e.outbox.limitBytes)}
          </span>
        </div>
      )}

      <div className="mt-2.5 mr-4 ml-5 flex flex-wrap items-center gap-1 text-sm">
        <ArrowDownLeft className="size-3.5 text-muted-foreground" aria-label="入站" />
        {p.privateChats && <Chip>私聊</Chip>}
        <Chip>{p.groupMode === "all" ? "全部群" : p.groupMode === "allowlist" ? `白名单 ${p.groups.length} 个群` : p.groupMode === "denylist" ? "群黑名单" : "不转发群消息"}</Chip>
        {p.mentionOnly && <Chip>仅 @ 我</Chip>}
        {p.officialAsNotice && <Chip>公众号</Chip>}
        <ArrowUpRight className="ml-2 size-3.5 text-muted-foreground" aria-label="出站" />
        {on.length ? (
          on.map(([n]) => (
            <Chip key={n} tone="ok">
              <Check className="size-3" />
              {n}
            </Chip>
          ))
        ) : (
          <Chip tone="off">不允许出站</Chip>
        )}
        <Chip>{p.outboundScope === "replied" ? "仅回复近期会话" : "所有已知会话"}</Chip>
        <Chip>
          <Gauge className="size-3" />
          {p.rate.perChatPerMin}/分
        </Chip>
      </div>

      <footer className="mt-auto flex items-center justify-between gap-2 pt-2.5 pr-4 pb-3 pl-5">
        <span className="truncate text-xs text-muted-foreground">
          最后事件 <Mono className="text-xs">{fmtTime(e.stats.lastEventAt, true)}</Mono>
        </span>
        <div className="flex shrink-0 gap-2">
          <Button variant="outline" size="sm" className="w-20" onClick={onLogs}>
            <ScrollText />
            日志
          </Button>
          <Button variant="outline" size="sm" className="w-20" onClick={onEdit}>
            <Settings2 />
            配置
          </Button>
        </div>
      </footer>
    </article>
  );
}

export function EndpointsPage() {
  const { overview, stream } = useLive();
  const list = overview?.endpoints ?? [];
  const [editing, setEditing] = React.useState<{ e: Endpoint | null; kind: SchemaType } | null>(null);
  const [picking, setPicking] = React.useState(false);
  const [logsOf, setLogsOf] = React.useState<Endpoint | null>(null);
  const [toggling, setToggling] = React.useState<string | null>(null);

  const toggle = async (e: Endpoint, v: boolean) => {
    setToggling(e.id);
    try {
      const cur = await api.get<EndpointEditor>(`/api/endpoints/${seg(e.id)}`);
      const r = await api.patch<EndpointEditor>(`/api/endpoints/${seg(e.id)}`, { revision: cur.revision, values: { [ep("enabled")]: v } });
      applyEndpointConfig(r.endpoint);
      toast(v ? `已启用 ${e.name}` : `已停用 ${e.name}`);
    } catch (err) {
      toast.error(v ? `启用 ${e.name} 失败` : `停用 ${e.name} 失败`, { description: errorText(err) });
    } finally {
      setToggling(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="OneBot 端点"
        description="每个机器人后端一个端点，各自有独立的投递队列、令牌和权限。"
        actions={
          <>
            {stream === "reconnecting" && <Reconnecting />}
            <Button onClick={() => setPicking(true)}>
              <Plus />
              新建端点
            </Button>
          </>
        }
      />
      {!overview ? (
        <div className="rounded-xl border bg-card">
          <Loading />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {list.map((e) => (
            <EndpointCard
              key={e.id}
              e={e}
              toggling={toggling === e.id}
              onEdit={() => setEditing({ e, kind: TO_SCHEMA[e.kind] })}
              onLogs={() => setLogsOf(e)}
              onToggle={(v) => void toggle(e, v)}
            />
          ))}
          <button
            type="button"
            onClick={() => setPicking(true)}
            className="flex min-h-36 flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed text-muted-foreground transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-primary"
          >
            <Plus className="size-6" />
            <span className="text-sm font-medium">新建端点</span>
            <span className="text-xs">反向 WS · 正向 WS · HTTP 服务 · HTTP 上报</span>
          </button>
        </div>
      )}
      {picking && (
        <Picker
          onClose={() => setPicking(false)}
          onPick={(kind) => {
            setPicking(false);
            setEditing({ e: null, kind });
          }}
        />
      )}
      {logsOf && <EndpointLogSheet e={logsOf} onClose={() => setLogsOf(null)} />}
      {editing && <Editor endpoint={editing.e} kind={editing.kind} onClose={() => setEditing(null)} />}
    </div>
  );
}
