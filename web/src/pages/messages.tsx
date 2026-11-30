import * as React from "react";
import { ArrowDownToLine, ChevronLeft, Filter, Loader2, Pause, Play, RefreshCw, Search, Send as SendIcon, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyText, KV, LoadError, Loading, Mono, StateBadge, fmtNum, fmtTime } from "@/components/common";
import { MessageContent, recallNote, recaller } from "@/components/message-content";
import { Avatar } from "@/components/badges";
import { FILTER_CATEGORY_LABEL, MESSAGE_KINDS, ROLE_LABEL, mediaPlaceholders, messageKind, peerKind, threadKind, type FilterCategory } from "@/lib/catalog";
import type { Chat, ConfigSnapshot, HistoryPage, Message, MessageQuery, OneBotEvent, Page } from "@/lib/types";
import { api, seg, useQuery } from "@/lib/api";
import { onStreamMessage, onStreamReady, useAccount, useEndpoints } from "@/lib/session";
import { cn } from "@/lib/utils";
import { pref } from "@/lib/preferences";

/** 端点名：取状态流里的端点列表，找不到（已删除）就显示原 id。 */
function useEpName() {
  const endpoints = useEndpoints();
  return (id: string) => endpoints.find((e) => e.id === id)?.name ?? id;
}

/** 后端 messageLog 设置：决定消息页是否有数据、是否带正文。 */
interface LogPolicy {
  enabled: boolean;
  maxEntries: number;
  includeBody: boolean;
}

const PAGE = 50 as const;
const SETTINGS_HREF = "#/system?cat=data&sec=message-log";

/** 界面偏好只存在浏览器（lib/preferences.ts）。 */
const autoRefreshPref = () => pref("preferences.messageLog.autoRefresh", true);

/** 与 GET /api/messages 的筛选一致，用于判断推送来的消息是否进当前列表。 */
function matches(m: Message, p: MessageQuery) {
  const category = m.kind === "M99" ? "unsupported" : ["M12", "M17", "M18", "M19", "M20", "M21"].includes(m.kind) ? "system" : "chat";
  const q = p.q?.toLowerCase();
  return (
    (!p.thread || m.thread.id === p.thread) &&
    (!p.kind || m.kind === p.kind) &&
    (!p.direction || m.direction === p.direction) &&
    (!p.category || category === p.category) &&
    ((!p.endpoint && !p.delivery) || m.deliveries.some((d) => (!p.endpoint || d.endpoint === p.endpoint) && (!p.delivery || d.state === p.delivery))) &&
    (!q || [m.id, m.num, m.body, m.thread.id, m.thread.name, m.sender?.name].some((v) => String(v ?? "").toLowerCase().includes(q)))
  );
}

/** 按时间正序合并，同 id 以新取到的为准（投递状态会变）。 */
function merge(list: Message[], incoming: Message[]) {
  const map = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) map.set(m.id, m);
  return [...map.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

/** OneBot 事件里的媒体段链接（image/record/video/file 的 data.url）。 */
function mediaLinks(ev: OneBotEvent | null): { type: string; url: string; name?: string }[] {
  const segs: unknown = ev && "message" in ev ? (ev as { message?: unknown }).message : undefined;
  if (!Array.isArray(segs)) return [];
  const out: { type: string; url: string; name?: string }[] = [];
  for (const s of segs as unknown[]) {
    if (!s || typeof s !== "object") continue;
    const { type, data } = s as { type?: unknown; data?: unknown };
    if (typeof type !== "string" || !["image", "record", "video", "file"].includes(type) || !data || typeof data !== "object") continue;
    const d = data as Record<string, unknown>;
    if (typeof d.url === "string" && d.url) out.push({ type, url: d.url, ...(typeof d.name === "string" ? { name: d.name } : {}) });
  }
  return out;
}
const MEDIA_LABEL: Record<string, string> = { image: "图片", record: "语音", video: "视频", file: "文件" };
/** Message.media.kind → OneBot 段类型（用于同一套标签）。 */
const MEDIA_TYPE: Record<string, string> = { image: "image", voice: "record", video: "video", file: "file" };
const MEDIA_RENDERS = new Set(["image", "voice", "video", "file", "sticker"]);

function DeliveryDots({ m }: { m: Message }) {
  const epName = useEpName();
  if (m.direction === "outgoing") return <span className="text-xs text-muted-foreground">本账号发出</span>;
  if (m.deliveries.length === 0) return <span className="text-xs text-muted-foreground">不转发</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {m.deliveries.map((d) => (
        <StateBadge key={d.endpoint} domain="delivery" state={d.state} prefix={epName(d.endpoint)} className="px-1 font-normal" />
      ))}
    </div>
  );
}

