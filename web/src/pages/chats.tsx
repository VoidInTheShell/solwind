import * as React from "react";
import { Loader2, RefreshCw, Search, Users } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CopyText, LoadError, Loading, Mono, PageHeader, fmtNum, fmtTime } from "@/components/common";
import { Avatar, MiniBar, PeerBadge, RoleBadge, ThreadBadge } from "@/components/badges";
import { DataTable, type Column, type RemotePaging } from "@/components/data-table";
import { THREAD_KINDS, stateLabel, threadKind } from "@/lib/catalog";
import type { Chat, Page, PanelRoutes } from "@/lib/types";
import { api, errorText, seg, useQuery } from "@/lib/api";
import { useEndpoints } from "@/lib/session";
import { cn } from "@/lib/utils";

function ForwardSelect({ c, onChange, disabled }: { c: Chat; onChange: (v: Chat["forward"]) => void; disabled?: boolean }) {
  const def = threadKind(c.kind).defaultForward;
  const dot = (on: boolean) => <span className={cn("size-2 shrink-0 rounded-full", on ? "bg-ok" : "bg-neutral")} />;
  const effective = c.forward === "on" || (c.forward === "default" && def);
  return (
    <Select value={c.forward} onValueChange={(v) => onChange(v as Chat["forward"])} disabled={disabled}>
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
  const endpoints = useEndpoints();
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

/** 列 id → 后端排序字段（Chat DTO 字段名）。 */
const SORT_FIELD: Record<string, string> = { name: "name", id: "id", num: "num", members: "members", role: "myRole", in24h: "in24h", last: "lastAt" };
const PAGE_SIZES = [10, 20, 50];
const SYNC_POLL_MS = 1500;
type SyncStatus = PanelRoutes["GET /api/chats/sync/:id"]["response"];
const syncPart = (p: SyncStatus["contacts"]) => `${stateLabel("operation", p.state)}${p.code ? `（${p.code}）` : ""}`;

export function ChatsPage() {
  const [kind, setKind] = React.useState("all");
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [page, setPage] = React.useState(0);
  const [size, setSize] = React.useState(PAGE_SIZES[0]);
  const [sort, setSort] = React.useState<RemotePaging["sort"]>(null);
  const [saving, setSaving] = React.useState<string | null>(null);
  const [syncing, setSyncing] = React.useState(false);
  React.useEffect(() => {
    const t = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  React.useEffect(() => setPage(0), [kind, query, size, sort]);
  const data = useQuery(
    () =>
      api.get<Page<Chat>>("/api/chats", {
        page: page + 1,
        pageSize: size,
        q: query,
        kind: kind === "all" ? undefined : kind,
        sort: sort ? SORT_FIELD[sort.id] : undefined,
        order: sort ? (sort.dir === 1 ? "asc" : "desc") : undefined,
      }),
    [page, size, query, kind, sort],
  );
  const list = data.data?.items ?? [];
  const rows = list;
  const max = Math.max(1, ...list.map((c) => c.in24h));
  const setForward = async (c: Chat, v: Chat["forward"]) => {
    setSaving(c.id);
    try {
      const next = await api.patch<Chat>(`/api/chats/${seg(c.id)}`, { forward: v });
      if (data.data) data.setData({ ...data.data, items: data.data.items.map((x) => (x.id === c.id ? next : x)) });
    } catch (e) {
      toast.error(`${c.name} 的转发设置保存失败`, { description: errorText(e) });
    } finally {
      setSaving(null);
    }
  };
  // 卸载后停止轮询
  const alive = React.useRef(true);
  React.useEffect(() => () => void (alive.current = false), []);
  const sync = async () => {
    setSyncing(true);
    const t = toast.loading("正在同步联系人与群…");
    try {
      const { operationId } = await api.post<{ operationId: string }>("/api/chats/sync");
      for (;;) {
        await new Promise((r) => setTimeout(r, SYNC_POLL_MS));
        if (!alive.current) return;
        const s = await api.get<SyncStatus>(`/api/chats/sync/${seg(operationId)}`);
        const description = `联系人：${syncPart(s.contacts)} · 群：${syncPart(s.groups)}`;
        if (s.state === "running") {
          toast.loading("正在同步联系人与群…", { id: t, description });
          continue;
        }
        if (s.state === "succeeded") toast.success("联系人与群已同步", { id: t, description });
        else toast.error("同步未完成", { id: t, description });
        data.reload();
        return;
      }
    } catch (e) {
      toast.error("同步失败", { id: t, description: errorText(e) });
    } finally {
      if (alive.current) setSyncing(false);
    }
  };

  const columns: Column<Chat>[] = [
    {
      id: "name",
      header: "会话",
      pinned: true,
      sort: (c) => c.name,
      cell: (c) => (
        <div className="flex items-center gap-3">
          <Avatar name={c.name} native={c.id} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-medium">{c.name}</div>
            <div className="mt-0.5 flex gap-1">
              <ThreadBadge kind={c.kind} />
              <PeerBadge peer={c.peer} thread={c.kind} />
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
    { id: "role", header: "我的角色", sort: (c) => ({ owner: 0, admin: 1, member: 2 })[c.myRole ?? ""] ?? 3, cell: (c) => (c.myRole ? <RoleBadge role={c.myRole} /> : <span className="text-muted-foreground">—</span>) },
    {
      id: "in24h",
      header: "消息 · 24h",
      align: "right",
      sort: (c) => c.in24h,
      // 后端尚未提供会话的 24h 计数时为 0：显示“—”，不显示假数字
      cell: (c) =>
        c.in24h ? (
          <span className="flex items-center justify-end gap-2">
            <MiniBar value={c.in24h} max={max} />
            <span className="w-9 text-right font-medium tabular">{fmtNum(c.in24h)}</span>
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    { id: "last", header: "最近消息", sort: (c) => c.lastAt, cell: (c) => <Mono className="text-muted-foreground">{fmtTime(c.lastAt, true)}</Mono> },
    { id: "forward", header: "转发设置", pinned: true, cell: (c) => <ForwardSelect c={c} disabled={saving === c.id} onChange={(v) => void setForward(c, v)} /> },
    { id: "effective", header: "实际转发到", hidden: true, cell: (c) => <Effective c={c} /> },
  ];


  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="会话与 ID"
        description="每个会话的类型、OneBot 数字号和单独的转发设置。搜索框可直接输入 wxid 或数字号查对应关系。"
        actions={
          <Button variant="outline" size="sm" disabled={syncing} onClick={() => void sync()}>
            {syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            同步联系人与群
          </Button>
        }
      />
      <DataTable
        remote={{ total: data.data?.total ?? 0, page, size, onPage: setPage, onSize: setSize, sort, onSort: setSort }}
        pageSizes={PAGE_SIZES}
        rows={rows}
        columns={columns}
        rowKey={(c) => c.id}
        storageKey="chats"
        minWidth={980}
        rowClassName={(c) => (c.forward === "off" ? "text-muted-foreground" : undefined)}
        empty={!data.data ? data.error ? <LoadError error={data.error} onRetry={data.reload} className="min-h-0 py-0" /> : <Loading className="min-h-0 py-0" /> : query || kind !== "all" ? "没有符合条件的会话。" : "还没有会话。点“同步联系人与群”从微信拉取。"}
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
                <SelectItem value="all">全部类型</SelectItem>
                {THREAD_KINDS.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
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
