import { AlertTriangle, ArrowRight, CheckCircle2, ChevronRight, CircleAlert, Database, HardDrive, Hash } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dot, Loading, Mono, PageHeader, Reconnecting, StateBadge, fmtNum, fmtTime } from "@/components/common";
import { ENDPOINT_KIND_LABEL } from "@/lib/labels";
import { WechatAccountCard } from "@/components/wechat-login";
import { useLive } from "@/lib/session";
import { STATE_LEVEL, type Level } from "@/lib/catalog";
import { cn } from "@/lib/utils";
import { api, useQuery } from "@/lib/api";
import type { ConfigSnapshot } from "@/lib/types";

function ChainNode({ title, sub, level, href }: { title: string; sub: React.ReactNode; level: Level; href: string }) {
  return (
    <a href={href} className="group flex min-w-0 flex-1 items-start gap-2.5 rounded-lg border bg-card px-3 py-2.5 hover:border-primary/40">
      <span className="mt-1.5">
        <Dot level={level} />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{sub}</span>
      </span>
    </a>
  );
}

function Stat({ label, value, hint, tone, href }: { label: string; value: string; hint?: string; tone?: "review" | "error"; href?: string }) {
  const body = (
    <>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("mt-1 text-xl font-semibold tabular", tone === "review" && "text-review", tone === "error" && "text-error")}>{value}</div>
      {hint && <div className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</div>}
    </>
  );
  return href ? (
    <a href={href} className="block min-w-0 rounded-lg border bg-card px-3.5 py-3 transition-colors hover:bg-accent/50">
      {body}
    </a>
  ) : (
    <div className="min-w-0 rounded-lg border bg-card px-3.5 py-3">{body}</div>
  );
}

