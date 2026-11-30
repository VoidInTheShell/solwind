import * as React from "react";
import { CircleHelp, Loader2, PanelRightOpen, RefreshCw, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { CopyText, KV, LoadError, Loading, Mono, PageHeader, StateBadge, fmtTime } from "@/components/common";
import { STATE_LABEL, mediaPlaceholders } from "@/lib/catalog";
import { DataTable, type RemotePaging } from "@/components/data-table";
import { Avatar } from "@/components/badges";
import { ApiError, api, errorText, seg, useQuery } from "@/lib/api";
import { useEndpoints, useOverview } from "@/lib/session";
import type { Page, Send, SendQuery, SendStatusResult } from "@/lib/types";

const FILTERS = ["all", "needs_review", "failed", "accepted", "submitting", "queued", "cancelled"] as const;
type Filter = (typeof FILTERS)[number];
const PAGE_SIZES = [10, 20, 50];
/** 列 id → 后端排序字段（Send DTO 字段名）。不排序时后端把结果未知的排在最前。 */
const SORT_FIELD: Record<string, string> = { at: "at", endpoint: "endpoint", action: "action", parts: "parts", state: "state" };

function useEpName() {
  const endpoints = useEndpoints();
  return (id: string) => endpoints.find((e) => e.id === id)?.name ?? id;
}

/** 后端把人工核对写进 detail：`Manual review: sent|not_sent[; 原说明]`，状态仍是事实状态。 */
function reviewOf(s: Send): { resolution: "sent" | "not_sent"; rest?: string } | null {
  const m = /^Manual review: (sent|not_sent)(?:; ([\s\S]*))?$/.exec(s.detail ?? "");
  return m ? { resolution: m[1] as "sent" | "not_sent", ...(m[2] ? { rest: m[2] } : {}) } : null;
}
function detailText(s: Send) {
  const r = reviewOf(s);
  if (!r) return s.detail;
  return `${r.resolution === "sent" ? "人工确认：聊天里有，记为已发出" : "人工确认：聊天里没有，记为未发出"}${r.rest ? `（原说明：${r.rest}）` : ""}`;
}
const unresolved = (s: Send) => s.state === "needs_review" && !reviewOf(s);
const cancellable = (s: Send) => s.state === "queued" || s.state === "submitting";

/** 读初始筛选：总览的“结果未知”链接带 ?state=needs_review。 */
function initialFilter(): Filter {
  const v = new URLSearchParams(location.hash.split("?")[1] ?? "").get("state");
  return (FILTERS as readonly string[]).includes(v ?? "") ? (v as Filter) : "all";
}

/** 人工核对：两步确认，只改记录，永不重发。 */
function ReviewActions({ s, onDone }: { s: Send; onDone: (next: Send) => void }) {
  const [confirm, setConfirm] = React.useState<"sent" | "not_sent" | null>(null);
  const [busy, setBusy] = React.useState(false);
  const run = async (resolution: "sent" | "not_sent") => {
    setBusy(true);
    try {
      const next = await api.post<Send>(`/api/sends/${seg(s.id)}/review`, { resolution });
      toast.success(resolution === "sent" ? "已记为已发出" : "已记为未发出");
      setConfirm(null);
      onDone(next);
    } catch (e) {
      toast.error("记录核对结果失败", { description: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  if (confirm)
    return (
      <div className="flex flex-col gap-2 rounded-md border border-error/40 bg-error/5 px-3 py-2 sm:flex-row sm:items-center">
        <span className="flex-1 text-xs text-error">
          {confirm === "sent" ? "只把这条记录标为已发出，不会再发送。" : "只把这条记录标为未发出，不会自动重发；需要时由后端用新的请求重新发送。"}
        </span>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="destructive" disabled={busy} onClick={() => void run(confirm)}>
            {busy && <Loader2 className="animate-spin" />}
            确认执行
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>
            取消
          </Button>
        </div>
      </div>
    );
  return (
    <div className="grid shrink-0 gap-2 sm:flex">
      <Button variant="outline" className="sm:min-w-52" onClick={() => setConfirm("not_sent")}>
        聊天里没有，记为未发出
      </Button>
      <Button className="sm:min-w-52" onClick={() => setConfirm("sent")}>
        聊天里有，记为已发出
      </Button>
    </div>
  );
}

function SendDetail({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const epName = useEpName();
  const q = useQuery(() => (id ? api.get<{ send: Send; status: SendStatusResult }>(`/api/sends/${seg(id)}`) : Promise.resolve(null)), [id]);
  const [busy, setBusy] = React.useState<"reconcile" | "cancel" | null>(null);
  const [confirmCancel, setConfirmCancel] = React.useState(false);
  const [cancelError, setCancelError] = React.useState<{ text: string; code?: string } | null>(null);
  React.useEffect(() => {
    setConfirmCancel(false);
    setCancelError(null);
  }, [id]);
  if (!id) return null;
  const d = q.data;
  const reconcile = async () => {
    setBusy("reconcile");
    try {
      q.setData(await api.post<{ send: Send; status: SendStatusResult }>(`/api/sends/${seg(id)}/reconcile`));
      toast.success("已向上游核对");
      onChanged();
    } catch (e) {
      toast.error("核对失败", { description: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const cancel = async () => {
    setBusy("cancel");
    setCancelError(null);
    try {
      await api.post<Send>(`/api/sends/${seg(id)}/cancel`);
      toast.success("已取消发送");
      setConfirmCancel(false);
      q.reload();
      onChanged();
    } catch (e) {
      // 上游拒绝（已开始发送等）：显示上游自己的说明，错误码作次要信息
      setCancelError(e instanceof ApiError ? { text: e.explanation ?? e.wording, code: e.explanation || e.wording !== e.code ? e.code : undefined } : { text: errorText(e) });
      setConfirmCancel(false);
      toast.error("取消失败", { description: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            {d?.send.thread ?? "发送记录"}
            {d && <StateBadge domain="send" state={d.send.state} />}
          </SheetTitle>
          <SheetDescription>{d ? `${d.send.action} · ${fmtTime(d.send.at, true)}` : " "}</SheetDescription>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-5">
          {!d ? (
            q.error ? <LoadError error={q.error} onRetry={q.reload} /> : <Loading />
          ) : (
            <>
              {unresolved(d.send) && (
                <div className="flex flex-col gap-3 rounded-lg border border-review/35 bg-review/5 p-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-review">
                    <CircleHelp className="size-4" />
                    发送结果未知，先去聊天里看一眼
                  </div>
                  {d.send.detail && <div className="text-xs text-muted-foreground">{d.send.detail}</div>}
                  <ReviewActions
                    s={d.send}
                    onDone={(next) => {
                      q.setData({ ...d, send: next });
                      onChanged();
                    }}
                  />
                </div>
              )}
              <KV
                items={[
                  ["端点", epName(d.send.endpoint)],
                  ["动作", <Mono>{d.send.action}</Mono>],
                  ["会话", d.send.thread],
                  ["内容", d.send.summary ? mediaPlaceholders(d.send.summary) : "—"],
                  ["分段数", <span className="tabular">{d.send.parts}</span>],
                  ["幂等键", <CopyText value={d.send.key} />],
                  ["说明", detailText(d.send) ?? "—"],
                ]}
              />
              <section className="flex flex-col gap-3">
                <h3 className="text-sm font-semibold">上游发送状态</h3>
                <KV
                  items={[
                    ["幂等键", <CopyText value={d.status.idempotency_key} />],
                    ["状态", <StateBadge domain="send" state={d.status.state} />],
                    ["需要核对", d.status.needs_review ? "是" : "否"],
                  ]}
                />
                {d.status.parts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">上游没有返回分段状态。</p>
                ) : (
                  <ul className="divide-y rounded-lg border">
                    {d.status.parts.map((p, i) => (
                      <li key={p.key} className="flex flex-col gap-1.5 px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium">第 {i + 1} 条</span>
                          <Mono className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{p.key}</Mono>
                          {p.progress != null && <span className="text-xs tabular text-muted-foreground">{Math.round(p.progress * 100)}%</span>}
                          <StateBadge domain="send" state={p.state} />
                        </div>
                        {(p.native_send_id || p.job_id || p.message_id != null || p.error_code) && (
                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                            {p.native_send_id && <span>发送 ID <CopyText value={p.native_send_id} /></span>}
                            {p.job_id && <span>任务 ID <CopyText value={p.job_id} /></span>}
                            {p.message_id != null && <span>消息号 <CopyText value={String(p.message_id)} /></span>}
                            {p.error_code && <span className="text-error">错误码 <Mono>{p.error_code}</Mono></span>}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </SheetBody>
        {d && (
          <SheetFooter className="flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => void reconcile()}>
              {busy === "reconcile" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              核对
            </Button>
            {cancellable(d.send) &&
              (!confirmCancel ? (
                <Button variant="outline" size="sm" className="text-error" disabled={!!busy} onClick={() => setConfirmCancel(true)}>
                  <X />
                  取消发送
                </Button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-error">只有上游还没开始发送时才能取消；已开始的会被拒绝。</span>
                  <Button size="sm" variant="destructive" disabled={!!busy} onClick={() => void cancel()}>
                    {busy === "cancel" && <Loader2 className="animate-spin" />}
                    确认执行
                  </Button>
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setConfirmCancel(false)}>
                    取消
                  </Button>
                </div>
              ))}
            {cancelError && (
              <span className="text-xs text-error sm:basis-full">
                上游拒绝取消：{cancelError.text}
                {cancelError.code && <span className="ml-1.5 font-mono text-muted-foreground">{cancelError.code}</span>}
              </span>
            )}
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function SendsPage() {
  const endpoints = useEndpoints();
  const epName = useEpName();
  const overview = useOverview();
  const [f, setF] = React.useState<Filter>(initialFilter);
  const [ep, setEp] = React.useState("all");
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [page, setPage] = React.useState(0);
  const [size, setSize] = React.useState(PAGE_SIZES[0]);
  const [sort, setSort] = React.useState<RemotePaging["sort"]>(null);
  const [open, setOpen] = React.useState<string | null>(null);
  React.useEffect(() => {
    const t = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  React.useEffect(() => setPage(0), [f, ep, query, size, sort]);
  const data = useQuery(() => {
    const params: SendQuery = {
      page: page + 1,
      pageSize: size as SendQuery["pageSize"],
      q: query || undefined,
      state: f === "all" ? undefined : f,
      endpoint: ep === "all" ? undefined : ep,
      sort: sort ? SORT_FIELD[sort.id] : undefined,
      order: sort ? (sort.dir === 1 ? "asc" : "desc") : undefined,
    };
    return api.get<Page<Send>>("/api/sends", params as Record<string, string | number | undefined>);
  }, [page, size, query, f, ep, sort]);
  const rows = data.data?.items ?? [];
  // 顶部待核对清单来自状态流（总览同源），人工核对过的不再出现
  const review = overview?.needsReview ?? [];
  const filtered = !!query || f !== "all" || ep !== "all";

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
                  {s.thread} · <span className="font-normal text-muted-foreground">{mediaPlaceholders(s.summary)}</span>
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">{s.detail}</div>
              </div>
              <ReviewActions s={s} onDone={() => data.reload()} />
            </div>
          ))}
        </div>
      )}

      <DataTable
        remote={{ total: data.data?.total ?? 0, page, size, onPage: setPage, onSize: setSize, sort, onSort: setSort }}
        pageSizes={PAGE_SIZES}
        rows={rows}
        rowKey={(s) => s.id}
        storageKey="sends"
        minWidth={900}
        rowClassName={(s) => (unresolved(s) ? "bg-review/5" : undefined)}
        empty={!data.data ? data.error ? <LoadError error={data.error} onRetry={data.reload} className="min-h-0 py-0" /> : <Loading className="min-h-0 py-0" /> : filtered ? "没有符合条件的发送记录。" : "还没有发送记录。"}
        toolbar={
          <>
            <div className="relative w-full sm:w-72">
              <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input id="send-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索会话、内容、动作或幂等键" className="pl-9" />
            </div>
            <Select value={f} onValueChange={(v) => setF(v as Filter)}>
              <SelectTrigger aria-label="按状态筛选" className="w-full sm:w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FILTERS.map((x) => (
                  <SelectItem key={x} value={x}>
                    {x === "all" ? "全部状态" : STATE_LABEL[x]}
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
          { id: "at", header: "时间", sort: (s) => s.at, cell: (s) => <Mono className="text-muted-foreground">{fmtTime(s.at, true)}</Mono> },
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
                  {mediaPlaceholders(s.summary)}
                  {s.parts > 1 && ` · 拆成 ${s.parts} 条`}
                </div>
                {s.detail && !unresolved(s) && <div className={reviewOf(s) ? "mt-0.5 text-xs text-muted-foreground" : "mt-0.5 text-xs text-error"}>{detailText(s)}</div>}
              </>
            ),
          },
          { id: "parts", header: "分段数", align: "right", hidden: true, sort: (s) => s.parts, cell: (s) => <span className="tabular">{s.parts}</span> },
          { id: "state", header: "状态", pinned: true, sort: (s) => s.state, cell: (s) => <StateBadge domain="send" state={s.state} /> },
          { id: "key", header: "幂等键", hidden: true, cell: (s) => <CopyText value={s.key} /> },
          {
            id: "open",
            header: "",
            pinned: true,
            align: "right",
            cell: (s) => (
              <Button variant="ghost" size="sm" onClick={() => setOpen(s.id)} aria-label={`查看 ${s.thread} 的发送详情`}>
                <PanelRightOpen />
                详情
              </Button>
            ),
          },
        ]}
      />
      <SendDetail id={open} onClose={() => setOpen(null)} onChanged={data.reload} />
    </div>
  );
}
