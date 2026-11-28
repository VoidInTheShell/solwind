import * as React from "react";
import { RefreshCw, Search, Users } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CopyText, Mono, PageHeader, fmtNum, fmtTime } from "@/components/common";
import { Avatar, MiniBar, PeerBadge, RoleBadge, ThreadBadge } from "@/components/badges";
import { DataTable, type Column } from "@/components/data-table";
import { THREAD_KINDS, threadKind } from "@/lib/catalog";
import { chats as seed, endpoints, type Chat } from "@/lib/mock";
import { cn } from "@/lib/utils";

function ForwardSelect({ c, onChange }: { c: Chat; onChange: (v: Chat["forward"]) => void }) {
  const def = threadKind(c.kind).defaultForward;
  const dot = (on: boolean) => <span className={cn("size-2 shrink-0 rounded-full", on ? "bg-ok" : "bg-neutral")} />;
  const effective = c.forward === "on" || (c.forward === "default" && def);
  return (
    <Select value={c.forward} onValueChange={(v) => onChange(v as Chat["forward"])}>
      <SelectTrigger aria-label={`${c.name} 的转发设置`} className={cn("h-9 w-40 text-sm", c.forward !== "default" && "border-primary/40 bg-primary/5")}>
        <span className="flex items-center gap-2">
          {dot(effective)}
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="default">默认（{def ? "转发" : "不转发"}）</SelectItem>
        <SelectItem value="on">总是转发</SelectItem>
        <SelectItem value="off">从不转发</SelectItem>
      </SelectContent>
    </Select>
  );
}

function Effective({ c }: { c: Chat }) {
  const on = c.forward === "on" || (c.forward === "default" && threadKind(c.kind).defaultForward);
  if (!on) return <span className="text-xs text-muted-foreground">不转发</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {endpoints
        .filter((e) => e.enabled)
        .map((e) => (
          <span key={e.id} className="rounded-md bg-ok/10 px-1.5 py-px text-[11px] text-ok ring-1 ring-ok/20 ring-inset">
            {e.name}
          </span>
        ))}
    </span>
  );
}

export function ChatsPage() {
  const [list, setList] = React.useState<Chat[]>(seed);
  const [kind, setKind] = React.useState("all");
  const [q, setQ] = React.useState("");
  const rows = list.filter((c) => (kind === "all" || c.kind === kind) && (!q || `${c.name}${c.id}${c.num}`.toLowerCase().includes(q.toLowerCase())));
  const max = Math.max(...list.map((c) => c.in24h));
  const setForward = (id: string, v: Chat["forward"]) => setList((l) => l.map((x) => (x.id === id ? { ...x, forward: v } : x)));

  const columns: Column<Chat>[] = [
    {
      id: "name",
      header: "会话",
      pinned: true,
      sort: (c) => c.name,
      cell: (c) => (
        <div className="flex items-center gap-3">
          <Avatar name={c.name} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-medium">{c.name}</div>
            <div className="mt-0.5 flex gap-1">
              <ThreadBadge kind={c.kind} />
              <PeerBadge peer={c.peer} />
            </div>
          </div>
        </div>
      ),
    },
    { id: "id", header: "原生 ID", sort: (c) => c.id, cell: (c) => <CopyText value={c.id} />, className: "max-w-56" },
    { id: "num", header: "OneBot 号", sort: (c) => c.num, cell: (c) => <CopyText value={String(c.num)} /> },
    {
      id: "members",
      header: "成员",
      align: "right",
      sort: (c) => c.members ?? -1,
      cell: (c) =>
        c.members ? (
          <span className="inline-flex items-center gap-1 tabular">
            <Users className="size-3.5 text-muted-foreground" />
            {fmtNum(c.members)}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    { id: "role", header: "我的角色", sort: (c) => ({ owner: 0, admin: 1, member: 2 })[c.myRole ?? ""] ?? 3, cell: (c) => (c.members ? <RoleBadge role={c.myRole ?? "member"} /> : <span className="text-muted-foreground">—</span>) },
    {
      id: "in24h",
      header: "消息 · 24h",
      align: "right",
      sort: (c) => c.in24h,
      cell: (c) => (
        <span className="flex items-center justify-end gap-2">
          <MiniBar value={c.in24h} max={max} />
          <span className="w-9 text-right font-medium tabular">{fmtNum(c.in24h)}</span>
        </span>
      ),
    },
    { id: "last", header: "最近消息", sort: (c) => c.lastAt, cell: (c) => <Mono className="text-muted-foreground">{fmtTime(c.lastAt, true)}</Mono> },
    { id: "forward", header: "转发设置", pinned: true, cell: (c) => <ForwardSelect c={c} onChange={(v) => setForward(c.id, v)} /> },
    { id: "effective", header: "实际转发到", hidden: true, cell: (c) => <Effective c={c} /> },
  ];

  const counts = Object.fromEntries(THREAD_KINDS.map((t) => [t.id, list.filter((c) => c.kind === t.id).length]));

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="会话与 ID"
        description="每个会话的类型、OneBot 数字号和单独的转发设置。搜索框可直接输入 wxid 或数字号查对应关系。"
        actions={
          <Button variant="outline" size="sm" onClick={() => toast("已请求同步", { description: "MVP 示例：未连接后端。" })}>
            <RefreshCw />
            同步联系人与群
          </Button>
        }
      />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(c) => c.id}
        storageKey="chats"
        minWidth={980}
        rowClassName={(c) => (c.forward === "off" ? "text-muted-foreground" : undefined)}
        empty="没有符合条件的会话。"
        toolbar={
          <>
            <div className="relative w-full sm:w-80">
              <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input id="chat-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索名称、wxid、…@chatroom 或数字号" className="pl-9" />
            </div>
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger aria-label="会话类型" className="w-full sm:w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部类型（{list.length}）</SelectItem>
                {THREAD_KINDS.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}（{counts[t.id]}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        }
      />
    </div>
  );
}