export function OverviewPage() {
  const { overview, stream } = useLive();
  // 端点队列满时丢弃的累计条数（签收决定 7）：Endpoint DTO 还没有这个字段，取配置快照里的可观测指标；
  // 指标每次刷新时重读。
  const observed = useQuery(() => api.get<ConfigSnapshot>("/api/config"), [overview?.metrics]);
  const droppedOf = observed.data?.observables["endpoints[].outbox.dropped"];
  const dropped = (id: string) => (typeof droppedOf === "object" ? droppedOf[id] ?? 0 : 0);
  if (!overview)
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title="总览" description="从微信到各个机器人后端的整条链路。" />
        <Card>
          <Loading />
        </Card>
      </div>
    );
  const { client, endpoints, metrics, needsReview } = overview;
  const { account, session, daemon } = client;
  const up = daemon.kind === "ready";
  // 上游控制库路由在 3.2.1 未发布：没有 storage 时隐藏相关内容
  const storage = client.storage;
  const u = storage?.unresolved ?? {};
  const n = (k: string) => u[k] ?? 0;
  const enabled = endpoints.filter((e) => e.enabled);
  const lag = metrics.lagEvents;
  const attention = [
    ...needsReview.map((s) => ({
      level: "review" as Level,
      text: `${s.thread} 的一次发送结果未知`,
      detail: s.detail ?? "",
      href: "#/sends?state=needs_review",
      action: "去核对",
    })),
    ...enabled
      .filter((e) => (STATE_LEVEL.endpoint[e.state] ?? "neutral") === "error" || e.state === "reconnecting")
      .map((e) => ({
        level: "error" as Level,
        text: `${e.name} 未连接，${e.outbox.pending} 条事件在积压`,
        detail: `${ENDPOINT_KIND_LABEL[e.kind]} → ${e.target}`,
        href: "#/endpoints",
        action: "查看端点",
      })),
    ...enabled
      .filter((e) => dropped(e.id) > 0)
      .map((e) => ({
        level: "warn" as Level,
        text: `${e.name} 的队列已满，累计丢弃 ${fmtNum(dropped(e.id))} 条最旧的事件`,
        detail: `磁盘上限 ${fmtNum(Math.round(e.outbox.limitBytes / (1 << 20)))} MB；后端离线期间积压的事件超过上限时丢最旧的，不影响其他端点`,
        href: "#/endpoints",
        action: "查看端点",
      })),
    ...(account?.pipeline === "cursor_expired"
      ? [{ level: "error" as Level, text: "上游事件游标已过期，入站已停止", detail: "缺口之后的消息需要手动跳到最新才能继续接收", href: "#/client", action: "查看详情" }]
      : []),
    ...(n("syncBatchesBlocked") > 0
      ? [{ level: "error" as Level, text: `agent-wechat 有 ${n("syncBatchesBlocked")} 个同步批次被阻塞`, detail: "之后的消息会延迟到达，见微信客户端 · 上游积压", href: "#/client", action: "查看详情" }]
      : []),
    ...(n("mediaJobsNeedReview") + n("groupMutationsNeedReview") + n("contactMutationsNeedReview") + n("recallsNeedReview") > 0
      ? [{ level: "review" as Level, text: "agent-wechat 有操作结果未知", detail: "媒体、群、联系人或撤回操作待核对", href: "#/client", action: "查看详情" }]
      : []),
  ];
  // daemon 不可用或身份未读出：账号状态未知，不是“已退出”
  const accountNode: [string, Level] =
    !up || !session
      ? ["状态未知", "neutral"]
      : ({
          online: [`${account?.nickname ?? "微信账号"} · 在线`, "ok"],
          first_run: ["未登录", "waiting"],
          signed_out: ["已退出登录", "error"],
          disconnected: ["已断开", "neutral"],
          reconnecting: ["重连中", "progress"],
        } as Record<string, [string, Level]>)[session.kind];
  const daemonNode: [string, Level] = up
    ? [`${account?.daemon.version ?? "agent-wechat"} · 运行中`, "ok"]
    : daemon.kind === "stopped"
      ? ["已停止", "error"]
      : daemon.kind === "starting"
        ? ["启动中", "progress"]
        : ["重启中", "progress"];
  const paused = !up || !account || account.pipeline === "paused";
  const acked = account?.cursor.acked;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="总览" description="从微信到各个机器人后端的整条链路。" actions={stream === "reconnecting" ? <Reconnecting /> : undefined} />

      <section aria-label="链路状态" className="flex flex-col items-stretch gap-2 md:flex-row md:items-center">
        <ChainNode title="微信账号" sub={accountNode[0]} level={accountNode[1]} href="#/client" />
        <ArrowRight className="hidden size-4 shrink-0 text-muted-foreground md:block" />
        <ChainNode title="微信客户端" sub={daemonNode[0]} level={daemonNode[1]} href="#/client" />
        <ArrowRight className="hidden size-4 shrink-0 text-muted-foreground md:block" />
        <ChainNode title="入站管线" sub={paused ? `已暂停 · 游标 #${acked ?? "—"}` : `游标 #${acked} · 落后 ${fmtNum(lag)} 条`} level={paused ? "neutral" : (STATE_LEVEL.pipeline[account.pipeline] ?? "neutral") !== "ok" ? (STATE_LEVEL.pipeline[account.pipeline] ?? "neutral") : lag > 100 ? "warn" : "ok"} href="#/client" />
        <ArrowRight className="hidden size-4 shrink-0 text-muted-foreground md:block" />
        <ChainNode
          title="OneBot 端点"
          sub={`${enabled.length - attention.filter((a) => a.level === "error").length}/${enabled.length} 正常`}
          level={attention.some((a) => a.level === "error") ? "error" : "ok"}
          href="#/endpoints"
        />
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <WechatAccountCard />
        <Card className={cn(attention.length > 0 && "border-review/30")}>
          <CardHeader className="pb-1">
            <CardTitle className="flex items-center gap-2">
              {attention.length > 0 ? <AlertTriangle className="size-4 text-review" /> : <CheckCircle2 className="size-4 text-ok" />}
              需要处理{attention.length > 0 && ` · ${attention.length}`}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-1">
            {attention.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">没有需要处理的事项。</p>
            ) : (
              <ul className="divide-y">
                {attention.map((a, i) => (
                  <li key={i} className="flex items-center gap-3 py-2.5">
                    <Dot level={a.level} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium">{a.text}</div>
                      <div className="truncate text-xs text-muted-foreground" title={a.detail}>
                        {a.detail}
                      </div>
                    </div>
                    <Button variant="outline" size="sm" asChild className="w-28 shrink-0 justify-between">
                      <a href={a.href}>
                        {a.action}
                        <ChevronRight />
                      </a>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <section aria-label="近 24 小时" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <Stat label="入站消息 · 24h" value={fmtNum(metrics.inbound24h)} hint="来自所有会话" />
        <Stat label="已转发" value={fmtNum(metrics.forwarded24h)} hint="至少投递到一个端点" />
        <Stat label="被策略过滤" value={fmtNum(metrics.filtered24h)} hint="公众号、白名单外、未 @" />
        <Stat label="后端调用" value={fmtNum(metrics.outbound24h)} hint="发送、查询等 action" />
        <Stat label="结果未知" value={String(metrics.needsReview)} hint="需人工核对" tone={metrics.needsReview ? "review" : undefined} href="#/sends?state=needs_review" />
        <Stat label="失败" value={String(metrics.failed24h)} hint="被拒绝或上游失败" tone={metrics.failed24h ? "error" : undefined} />
      </section>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>端点</CardTitle>
            <a href="#/endpoints" className="text-xs text-primary hover:underline">
              管理端点
            </a>
          </CardHeader>
          <CardContent className="overflow-x-auto px-0 pb-1">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr className="border-y bg-muted/40 text-left">
                  <th className="px-4 py-2 font-medium">名称</th>
                  <th className="px-2 py-2 font-medium">状态</th>
                  <th className="px-2 py-2 text-right font-medium">待投递</th>
                  <th className="px-2 py-2 text-right font-medium">事件 · 24h</th>
                  <th className="px-2 py-2 text-right font-medium">调用 · 24h</th>
                  <th className="px-2 py-2 text-right font-medium">失败</th>
                  <th className="px-4 py-2 text-right font-medium">最后事件</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {endpoints.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-sm text-muted-foreground">
                      还没有端点。
                    </td>
                  </tr>
                )}
                {endpoints.map((e) => (
                  <tr key={e.id} className={cn(!e.enabled && "text-muted-foreground")}>
                    <td className="px-4 py-2.5">
                      <div className="font-medium">{e.name}</div>
                      <div className="text-xs text-muted-foreground">{ENDPOINT_KIND_LABEL[e.kind]}</div>
                    </td>
                    <td className="px-2 py-2.5">
                      <StateBadge domain="endpoint" state={e.state} />
                    </td>
                    <td className={cn("px-2 py-2.5 text-right tabular", e.outbox.pending > 0 && "font-medium text-warn")}>{fmtNum(e.outbox.pending)}</td>
                    <td className="px-2 py-2.5 text-right tabular">{fmtNum(e.stats.eventsOut24h)}</td>
                    <td className="px-2 py-2.5 text-right tabular">{fmtNum(e.stats.actions24h)}</td>
                    <td className={cn("px-2 py-2.5 text-right tabular", e.stats.failed24h > 0 && "text-error")}>{e.stats.failed24h}</td>
                    <td className="px-4 py-2.5 text-right">
                      <Mono className="text-muted-foreground">{fmtTime(e.stats.lastEventAt)}</Mono>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>存储</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex items-center gap-3">
              <Database className="size-4 text-muted-foreground" />
              <div className="flex-1 text-sm">网关数据库</div>
              <Mono>{metrics.storage.dbMB} MB</Mono>
            </div>
            {storage && (
              <a href="#/client" className="-my-1 flex items-center gap-3 rounded-md py-1 hover:bg-accent/50">
                <Database className="size-4 text-muted-foreground" />
                <div className="flex-1 text-sm">agent-wechat 控制库</div>
                <Mono>{(storage.fileBytes / (1 << 20)).toFixed(1)} MB</Mono>
              </a>
            )}
            {/* 媒体缓存：solwind 不缓存媒体（按需代理上游），没有上限时不显示 */}
            {metrics.storage.mediaCacheLimitMB > 0 && (
              <div>
                <div className="flex items-center gap-3">
                  <HardDrive className="size-4 text-muted-foreground" />
                  <div className="flex-1 text-sm">媒体缓存</div>
                  <Mono>
                    {metrics.storage.mediaCacheMB} / {metrics.storage.mediaCacheLimitMB} MB
                  </Mono>
                </div>
                <div className="mt-2 ml-7 h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${metrics.storage.mediaCacheLimitMB ? Math.min(100, (metrics.storage.mediaCacheMB / metrics.storage.mediaCacheLimitMB) * 100) : 0}%` }}
                  />
                </div>
              </div>
            )}
            <div className="flex items-start gap-3">
              <Hash className="mt-0.5 size-4 text-muted-foreground" />
              <div className="flex-1 text-sm">
                ID 映射
                <div className="mt-1 grid grid-cols-3 gap-2 text-xs text-muted-foreground">
                  <span>
                    用户 <Mono className="text-foreground">{fmtNum(metrics.idMap.users)}</Mono>
                  </span>
                  <span>
                    群 <Mono className="text-foreground">{fmtNum(metrics.idMap.groups)}</Mono>
                  </span>
                  <span>
                    消息 <Mono className="text-foreground">{fmtNum(metrics.idMap.messages)}</Mono>
                  </span>
                </div>
              </div>
            </div>
            <p className="flex items-start gap-2 rounded-md bg-muted/60 px-2.5 py-2 text-xs text-muted-foreground">
              <CircleAlert className="mt-px size-3.5 shrink-0" />
              上游事件日志只保留约 10,000 条。{account?.cursor.retainedFrom ? `最早可续读游标 #${account.cursor.retainedFrom}。` : "agent-wechat 不报告最早可续读的游标。"}
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
