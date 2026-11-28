import * as React from "react";
import { CircleHelp, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CopyText, Mono, PageHeader, StateBadge, fmtTime } from "@/components/common";
import { endpoints, sends as seed, type Send } from "@/lib/mock";
import { STATE_LABEL } from "@/lib/catalog";
import { DataTable } from "@/components/data-table";
import { Avatar } from "@/components/badges";

const epName = (id: string) => endpoints.find((e) => e.id === id)?.name ?? id;
const FILTERS = ["all", "needs_review", "failed", "accepted", "submitting"] as const;

export function SendsPage() {
  const [list, setList] = React.useState<Send[]>(seed);
  const [f, setF] = React.useState<(typeof FILTERS)[number]>("all");
  const [ep, setEp] = React.useState("all");
  const [q, setQ] = React.useState("");
  const match = (s: Send, x: (typeof FILTERS)[number]) => x === "all" || s.state === x || (x === "submitting" && s.state === "queued");
  const rows = list.filter(
    (s) => match(s, f) && (ep === "all" || s.endpoint === ep) && (!q || `${s.thread} ${s.summary} ${s.action} ${s.key}`.toLowerCase().includes(q.toLowerCase())),
  );
  const review = list.filter((s) => s.state === "needs_review");

  const resolve = (s: Send, sent: boolean) => {
    setList((l) => l.map((x) => (x.id === s.id ? { ...x, state: sent ? "accepted" : "failed", detail: sent ? "人工确认：已在聊天中看到" : "人工确认：未发出。后端可以用新的请求重新发送。" } : x)));
    toast.success(sent ? "已记为已发出" : "已记为未发出");
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="发送记录" description="后端发起的发送和撤回。结果未知的记录不会自动重发，需要你核对后处理。" />

      {review.length > 0 && (
        <div className="flex flex-col gap-3 rounded-lg border border-review/35 bg-review/5 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-review">
            <CircleHelp className="size-4" />
            {review.length} 条发送结果未知
          </div>
          {review.map((s) => (
            <div key={s.id} className="flex flex-col gap-2 rounded-md border bg-card p-3 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">
                  {s.thread} · <span className="font-normal text-muted-foreground">{s.summary}</span>
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">{s.detail}</div>
              </div>
              <div className="grid shrink-0 gap-2 sm:flex">
                <Button variant="outline" className="sm:min-w-52" onClick={() => resolve(s, false)}>
                  聊天里没有，记为未发出
                </Button>
                <Button className="sm:min-w-52" onClick={() => resolve(s, true)}>
                  聊天里有，记为已发出
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <DataTable
        rows={rows}
        rowKey={(s) => s.id}
        storageKey="sends"
        minWidth={900}
        rowClassName={(s) => (s.state === "needs_review" ? "bg-review/5" : undefined)}
        empty="没有符合条件的发送记录。"
        toolbar={
          <>
            <div className="relative w-full sm:w-72">
              <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input id="send-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索会话、内容、动作或幂等键" className="pl-9" />
            </div>
            <Select value={f} onValueChange={(v) => setF(v as (typeof FILTERS)[number])}>
              <SelectTrigger aria-label="按状态筛选" className="w-full sm:w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FILTERS.map((x) => (
                  <SelectItem key={x} value={x}>
                    {x === "all" ? "全部状态" : x === "submitting" ? "进行中" : STATE_LABEL[x]}（{list.filter((s) => match(s, x)).length}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={ep} onValueChange={setEp}>
              <SelectTrigger aria-label="按端点筛选" className="w-full sm:w-40">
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
          </>
        }
        columns={[
          { id: "at", header: "时间", sort: (s) => s.at, cell: (s) => <Mono className="text-muted-foreground">{fmtTime(s.at)}</Mono> },
          {
            id: "endpoint",
            header: "端点",
            sort: (s) => epName(s.endpoint),
            cell: (s) => (
              <span className="inline-flex items-center gap-2">
                <Avatar name={epName(s.endpoint)} size="sm" className="size-6 rounded-md text-[11px]" />
                {epName(s.endpoint)}
              </span>
            ),
          },
          { id: "action", header: "动作", sort: (s) => s.action, cell: (s) => <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[12px]">{s.action}</span> },
          {
            id: "content",
            header: "会话 · 内容",
            pinned: true,
            className: "max-w-80",
            cell: (s) => (
              <>
                <div className="truncate font-medium">{s.thread}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {s.summary}
                  {s.parts > 1 && ` · 拆成 ${s.parts} 条`}
                </div>
                {s.detail && s.state !== "needs_review" && <div className="mt-0.5 text-xs text-error">{s.detail}</div>}
              </>
            ),
          },
          { id: "parts", header: "分段数", align: "right", hidden: true, sort: (s) => s.parts, cell: (s) => <span className="tabular">{s.parts}</span> },
          { id: "state", header: "状态", pinned: true, sort: (s) => s.state, cell: (s) => <StateBadge domain="send" state={s.state} /> },
          { id: "key", header: "幂等键", hidden: true, cell: (s) => <CopyText value={s.key} /> },
        ]}
      />
    </div>
  );
}
