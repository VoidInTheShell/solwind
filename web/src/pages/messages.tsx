import * as React from "react";
import { ArrowDownToLine, ChevronLeft, Filter, Pause, Play, Search, Send as SendIcon, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyText, KV, Mono, StateBadge, fmtTime } from "@/components/common";
import { MessageContent } from "@/components/message-content";
import { Avatar } from "@/components/badges";
import { FILTER_CATEGORY_LABEL, MESSAGE_KINDS, ROLE_LABEL, messageKind, peerKind, threadKind, type FilterCategory } from "@/lib/catalog";
import { account, chats, endpoints, messages, type Chat, type Message } from "@/lib/mock";
import { cn } from "@/lib/utils";

const epName = (id: string) => endpoints.find((e) => e.id === id)?.name ?? id;

function DeliveryDots({ m }: { m: Message }) {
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

function toOneBot(m: Message) {
  const kind = messageKind(m.kind);
  const isGroup = m.thread.kind === "T02" || m.thread.kind === "T03";
  if (kind.category === "system" || kind.render === "unsupported") {
    return {
      time: Math.floor(new Date(m.at).getTime() / 1000),
      self_id: 1847302915,
      post_type: "notice",
      notice_type: kind.render === "recalled" ? (isGroup ? "group_recall" : "friend_recall") : "wechat_system",
      ...(isGroup ? { group_id: m.thread.num } : {}),
      wechat: { kind: m.kind, thread: m.thread.id, text: m.body },
    };
  }
  return {
    time: Math.floor(new Date(m.at).getTime() / 1000),
    self_id: 1847302915,
    post_type: m.direction === "outgoing" ? "message_sent" : "message",
    message_type: isGroup ? "group" : "private",
    sub_type: isGroup ? "normal" : m.sender?.peer === "P01" ? "friend" : "other",
    message_id: m.num,
    ...(isGroup ? { group_id: m.thread.num } : {}),
    user_id: m.sender?.num,
    message: [{ type: kind.onebot.split(/[ (+]/)[0], data: kind.render === "text" ? { text: m.body } : { summary: m.body } }],
    raw_message: m.body,
    sender: m.sender
      ? { user_id: m.sender.num, nickname: m.sender.name, ...(isGroup ? { card: m.sender.card ?? "", role: m.sender.role ?? "member" } : {}) }
      : undefined,
    wechat: { kind: m.kind, message_id: m.id, thread: m.thread.id, user: m.sender?.id },
  };
}

function Detail({ m, onClose }: { m: Message | null; onClose: () => void }) {
  if (!m) return null;
  const kind = messageKind(m.kind);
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
                <MessageContent m={m} />
              </div>
              <KV
                items={[
                  ["会话", <>{m.thread.name} <span className="text-muted-foreground">· {threadKind(m.thread.kind).name}</span></>],
                  ["会话 ID", <CopyText value={m.thread.id} />],
                  ["OneBot 会话号", <CopyText value={String(m.thread.num)} />],
                  ["发送者", m.sender ? <>{m.sender.card || m.sender.name} <span className="text-muted-foreground">· {peerKind(m.sender.peer).name}{m.sender.role ? ` · ${ROLE_LABEL[m.sender.role]}` : ""}</span></> : "系统"],
                  ...(m.sender ? ([["发送者 ID", <CopyText value={m.sender.id} />], ["OneBot 用户号", <CopyText value={String(m.sender.num)} />]] as [React.ReactNode, React.ReactNode][]) : []),
                  ["消息 ID", <CopyText value={m.id} />],
                  ["OneBot 消息号", <CopyText value={String(m.num)} />],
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
            <TabsContent value="onebot">
              <pre className="overflow-x-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed">{JSON.stringify(toOneBot(m), null, 2)}</pre>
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

const lastOf = (threadId: string) => messages.filter((m) => m.thread.id === threadId).sort((a, b) => b.at.localeCompare(a.at))[0];

function ChatList({ cur, onPick }: { cur: string; onPick: (id: string) => void }) {
  const [q, setQ] = React.useState("");
  const list = chats
    .filter((c) => !q || `${c.name}${c.id}${c.num}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  const Item = ({ id, title, sub, time, badge, forward, count, avatar }: { id: string; title: string; sub: string; time?: string; badge?: string; forward?: Chat["forward"]; count?: number; avatar: React.ReactNode }) => {
    const active = id === cur;
    return (
      <button
        type="button"
        onClick={() => onPick(id)}
        className={cn(
          "flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors",
          active ? "bg-primary text-primary-foreground shadow-sm" : "hover:bg-accent",
        )}
      >
        {avatar}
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
            {count != null && <span className={cn("shrink-0 text-[11px] tabular", active ? "opacity-80" : "text-muted-foreground", forward && "ml-0")}>{count}</span>}
          </span>
        </span>
      </button>
    );
  };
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
        <Item id={ALL} title="全部消息" sub={`${account.nickname} 收发的所有消息`} avatar={<Avatar name={account.nickname} self />} count={messages.length} />
        <div className="flex items-center justify-between px-1.5 pt-4 pb-2 text-xs font-medium text-muted-foreground">
          <span>会话</span>
          <span className="tabular">{list.length}</span>
        </div>
        <div className="flex flex-col gap-0.5">
          {list.map((c) => {
            const last = lastOf(c.id);
            const preview = last ? `${last.direction === "outgoing" ? "我" : last.sender?.card || last.sender?.name || "系统"}：${last.body}` : "暂无消息";
            return (
              <Item
                key={c.id}
                id={c.id}
                title={c.name}
                sub={preview}
                time={fmtTime(c.lastAt).slice(0, 5)}
                badge={threadKind(c.kind).short}
                forward={c.forward}
                avatar={<Avatar name={c.name} />}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

function SystemLine({ m, onOpen }: { m: Message; onOpen: () => void }) {
  const k = messageKind(m.kind);
  return (
    <div className="flex justify-center py-1">
      <button type="button" onClick={onOpen} className="max-w-[85%] rounded-md bg-muted px-3 py-1.5 text-center text-xs text-muted-foreground hover:bg-accent">
        <span className="mr-1.5 rounded border bg-background px-1 text-[10px]">{k.name}</span>
        {k.render === "recalled" ? `“${m.recalledBy}”撤回了一条消息` : m.body}
        <span className="ml-2 font-mono tabular opacity-70">{fmtTime(m.at).slice(0, 5)}</span>
      </button>
    </div>
  );
}

function Bubble({ m, showThread, showDelivery, onOpen }: { m: Message; showThread: boolean; showDelivery: boolean; onOpen: () => void }) {
  const k = messageKind(m.kind);
  const mine = m.direction === "outgoing";
  const name = mine ? account.nickname : m.sender?.card || m.sender?.name || "系统";
  return (
    <div className={cn("flex gap-2.5 py-1.5", mine && "flex-row-reverse")}>
      <Avatar name={name} size="sm" self={mine} />
      <div className={cn("flex min-w-0 max-w-[min(36rem,80%)] flex-col gap-1", mine && "items-end")}>
        <div className={cn("flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground", mine && "flex-row-reverse")}>
          <span className="font-medium text-foreground/80">{name}</span>
          {m.sender?.role && m.sender.role !== "member" && <span className="rounded bg-primary/10 px-1 text-[10.5px] text-primary">{ROLE_LABEL[m.sender.role]}</span>}
          {showThread && <span className="rounded border px-1 text-[10.5px]">{m.thread.name}</span>}
          <span className="font-mono tabular">{fmtTime(m.at)}</span>
          {k.render !== "text" && <span className="rounded border px-1 text-[10.5px]">{k.name}</span>}
          {m.mentionsSelf && <span className="rounded bg-primary/10 px-1 text-[10.5px] text-primary">@我</span>}
        </div>
        <button
          type="button"
          onClick={onOpen}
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
}

function ToolButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick?: () => void; children: React.ReactNode }) {
  return (
    <Tooltip content={label}>
        <Button variant={active ? "secondary" : "outline"} size="sm" onClick={onClick} aria-pressed={active} className={cn(active && "border-primary/30 bg-primary/10 text-primary hover:bg-primary/15")}>
          {children}
        </Button>
    </Tooltip>
  );
}

function Conversation({ id, onBack }: { id: string; onBack: () => void }) {
  const [cat, setCat] = React.useState<FilterCategory | "all">("all");
  const [kind, setKind] = React.useState("all");
  const [delivery, setDelivery] = React.useState("all");
  const [showDelivery, setShowDelivery] = React.useState(true);
  const [filters, setFilters] = React.useState(false);
  const [live, setLive] = React.useState(true);
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState<Message | null>(null);
  const end = React.useRef<HTMLDivElement>(null);
  const chat = chats.find((c) => c.id === id);
  const isAll = id === ALL;

  const rows = messages
    .filter((m) => {
      const k = messageKind(m.kind);
      if (!isAll && m.thread.id !== id) return false;
      if (cat !== "all" && k.category !== cat) return false;
      if (kind !== "all" && m.kind !== kind) return false;
      if (delivery !== "all" && !m.deliveries.some((d) => d.state === delivery)) return false;
      if (q && !`${m.body} ${m.sender?.name ?? ""} ${m.sender?.id ?? ""}`.toLowerCase().includes(q.toLowerCase())) return false;
      return true;
    })
    .sort((a, b) => a.at.localeCompare(b.at));

  React.useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [id]);

  const title = isAll ? "全部消息" : chat?.name ?? id;
  const t = chat ? threadKind(chat.kind) : null;
  const subtitle = isAll
    ? `所有会话 · 共 ${messages.length} 条 · 面板最多保留最近 500 条`
    : `${t?.name} · ${chat?.members ? `${chat.members} 人 · 我是${ROLE_LABEL[chat.myRole ?? "member"]} · ` : ""}OneBot ${chat?.kind === "T02" || chat?.kind === "T03" ? "群号" : "用户号"} ${chat?.num}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={onBack} aria-label="返回会话列表">
          <ChevronLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">{title}</h2>
          <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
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
          <ToolButton label={live ? "暂停自动刷新" : "恢复自动刷新"} active={!live} onClick={() => setLive(!live)}>
            {live ? <Pause /> : <Play />}
          </ToolButton>
          <ToolButton label="跳到最新" onClick={() => end.current?.scrollIntoView({ behavior: "smooth", block: "end" })}>
            <ArrowDownToLine />
          </ToolButton>
        </div>
      </header>
      {filters && (
        <div className="grid gap-2 border-b bg-muted/30 px-4 py-3 sm:grid-cols-3">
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
      <div className="min-h-0 flex-1 overflow-y-auto bg-muted/20 px-4 py-3">
        {rows.length === 0 && <p className="py-16 text-center text-sm text-muted-foreground">没有符合条件的消息。</p>}
        {rows.map((m) =>
          messageKind(m.kind).category === "system" ? (
            <SystemLine key={m.id} m={m} onOpen={() => setOpen(m)} />
          ) : (
            <Bubble key={m.id} m={m} showThread={isAll} showDelivery={showDelivery} onOpen={() => setOpen(m)} />
          ),
        )}
        <div ref={end} />
      </div>
      <footer className="flex items-center justify-between gap-2 border-t px-4 py-2 text-xs text-muted-foreground">
        <span>
          显示 {rows.length} 条{live ? " · 自动刷新中" : " · 已暂停刷新"}
        </span>
        <span className="flex items-center gap-1">
          <SendIcon className="size-3.5" />
          面板只读，消息由后端经 OneBot 发送
        </span>
      </footer>
      <Detail m={open} onClose={() => setOpen(null)} />
    </div>
  );
}

export function MessagesPage() {
  const [cur, setCur] = React.useState(ALL);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  return (
    <div className="grid h-[calc(100dvh-6rem)] min-h-[32rem] gap-4 md:grid-cols-[18rem_minmax(0,1fr)]">
      <section aria-label="会话列表" className={cn("min-h-0 overflow-hidden rounded-xl border bg-card", mobileOpen && "hidden md:block")}>
        <ChatList
          cur={cur}
          onPick={(id) => {
            setCur(id);
            setMobileOpen(true);
          }}
        />
      </section>
      <section aria-label="聊天流" className={cn("min-h-0 overflow-hidden rounded-xl border bg-card", !mobileOpen && "hidden md:block")}>
        <Conversation key={cur} id={cur} onBack={() => setMobileOpen(false)} />
      </section>
    </div>
  );
}