function Detail({ base, policy, onClose }: { base: Message | null; policy: LogPolicy; onClose: () => void }) {
  const epName = useEpName();
  const [ep, setEp] = React.useState(ALL);
  React.useEffect(() => setEp(ALL), [base?.id]);
  const q = useQuery(
    () => (base ? api.get<{ message: Message; onebot: OneBotEvent | null }>(`/api/messages/${seg(base.id)}`, { endpoint: ep === ALL ? undefined : ep }) : Promise.resolve(null)),
    [base?.id, ep],
  );
  if (!base) return null;
  // 详情接口会从上游刷新正文/撤回；取到前先显示列表里的那份
  const m = q.data?.message ?? base;
  const onebot = q.data ? q.data.onebot : null;
  const kind = messageKind(m.kind);
  // Message.media.url 优先（每次读取现签发）；没有时用保留的 OneBot 事件里的链接
  const links = m.media?.url ? [{ type: MEDIA_TYPE[m.media.kind ?? ""] ?? "file", url: m.media.url, ...(m.media.name ? { name: m.media.name } : {}) }] : mediaLinks(onebot);
  const eventEmpty =
    m.deliveries.length === 0
      ? "这条消息没有推送给任何端点，没有 OneBot 事件。"
      : !policy.includeBody
        ? "按设置不记录消息正文，面板不保留 OneBot 事件。"
        : `${ep === ALL ? "端点" : epName(ep)}收到的 OneBot 事件已不再保留（投递完成后按队列策略清理）。`;
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            {kind.name}
            <Mono className="text-xs font-normal text-muted-foreground">
              {kind.id} · type {kind.code}
            </Mono>
          </SheetTitle>
          <SheetDescription>
            {m.thread.name} · {fmtTime(m.at, true)}
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <Tabs defaultValue="content">
            <TabsList>
              <TabsTrigger value="content">内容</TabsTrigger>
              <TabsTrigger value="delivery">投递</TabsTrigger>
              <TabsTrigger value="onebot">OneBot 事件</TabsTrigger>
            </TabsList>
            <TabsContent value="content" className="flex flex-col gap-5">
              <div className="rounded-lg border bg-muted/30 p-4">
                <MessageContent m={m} mediaUrl={links[0]?.url} />
              </div>
              <KV
                items={[
                  ["会话", <>{m.thread.name} <span className="text-muted-foreground">· {threadKind(m.thread.kind).name}</span></>],
                  ["会话 ID", <CopyText value={m.thread.id} />],
                  ["OneBot 会话号", <CopyText value={String(m.thread.num)} />],
                  ["发送者", m.sender ? <>{m.sender.card || m.sender.name} <span className="text-muted-foreground">· {peerKind(m.sender.peer).name}{m.sender.role ? ` · ${ROLE_LABEL[m.sender.role] ?? m.sender.role}` : ""}</span></> : "系统"],
                  ...(m.sender ? ([["发送者 ID", <CopyText value={m.sender.id} />], ["OneBot 用户号", <CopyText value={String(m.sender.num)} />]] as [React.ReactNode, React.ReactNode][]) : []),
                  ...(m.source ? ([["来源", m.source.kind === "panel" ? m.source.name : `${m.source.name}（OneBot 端点）`]] as [React.ReactNode, React.ReactNode][]) : []),
                  ...(m.recalled ? ([["撤回", recallNote(m, (at) => fmtTime(at, true))]] as [React.ReactNode, React.ReactNode][]) : []),
                  ["消息 ID", <CopyText value={m.id} />],
                  ["OneBot 消息号", <CopyText value={String(m.num)} />],
                  ...(MEDIA_RENDERS.has(kind.render) || links.length
                    ? ([
                        [
                          "媒体链接",
                          links.length ? (
                            <span className="flex flex-col gap-0.5">
                              {links.map((l) => (
                                <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="truncate font-mono text-xs text-primary underline-offset-4 hover:underline">
                                  {MEDIA_LABEL[l.type]}
                                  {l.name ? ` · ${l.name}` : ""} · {l.url}
                                </a>
                              ))}
                            </span>
                          ) : (
                            "—"
                          ),
                        ],
                      ] as [React.ReactNode, React.ReactNode][])
                    : []),
                  ["OneBot 表示", <Mono>{kind.onebot}</Mono>],
                  ["出站支持", kind.outbound],
                ]}
              />
            </TabsContent>
            <TabsContent value="delivery">
              {m.deliveries.length === 0 ? (
                <p className="text-sm text-muted-foreground">{m.direction === "outgoing" ? "本账号发出的消息，按端点的“上报自己发的消息”设置决定是否上报。" : "这类消息默认不转发。"}</p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {m.deliveries.map((d) => (
                    <li key={d.endpoint} className="flex items-center gap-3 px-3 py-2.5">
                      <span className="flex-1 text-sm font-medium">{epName(d.endpoint)}</span>
                      {d.reason && <span className="text-xs text-muted-foreground">{d.reason}</span>}
                      <StateBadge domain="delivery" state={d.state} />
                    </li>
                  ))}
                </ul>
              )}
            </TabsContent>
            <TabsContent value="onebot" className="flex flex-col gap-3">
              {m.deliveries.length > 1 && (
                <Select value={ep} onValueChange={setEp}>
                  <SelectTrigger aria-label="查看哪个端点收到的事件" className="w-full sm:w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>任一端点</SelectItem>
                    {m.deliveries.map((d) => (
                      <SelectItem key={d.endpoint} value={d.endpoint}>
                        {epName(d.endpoint)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {!q.data && q.loading ? (
                <Loading />
              ) : !q.data && q.error ? (
                <LoadError error={q.error} onRetry={q.reload} />
              ) : onebot ? (
                <pre className="overflow-x-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed">{JSON.stringify(onebot, null, 2)}</pre>
              ) : (
                <p className="py-8 text-center text-sm text-muted-foreground">{eventEmpty}</p>
              )}
            </TabsContent>
          </Tabs>
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}


// ───────────── 会话列表 + 聊天流（参考 MaiBot 的聊天流页面布局） ─────────────

const ALL = "__all__";
const CATS: (FilterCategory | "all")[] = ["all", "chat", "system", "unsupported"];

const CHAT_PAGE = 50 as const;

function preview(l: NonNullable<Chat["lastMessage"]>) {
  const text = mediaPlaceholders(l.text);
  return l.sender ? `${l.sender}：${text}` : text;
}

/**
 * 会话列表的一行。放在组件外：定义在 ChatList 里时每次重渲染（点选会话、状态流推送账号/指标）
 * 都是新的组件类型，整列重新挂载，头像先显示首字再换图——这就是切换时的闪。
 */
function ChatItem({ active, title, sub, time, badge, forward, count, avatar, onClick }: { active: boolean; title: string; sub: string; time?: string; badge?: string; forward?: Chat["forward"]; count?: number | null; avatar: { name: string; native?: string; self?: boolean }; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors",
        active ? "bg-primary text-primary-foreground shadow-sm" : "hover:bg-accent",
      )}
    >
      <Avatar name={avatar.name} native={avatar.native} self={avatar.self} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-sm font-semibold">{title}</span>
          {badge && <span className={cn("shrink-0 rounded px-1 text-[10px]", active ? "bg-white/20" : "border text-muted-foreground")}>{badge}</span>}
          {time && <span className={cn("ml-auto shrink-0 font-mono text-[11px] tabular", active ? "opacity-80" : "text-muted-foreground")}>{time}</span>}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5">
          <span className={cn("truncate text-xs", active ? "opacity-85" : "text-muted-foreground")}>{sub}</span>
          {forward && (
            <span
              className={cn("ml-auto size-1.5 shrink-0 rounded-full", forward === "off" ? "bg-neutral" : "bg-ok", active && "ring-2 ring-white/60")}
              title={forward === "off" ? "从不转发" : forward === "on" ? "总是转发" : "按端点策略"}
            />
          )}
          {count != null && <span className={cn("shrink-0 text-[11px] tabular", active ? "opacity-80" : "text-muted-foreground", forward && "ml-0")}>{fmtNum(count)}</span>}
        </span>
      </span>
    </button>
  );
}

function ChatList({ cur, onPick, allTotal }: { cur: string; onPick: (c: Chat | null) => void; allTotal: number | null }) {
  const account = useAccount();
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  const data = useQuery(() => api.get<Page<Chat>>("/api/chats", { page: 1, pageSize: CHAT_PAGE, q: query, sort: "lastAt", order: "desc" }), [query]);
  const list = data.data?.items ?? [];
  const total = data.data?.total ?? 0;
  const self = account?.nickname || "本账号";
  const pickAll = React.useCallback(() => onPick(null), [onPick]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b p-3">
        <div className="relative">
          <Search className="absolute top-1/2 left-3 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input id="chat-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索会话、wxid 或数字号" className="pl-8" />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <div className="px-1.5 pt-1 pb-2 text-xs font-medium text-muted-foreground">账号</div>
        <ChatItem active={cur === ALL} title="全部消息" sub={`${self} 收发的所有消息`} avatar={{ name: self, native: account?.wxid || undefined, self: true }} count={allTotal} onClick={pickAll} />
        <div className="flex items-center justify-between px-1.5 pt-4 pb-2 text-xs font-medium text-muted-foreground">
          <span>会话</span>
          <span className="tabular">{data.data ? fmtNum(total) : ""}</span>
        </div>
        {!data.data ? (
          data.error ? <LoadError error={data.error} onRetry={data.reload} className="min-h-0" /> : <Loading className="min-h-0" />
        ) : list.length === 0 ? (
          <p className="px-1.5 py-6 text-center text-xs text-muted-foreground">{query ? "没有符合条件的会话。" : "还没有会话。"}</p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {list.map((c) => (
              // 副标题：最后一条消息（“发送者：内容”）；没有记录或没有可显示的文字（撤回、正文不记录）时显示会话类型和数字号
              <ChatItem
                key={c.id}
                active={c.id === cur}
                title={c.name}
                sub={c.lastMessage?.text ? preview(c.lastMessage) : `${threadKind(c.kind).name} · ${c.num}`}
                time={c.lastAt ? fmtTime(c.lastAt).slice(0, 5) : undefined}
                badge={threadKind(c.kind).short}
                forward={c.forward}
                avatar={{ name: c.name, native: c.id }}
                onClick={() => onPick(c)}
              />
            ))}
            {total > list.length && <p className="px-1.5 py-2 text-center text-xs text-muted-foreground">还有 {fmtNum(total - list.length)} 个会话，搜索查找</p>}
          </div>
        )}
      </div>
    </div>
  );
}

const SystemLine = React.memo(function SystemLine({ m, onOpen }: { m: Message; onOpen: (m: Message) => void }) {
  const k = messageKind(m.kind);
  return (
    <div className="flex justify-center py-1">
      <button type="button" onClick={() => onOpen(m)} className="max-w-[85%] rounded-md bg-muted px-3 py-1.5 text-center text-xs text-muted-foreground hover:bg-accent">
        <span className="mr-1.5 rounded border bg-background px-1 text-[10px]">{k.name}</span>
        {k.render === "recalled" ? (recaller(m) ? `“${recaller(m)}”撤回了一条消息` : "消息已撤回") : m.body}
        <span className="ml-2 font-mono tabular opacity-70">{fmtTime(m.at).slice(0, 5)}</span>
      </button>
    </div>
  );
});

/** 气泡按 id 保持挂载；推送只换变了的那条（memo），头像不重建。 */
const Bubble = React.memo(function Bubble({ m, showThread, showDelivery, onOpen }: { m: Message; showThread: boolean; showDelivery: boolean; onOpen: (m: Message) => void }) {
  const account = useAccount();
  const k = messageKind(m.kind);
  const mine = m.direction === "outgoing";
  const name = mine ? account?.nickname || m.sender?.name || "本账号" : m.sender?.card || m.sender?.name || "系统";
  const group = m.thread.kind === "T02" || m.thread.kind === "T03";
  const native = mine ? account?.wxid || m.sender?.id : m.sender?.id;
  return (
    <div className={cn("flex gap-2.5 py-1.5", mine && "flex-row-reverse")}>
      <Avatar name={name} native={native} room={group && !mine ? m.thread.id : undefined} size="sm" self={mine} />
      <div className={cn("flex min-w-0 max-w-[min(36rem,80%)] flex-col gap-1", mine && "items-end")}>
        <div className={cn("flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground", mine && "flex-row-reverse")}>
          <span className="font-medium text-foreground/80">{name}</span>
          {m.sender?.role && m.sender.role !== "member" && <span className="rounded bg-primary/10 px-1 text-[10.5px] text-primary">{ROLE_LABEL[m.sender.role] ?? m.sender.role}</span>}
          {showThread && <span className="rounded border px-1 text-[10.5px]">{m.thread.name}</span>}
          <span className="font-mono tabular">{fmtTime(m.at)}</span>
          {k.render !== "text" && <span className="rounded border px-1 text-[10.5px]">{k.name}</span>}
          {m.mentionsSelf && <span className="rounded bg-primary/10 px-1 text-[10.5px] text-primary">@我</span>}
          {m.recalled && (
            <span className="rounded border px-1 text-[10.5px]" title={recallNote(m, (at) => fmtTime(at, true))}>
              已撤回
            </span>
          )}
          {m.recalled && (recaller(m) || m.recalledAt) && <span>{recallNote(m, (at) => fmtTime(at))}</span>}
          {m.source && <span>{m.source.kind === "panel" ? m.source.name : `来自 ${m.source.name}`}</span>}
        </div>
        <button
          type="button"
          onClick={() => onOpen(m)}
          className={cn(
            "w-fit max-w-full rounded-xl border px-3.5 py-2.5 text-left text-sm transition-shadow hover:shadow-md",
            mine ? "rounded-tr-sm border-primary/25 bg-primary/10" : "rounded-tl-sm bg-card",
            k.category === "unsupported" && "border-dashed bg-muted/40",
          )}
        >
          <MessageContent m={m} compact />
        </button>
        {showDelivery && (
          <div className={cn("flex flex-wrap gap-1", mine && "justify-end")}>
            <DeliveryDots m={m} />
          </div>
        )}
      </div>
    </div>
  );
});

function ToolButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick?: () => void; children: React.ReactNode }) {
  return (
    <Tooltip content={label}>
        <Button variant={active ? "secondary" : "outline"} size="sm" onClick={onClick} aria-pressed={active} className={cn(active && "border-primary/30 bg-primary/10 text-primary hover:bg-primary/15")}>
          {children}
        </Button>
    </Tooltip>
  );
}

/**
 * 一个会话（或“全部消息”）在某组筛选下已取到的消息；key 为该组筛选的 JSON。
 * 会话的消息取自上游历史（GET /api/chats/:id/messages，游标翻页，没有总数）；
 * “全部消息”仍按页取 GET /api/messages（有总数）。
 */
interface View {
  key: string;
  params: MessageQuery;
  rows: Message[];
  total: number | null;
  pages: number;
  cursor: string | null;
}
const hasMore = (v: View) => (v.params.thread ? v.cursor !== null : v.total !== null && v.rows.length < v.total);
/** 取一页：会话走上游历史（cursor 为空取最新一页），“全部消息”按页号。 */
async function fetchView(params: MessageQuery, older?: View): Promise<{ items: Message[]; total: number | null; cursor: string | null }> {
  const { thread, sort: _sort, order: _order, pageSize: _size, page: _page, ...filters } = params;
  if (thread) {
    const p = await api.get<HistoryPage>(`/api/chats/${seg(thread)}/messages`, { ...filters, limit: PAGE, cursor: older?.cursor ?? undefined } as Record<string, string | number | undefined>);
    return { items: p.items, total: null, cursor: p.nextCursor };
  }
  const p = await api.get<Page<Message>>("/api/messages", { ...params, page: older ? older.pages + 1 : 1 } as Record<string, string | number | undefined>);
  return { items: p.items, total: p.total, cursor: null };
}
/** 最近打开过的会话：切回时立即显示，后台再取最新一页（stale-while-revalidate）。 */
type ViewCache = Map<string, View>;
const CACHE_MAX = 10;
function remember(cache: ViewCache, v: View) {
  cache.delete(v.key);
  cache.set(v.key, v);
  for (const k of cache.keys()) {
    if (cache.size <= CACHE_MAX) break;
    cache.delete(k);
  }
}
/** 推送来的新记录/更新并入一个视图：符合筛选的加入或替换，更新后不再符合的移除（如撤回后类型变了）。 */
function absorb(v: View, incoming: Message[]): View {
  const map = new Map(v.rows.map((m) => [m.id, m]));
  let delta = 0;
  for (const m of incoming) {
    const had = map.has(m.id);
    if (matches(m, v.params)) {
      map.set(m.id, m);
      if (!had) delta++;
    } else if (had) {
      map.delete(m.id);
      delta--;
    }
  }
  return { ...v, rows: [...map.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)), total: v.total === null ? null : v.total + delta };
}
/** 超过这个时间还没取到新会话的第一页，才把旧会话换成“加载中”。 */
const SLOW_MS = 300;

function Conversation({ chat, policy, cache, onBack }: { chat: Chat | null; policy: LogPolicy | null; cache: ViewCache; onBack: () => void }) {
  const endpoints = useEndpoints();
  const [cat, setCat] = React.useState<FilterCategory | "all">("all");
  const [kind, setKind] = React.useState("all");
  const [delivery, setDelivery] = React.useState("all");
  const [endpoint, setEndpoint] = React.useState("all");
  const [direction, setDirection] = React.useState("all");
  const [showDelivery, setShowDelivery] = React.useState(true);
  const [filters, setFilters] = React.useState(false);
  const [live, setLive] = React.useState(autoRefreshPref);
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [open, setOpen] = React.useState<Message | null>(null);
  const [view, setViewState] = React.useState<View | null>(null);
  const [slow, setSlow] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [older, setOlder] = React.useState(false);
  const [nonce, setNonce] = React.useState(0);
  const end = React.useRef<HTMLDivElement>(null);
  const scroller = React.useRef<HTMLDivElement>(null);
  const isAll = !chat;
  const enabled = policy?.enabled ?? false;

  // 换会话：组件不重建（旧会话留在屏幕上直到新会话取到），筛选和视图状态回到默认，和打开一个新会话一样
  const [shown, setShown] = React.useState(chat?.id);
  if (shown !== chat?.id) {
    setShown(chat?.id);
    setCat("all");
    setKind("all");
    setDelivery("all");
    setEndpoint("all");
    setDirection("all");
    setShowDelivery(true);
    setFilters(false);
    setLive(autoRefreshPref());
    setQ("");
    setQuery("");
    setOpen(null);
  }

  React.useEffect(() => {
    const t = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  const params = React.useMemo<MessageQuery>(
    () => ({
      thread: chat?.id,
      category: cat === "all" ? undefined : cat,
      kind: kind === "all" ? undefined : kind,
      delivery: delivery === "all" ? undefined : (delivery as MessageQuery["delivery"]),
      endpoint: endpoint === "all" ? undefined : endpoint,
      direction: direction === "all" ? undefined : (direction as MessageQuery["direction"]),
      q: query || undefined,
      sort: "at",
      order: "desc",
      pageSize: PAGE,
    }),
    [chat?.id, cat, kind, delivery, endpoint, direction, query],
  );
  const key = JSON.stringify(params);
  const fetchFirst = React.useCallback(() => fetchView(params), [params]);
  // 当前条件的第一页还没到：屏幕上仍是上一个视图
  const loading = view?.key !== key;

  // 滚动在提交后、绘制前处理，不出现先在顶部再跳到底部的一帧
  const viewRef = React.useRef(view);
  const scrollNext = React.useRef<{ to: "bottom" } | { to: "keep"; fromBottom: number } | null>(null);
  const atBottom = () => {
    const el = scroller.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  const setView = React.useCallback(
    (v: View, scroll: "bottom" | "stick" | "none" = "stick") => {
      if (scroll === "bottom" || (scroll === "stick" && atBottom())) scrollNext.current = { to: "bottom" };
      viewRef.current = v;
      remember(cache, v);
      setViewState(v);
    },
    [cache],
  );
  React.useLayoutEffect(() => {
    const el = scroller.current;
    const s = scrollNext.current;
    scrollNext.current = null;
    if (!el || !s) return;
    el.scrollTop = s.to === "bottom" ? el.scrollHeight : el.scrollHeight - s.fromBottom;
  });

  // 条件变化（换会话、改筛选）：有缓存先显示缓存并停在最新，再后台取最新一页；没有缓存就保留旧视图，取到后再换
  const early = React.useRef(new Map<string, Message>());
  React.useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setError(null);
    setSlow(false);
    early.current = new Map();
    const hit = cache.get(key);
    if (hit && viewRef.current?.key !== key) setView(hit, "bottom");
    const timer = hit ? undefined : setTimeout(() => alive && setSlow(true), SLOW_MS);
    fetchFirst()
      .then(
        (p) => {
          if (!alive) return;
          const cur = viewRef.current;
          if (cur?.key === key) setView({ ...absorb(cur, p.items), total: p.total ?? cur.total });
          else setView(absorb({ key, params, rows: merge([], p.items), total: p.total, pages: 1, cursor: p.cursor }, [...early.current.values()]), "bottom");
        },
        (e) => alive && setError(e),
      )
      .finally(() => {
        clearTimeout(timer);
        if (alive) setSlow(false);
      });
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // params 与 key 一一对应
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, nonce, cache, setView, fetchFirst]);

  // 实时：状态流推送新记录/更新的消息，立即并入；暂停时只冻结显示，进缓冲，继续时一次并入。
  const keyRef = React.useRef(key);
  keyRef.current = key;
  const paramsRef = React.useRef(params);
  paramsRef.current = params;
  const liveRef = React.useRef(live);
  liveRef.current = live;
  const buffer = React.useRef(new Map<string, Message>());
  const [pending, setPending] = React.useState(0);
  React.useEffect(() => {
    buffer.current.clear();
    setPending(0);
  }, [key]);
  const apply = React.useCallback(
    (incoming: Message[]) => {
      if (incoming.length === 0) return;
      const cur = viewRef.current;
      if (cur?.key === keyRef.current) return setView(absorb(cur, incoming));
      // 第一页还在路上：符合新条件的先记下，取到时一起并入（旧视图由页面级的缓存跟随更新）
      for (const m of incoming) if (matches(m, paramsRef.current)) early.current.set(m.id, m);
    },
    [setView],
  );
  const receive = React.useCallback(
    (incoming: Message[]) => {
      if (liveRef.current) return apply(incoming);
      for (const m of incoming) buffer.current.set(m.id, m);
      setPending(buffer.current.size);
    },
    [apply],
  );
  const flush = React.useCallback(() => {
    const items = [...buffer.current.values()];
    buffer.current.clear();
    setPending(0);
    apply(items);
  }, [apply]);
  React.useEffect(() => {
    if (live) flush();
  }, [live, flush]);
  React.useEffect(() => {
    if (!enabled) return;
    return onStreamMessage((m) => receive([m]));
  }, [enabled, receive]);
  // 重取最新一页：手动刷新，以及状态流（重新）连上时补断线期间的消息
  const refetch = React.useCallback(
    (manual: boolean) =>
      fetchFirst().then(
        (p) => {
          const cur = viewRef.current;
          if (cur?.key !== keyRef.current) return; // 第一页还没到，由条件变化的那次请求负责
          const known = new Map(cur.rows.map((m) => [m.id, JSON.stringify(m)]));
          const changed = p.items.filter((m) => known.get(m.id) !== JSON.stringify(m));
          if (manual || liveRef.current) {
            flush();
            const next = viewRef.current ?? cur;
            setView({ ...absorb(next, changed), total: p.total ?? next.total });
          } else receive(changed);
        },
        () => {
          /* 已有数据不清空 */
        },
      ),
    [fetchFirst, flush, receive, setView],
  );
  const ready = view !== null && !loading;
  React.useEffect(() => {
    if (!enabled || !ready) return;
    return onStreamReady(() => void refetch(false));
  }, [enabled, ready, refetch]);

  const loadOlder = () => {
    const cur = viewRef.current;
    if (!cur || cur.key !== key) return;
    setOlder(true);
    const el = scroller.current;
    const fromBottom = el ? el.scrollHeight - el.scrollTop : 0;
    fetchView(cur.params, cur)
      .then(
        (p) => {
          const now = viewRef.current;
          if (now?.key !== cur.key) return;
          scrollNext.current = { to: "keep", fromBottom };
          setView({ ...now, rows: merge(now.rows, p.items), total: p.total ?? now.total, pages: now.pages + 1, cursor: p.cursor }, "none");
        },
        (e) => setError(e),
      )
      .finally(() => setOlder(false));
  };

  const rows = view?.rows ?? [];
  const total = view && !loading ? view.total : null;
  const title = isAll ? "全部消息" : chat.name;
  const t = chat ? threadKind(chat.kind) : null;
  const isGroup = chat?.kind === "T02" || chat?.kind === "T03";
  const subtitle = isAll
    ? `所有会话 · 共 ${total === null ? "—" : fmtNum(total)} 条${policy ? ` · 面板最多保留最近 ${fmtNum(policy.maxEntries)} 条` : ""}`
    : `${t?.name} · ${chat.members && chat.myRole ? `${chat.members} 人 · 我是${ROLE_LABEL[chat.myRole] ?? chat.myRole} · ` : ""}OneBot ${isGroup ? "群号" : "用户号"} ${chat.num}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={onBack} aria-label="返回会话列表">
          <ChevronLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">{title}</h2>
          <p className="truncate text-xs text-muted-foreground">
            {subtitle}
            {policy && !policy.includeBody && " · 按设置不记录正文"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div role="radiogroup" aria-label="消息分类" className="inline-flex rounded-lg bg-muted p-0.5">
            {CATS.map((c) => (
              <button
                key={c}
                role="radio"
                aria-checked={cat === c}
                onClick={() => setCat(c)}
                className={cn("rounded-md px-3 py-1.5 text-sm", cat === c ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                {c === "all" ? "全部" : FILTER_CATEGORY_LABEL[c]}
              </button>
            ))}
          </div>
          <ToolButton label="更多筛选" active={filters} onClick={() => setFilters(!filters)}>
            <Filter />
            筛选
          </ToolButton>
          <ToolButton label="在每条消息下显示各端点的投递结果" active={showDelivery} onClick={() => setShowDelivery(!showDelivery)}>
            <Truck />
            投递
          </ToolButton>
          <ToolButton label={live ? "暂停" : "继续"} active={!live} onClick={() => setLive(!live)}>
            {live ? <Pause /> : <Play />}
            {!live && pending > 0 && <span className="rounded bg-primary/15 px-1.5 text-[11px] tabular">+{pending}</span>}
          </ToolButton>
          <ToolButton label="刷新" onClick={() => void refetch(true)}>
            <RefreshCw />
          </ToolButton>
          <ToolButton label="跳到最新" onClick={() => end.current?.scrollIntoView({ behavior: "smooth", block: "end" })}>
            <ArrowDownToLine />
          </ToolButton>
        </div>
      </header>
      {filters && (
        <div className="grid gap-2 border-b bg-muted/30 px-4 py-3 sm:grid-cols-2 xl:grid-cols-5">
          <div className="relative">
            <Search className="absolute top-1/2 left-3 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input id="msg-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索内容、发送者或 wxid" className="pl-8" />
          </div>
          <Select value={kind} onValueChange={setKind}>
            <SelectTrigger aria-label="消息类型">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部消息类型</SelectItem>
              {MESSAGE_KINDS.map((k) => (
                <SelectItem key={k.id} value={k.id}>
                  {k.id} · {k.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={direction} onValueChange={setDirection}>
            <SelectTrigger aria-label="收发方向">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">收到和发出</SelectItem>
              <SelectItem value="incoming">只看收到的</SelectItem>
              <SelectItem value="outgoing">只看本账号发出的</SelectItem>
            </SelectContent>
          </Select>
          <Select value={endpoint} onValueChange={setEndpoint}>
            <SelectTrigger aria-label="投递端点">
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
          <Select value={delivery} onValueChange={setDelivery}>
            <SelectTrigger aria-label="投递结果">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部投递结果</SelectItem>
              <SelectItem value="delivered">已投递</SelectItem>
              <SelectItem value="pending">待投递</SelectItem>
              <SelectItem value="filtered">已过滤</SelectItem>
              <SelectItem value="unknown">结果未知</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto bg-muted/20 px-4 py-3">
        {!policy ? (
          <Loading />
        ) : !enabled ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            消息日志已关闭，面板不记录收发的消息。
            <a href={SETTINGS_HREF} className="ml-1 text-primary underline-offset-4 hover:underline">
              去设置开启
            </a>
          </p>
        ) : loading && error ? (
          <LoadError error={error} onRetry={() => setNonce((n) => n + 1)} />
        ) : !view || (loading && slow) ? (
          <Loading />
        ) : (
          // 新会话的第一页到之前继续显示旧视图，稍候才淡一些（快的切换看不出变化）
          <div className={cn(loading && "pointer-events-none opacity-60 transition-opacity delay-150")}>
            {hasMore(view) && (
              <div className="flex justify-center pb-2">
                <Button variant="outline" size="sm" disabled={older} onClick={loadOlder}>
                  {older && <Loader2 className="animate-spin" />}
                  加载更早的消息
                </Button>
              </div>
            )}
            {rows.length === 0 && (
              <p className="py-16 text-center text-sm text-muted-foreground">
                {view.params.category || view.params.kind || view.params.delivery || view.params.endpoint || view.params.direction || view.params.q ? "没有符合条件的消息。" : "还没有消息。"}
              </p>
            )}
            {rows.map((m) =>
              messageKind(m.kind).category === "system" ? (
                <SystemLine key={m.id} m={m} onOpen={setOpen} />
              ) : (
                <Bubble key={m.id} m={m} showThread={!view.params.thread} showDelivery={showDelivery} onOpen={setOpen} />
              ),
            )}
          </div>
        )}
        <div ref={end} />
      </div>
      <footer className="flex items-center justify-between gap-2 border-t px-4 py-2 text-xs text-muted-foreground">
        <span>
          显示 {fmtNum(rows.length)}
          {view && view.total !== null && view.total > rows.length ? ` / ${fmtNum(view.total)}` : ""} 条{live ? " · 实时" : " · 已暂停"}
        </span>
        <span className="flex items-center gap-1">
          <SendIcon className="size-3.5" />
          面板只读，消息由后端经 OneBot 发送
        </span>
      </footer>
      {policy && <Detail base={open} policy={policy} onClose={() => setOpen(null)} />}
    </div>
  );
}

export function MessagesPage() {
  const [cur, setCur] = React.useState<Chat | null>(null);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const cfg = useQuery(() => api.get<ConfigSnapshot>("/api/config"), []);
  const policy: LogPolicy | null = cfg.data
    ? { enabled: cfg.data.values["messageLog.enabled"], maxEntries: cfg.data.values["messageLog.maxEntries"], includeBody: cfg.data.values["messageLog.includeBody"] }
    : null;
  // 最近打开过的会话（随本页存在）；不在屏幕上的也跟随状态流推送更新，切回时不必等重取
  const [cache] = React.useState<ViewCache>(() => new Map());
  React.useEffect(
    () =>
      onStreamMessage((m) => {
        for (const v of cache.values()) cache.set(v.key, absorb(v, [m]));
      }),
    [cache],
  );
  const all = useQuery(() => (policy?.enabled ? api.get<Page<Message>>("/api/messages", { page: 1, pageSize: 10 }) : Promise.resolve(null)), [policy?.enabled]);
  return (
    <div className="grid h-[calc(100dvh-6rem)] min-h-[32rem] gap-4 md:grid-cols-[18rem_minmax(0,1fr)]">
      <section aria-label="会话列表" className={cn("min-h-0 overflow-hidden rounded-xl border bg-card", mobileOpen && "hidden md:block")}>
        <ChatList
          cur={cur?.id ?? ALL}
          allTotal={all.data?.total ?? null}
          onPick={(c) => {
            setCur(c);
            setMobileOpen(true);
          }}
        />
      </section>
      <section aria-label="聊天流" className={cn("min-h-0 overflow-hidden rounded-xl border bg-card", !mobileOpen && "hidden md:block")}>
        {cfg.error && !cfg.data ? (
          <LoadError error={cfg.error} onRetry={cfg.reload} className="h-full" />
        ) : (
          <Conversation chat={cur} policy={policy} cache={cache} onBack={() => setMobileOpen(false)} />
        )}
      </section>
    </div>
  );
}
