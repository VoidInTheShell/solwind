import * as React from "react";
import { Activity, Check, CircleCheck, CircleHelp, Cpu, Database, FastForward, Loader2, LogOut, PlugZap, RotateCw, ScrollText, TriangleAlert, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyText, KV, LevelBadge, Loading, Mono, PageHeader, Reconnecting, StateBadge, fmtBytes, fmtNum, fmtTime } from "@/components/common";
import { UNRESOLVED_META } from "@/lib/labels";
import { stateLabel } from "@/lib/catalog";
import { useAuth } from "@/lib/api";
import { Avatar } from "@/components/badges";
import { REASON, cancelLogin, clientAction, useBusy, useLive, type LoginStep, type Session } from "@/lib/session";
import type { Account, Daemon, UpstreamStorage } from "@/lib/types";
import { LoginHint, LoginQR, loginTitle, useLoginDuration, useLoginStep } from "@/components/wechat-login";
import { cn } from "@/lib/utils";

/** 扫码登录卡：首次登录和重新登录共用。 */
function LoginCard({ step: sessionStep, relogin, alias }: { step: LoginStep; relogin: boolean; alias?: string }) {
  const { login, step } = useLoginStep(sessionStep);
  const scanned = ["awaiting_approval", "authenticating", "syncing"].includes(step);
  return (
    <Card className="overflow-hidden">
      <CardContent className="grid gap-6 p-0 sm:grid-cols-[auto_minmax(0,1fr)]">
        <div className="flex flex-col items-center gap-3 border-b bg-muted/30 px-8 py-6 sm:border-r sm:border-b-0">
          <LoginQR step={step} login={login} />
          <p className="max-w-48 text-center text-xs text-muted-foreground">
            <LoginHint step={step} login={login} />
          </p>
        </div>
        <div className="flex flex-col gap-4 px-6 pb-6 sm:py-6 sm:pl-0">
          <div className="flex flex-wrap items-center gap-2">
            <StateBadge domain="operation" state={step} />

          </div>
          <h2 className="text-lg font-semibold">{loginTitle(step, relogin)}</h2>
          <ol className="flex flex-col gap-2 text-sm">
            {[
              ["打开手机微信，点右上角 ＋ → 扫一扫", scanned],
              ["扫描左侧二维码", scanned],
              ["在手机上点“登录”", step === "authenticating" || step === "syncing"],
            ].map(([t, done], i) => (
              <li key={i} className="flex items-center gap-2.5">
                <span className={cn("grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold", done ? "bg-ok text-white" : "bg-muted text-muted-foreground")}>
                  {done ? <Check className="size-3" /> : i + 1}
                </span>
                <span className={cn(done && "text-muted-foreground line-through decoration-1")}>{t}</span>
              </li>
            ))}
          </ol>
          {relogin && (
            <p className="flex items-start gap-2 rounded-md bg-warn/10 px-3 py-2 text-xs text-foreground/80">
              <TriangleAlert className="mt-px size-3.5 shrink-0 text-warn" />
              请用原来的微信号{alias ? <> <Mono>{alias}</Mono> </> : ""}扫码。换成别的微信号会被视为换绑，后端看到的 self_id 和所有数字号都会变化。
            </p>
          )}
          <div className="mt-auto flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={!login || step === "syncing"} onClick={() => login && void cancelLogin(login.id)}>
              取消登录
            </Button>
            <a href="#/system?cat=wechat&sec=login" className="inline-flex items-center px-2 text-xs text-primary hover:underline">
              登录设置
            </a>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function ReasonCard({ s }: { s: Extract<Session, { kind: "signed_out" }> }) {
  const r = REASON[s.reason] ?? { title: s.reason, summary: "" };
  return (
    <div className="rounded-xl border border-error/30 bg-error/5 p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-error/15 text-error">
          <LogOut className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">已退出登录：{r.title}</h2>
            <span className="text-xs text-muted-foreground">{fmtTime(s.at, true)}</span>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{r.summary}</p>
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            {r.causes && (
              <div>
                <div className="text-xs font-medium">可能的原因</div>
                <ul className="mt-1 list-disc pl-4 text-xs leading-relaxed text-muted-foreground">
                  {r.causes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
                <p className="mt-1 text-[11px] text-muted-foreground">微信不会告诉具体是哪一种，可以在手机上查看“设置 → 设备”。</p>
              </div>
            )}
            <div>
              <div className="text-xs font-medium">现在的影响</div>
              <ul className="mt-1 list-disc pl-4 text-xs leading-relaxed text-muted-foreground">
                <li>收发消息已暂停，后端调用发送会返回失败</li>
                <li>各端点心跳里的 status.online 变为 false</li>
                <li>资料、聊天记录和 ID 映射都保留，重新登录后继续</li>
              </ul>
            </div>
          </div>
          {(s.source || s.serviceCode != null) && (
            <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
              {s.source && (
                <span className="rounded bg-background px-1.5 py-0.5 ring-1 ring-border">
                  来源 <Mono>{s.source}</Mono>
                </span>
              )}
              {s.serviceCode != null && (
                <span className="rounded bg-background px-1.5 py-0.5 ring-1 ring-border">
                  服务码 <Mono>{s.serviceCode}</Mono>
                </span>
              )}
              <span className="rounded bg-background px-1.5 py-0.5 ring-1 ring-border">
                上游事件 <Mono>account.updated · auth_required</Mono>
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Onboarding({ step, version }: { step: LoginStep; version?: string }) {
  const steps = [
    { label: "启动微信客户端", sub: `agent-wechat${version ? ` ${version.replace(/^wx /, "")}` : ""} · 已就绪`, state: "done" },
    { label: "扫码登录微信", sub: step === "awaiting_scan" || step === "expired" ? "进行中" : stateLabel("operation", step), state: "current" },
    { label: "添加 OneBot 端点", sub: "把消息接到 Hermes、MaiBot 等后端", state: "todo" },
  ];
  return (
    <div className="rounded-xl border bg-card p-5">
      <h2 className="text-lg font-semibold">欢迎使用 Solwind</h2>
      <p className="mt-1 text-sm text-muted-foreground">首次使用需要登录一个微信账号。登录后，这个账号收到的消息会转给你配置的机器人后端。</p>
      <ol className="mt-4 grid gap-2 sm:grid-cols-3">
        {steps.map((s, i) => (
          <li
            key={s.label}
            className={cn(
              "flex items-start gap-3 rounded-lg border p-3",
              s.state === "current" && "border-primary bg-primary/5 ring-1 ring-primary/30",
              s.state === "todo" && "opacity-70",
            )}
          >
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold",
                s.state === "done" ? "bg-ok text-white" : s.state === "current" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
              )}
            >
              {s.state === "done" ? <Check className="size-3.5" /> : i + 1}
            </span>
            <span>
              <span className="block text-sm font-medium">{s.label}</span>
              <span className="block text-xs text-muted-foreground">{s.sub}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ProfileCard({ firstLoginDone, account }: { firstLoginDone?: boolean; account: Account | null }) {
  const [confirm, setConfirm] = React.useState(false);
  const { busy, run } = useBusy();
  const duration = useLoginDuration(account?.since);
  return (
    <>
      {firstLoginDone && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-ok/30 bg-ok/5 p-4">
          <CircleCheck className="size-5 text-ok" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold">登录成功</div>
            <div className="text-xs text-muted-foreground">下一步：添加一个 OneBot 端点，把消息接到机器人后端。</div>
          </div>
          <Button asChild size="sm">
            <a href="#/endpoints">添加端点</a>
          </Button>
        </div>
      )}
      <Card>
        <CardContent className="flex flex-col gap-4 pt-4 sm:flex-row sm:items-center">
          <Avatar name={account?.nickname || "微信"} native={account?.wxid || undefined} size="lg" self />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold">{account?.nickname || "—"}</h2>
              <StateBadge domain="endpoint" state="connected" />
            </div>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>
                微信号 <Mono className="text-foreground">{account?.alias || "—"}</Mono>
              </span>
              <span>wxid {account ? <CopyText value={account.wxid} /> : "—"}</span>
              <span>OneBot self_id {account ? <CopyText value={String(account.selfId)} /> : "—"}</span>
              <span title={account?.since ? `登录于 ${fmtTime(account.since, true)}` : undefined}>{duration ? `已登录 ${duration}` : "登录时间未知"}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => run("disconnect", () => clientAction("disconnect", "已断开连接，登录信息保留"))}>
              {busy === "disconnect" ? <Loader2 className="animate-spin" /> : <Unplug />}
              断开连接
            </Button>
            {!confirm ? (
              <Button variant="outline" size="sm" className="text-error" onClick={() => setConfirm(true)}>
                <LogOut />
                退出登录
              </Button>
            ) : (
              <div className="flex items-center gap-2 rounded-md border border-error/40 bg-error/5 px-2 py-1">
                <span className="text-xs">退出后需要重新扫码，确定？</span>
                <Button size="sm" variant="destructive" disabled={!!busy} onClick={() => run("logout", async () => (await clientAction("logout", "已退出登录")) && setConfirm(false))}>
                  {busy === "logout" && <Loader2 className="animate-spin" />}
                  确认执行
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
                  取消
                </Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </>
  );
}

function StatusCard({ s }: { s: Extract<Session, { kind: "disconnected" | "reconnecting" }> }) {
  const recon = s.kind === "reconnecting";
  const { busy, run } = useBusy();
  return (
    <Card>
      <CardContent className="flex flex-col gap-4 pt-4 sm:flex-row sm:items-center">
        <span className={cn("grid size-14 shrink-0 place-items-center rounded-xl", recon ? "bg-progress/10 text-progress" : "bg-muted text-muted-foreground")}>
          {recon ? <Loader2 className="size-6 animate-spin" /> : <Unplug className="size-6" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{recon ? "连接中断，正在自动重连" : "已断开连接"}</h2>
            <StateBadge domain="endpoint" state={recon ? "reconnecting" : "disabled"} />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {recon
              ? `与微信服务器的连接暂时中断（第 ${s.attempt} 次重试，${s.nextRetrySec} 秒后再试）。登录仍然有效，不需要扫码；期间收到的消息恢复后补发。`
              : `${fmtTime(s.at, true)} 手动断开。登录信息仍然保留，点“重新连接”即可恢复，不需要扫码。`}
          </p>
        </div>
        <Button
          variant={recon ? "outline" : "default"}
          size="sm"
          disabled={!!busy}
          onClick={() => run("x", () => (recon ? clientAction("disconnect", "已停止重连") : clientAction("connect", "已重新连接")))}
        >
          {busy ? <Loader2 className="animate-spin" /> : recon ? <Unplug /> : <PlugZap />}
          {recon ? "停止重连" : "重新连接"}
        </Button>
      </CardContent>
    </Card>
  );
}

const since = (iso: string | undefined) => {
  if (!iso) return "—";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  const h = Math.floor(s / 3600);
  return h < 24 ? `${h} 小时 ${Math.round((s % 3600) / 60)} 分` : `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
};

/** 内置 daemon：agent-wechat 进程本身。替代原先的静态 agent-wechat 卡片。 */
function DaemonCard({ d, account, managedHint }: { d: Daemon; account: Account | null; managedHint: boolean }) {
  const dm = account?.daemon;
  // 账号未读出时按面板会话报告的运行方式显示
  const managed = dm ? dm.mode === "managed" : managedHint;
  const { busy, run } = useBusy();
  const state =
    d.kind === "ready" ? (
      <LevelBadge level="ok">运行中</LevelBadge>
    ) : d.kind === "stopped" ? (
      <LevelBadge level="error">已停止</LevelBadge>
    ) : (
      <LevelBadge level="progress">{d.kind === "starting" ? "启动中" : "重启中"}</LevelBadge>
    );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Cpu className="size-4 text-muted-foreground" />
          {managed ? "内置 daemon" : "外部 daemon"}
          {state}
        </CardTitle>
        <a className="text-xs text-primary hover:underline" href="#/system?cat=wechat">
          运行设置
        </a>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {d.kind === "restarting" && (
          <p className="flex items-start gap-2 rounded-md bg-progress/8 px-3 py-2 text-xs">
            <Loader2 className="mt-px size-3.5 shrink-0 animate-spin text-progress" />
            {fmtTime(d.at, true)} 进程退出（退出码 {d.exitCode}），第 {d.attempt}/{d.maxAttempts} 次自动重启，{d.nextRetrySec} 秒后再试。期间账号状态未知，恢复后从游标续读。
          </p>
        )}
        {d.kind === "stopped" && (
          <p className="flex items-start gap-2 rounded-md bg-error/8 px-3 py-2 text-xs">
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-error" />
            连续 {d.attempts} 次启动失败（最后退出码 {d.exitCode}），已停止自动重启。查看上游日志定位原因后手动重启。
          </p>
        )}
        <KV
          items={[
            ["运行方式", managed ? "托管（随 solwind 启停）" : "连接已有 daemon"],
            ["版本", <Mono>{dm?.version || "—"}</Mono>],
            // 托管进程字段只在进程已启动时存在；外部 daemon 不显示
            ...(managed && d.kind === "ready" && dm?.pid !== undefined
              ? ([
                  ["进程", <Mono>PID {dm.pid}</Mono>],
                  ["运行时长", <span>{since(dm.startedAt)}</span>],
                ] as [React.ReactNode, React.ReactNode][])
              : []),
            ...(managed && dm?.restarts24h !== undefined ? ([["自动重启 · 24h", <Mono className={dm.restarts24h ? "text-warn" : ""}>{dm.restarts24h} 次</Mono>]] as [React.ReactNode, React.ReactNode][]) : []),
            ["监听地址", <Mono>{dm?.url || "—"}</Mono>],
            ...(managed && dm?.dataDir ? ([["数据目录", <CopyText value={dm.dataDir} />]] as [React.ReactNode, React.ReactNode][]) : []),
            [
              "令牌权限",
              <span className="flex flex-wrap gap-1">
                {/* agent-wechat 不报告令牌的实际权限：空表示未知 */}
                {(account?.scopes ?? []).length === 0 && <span className="text-muted-foreground">未知（agent-wechat 不报告令牌权限）</span>}
                {(account?.scopes ?? []).map((s) => (
                  <span key={s} className="rounded border px-1.5 font-mono text-[11px]">
                    {s}
                  </span>
                ))}
              </span>,
            ],
          ]}
        />
        {managed && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant={d.kind === "stopped" ? "default" : "outline"}
              size="sm"
              className="w-28"
              disabled={!!busy}
              onClick={() => run("restart", () => clientAction("restart", d.kind === "stopped" ? "已请求启动微信客户端" : "已请求重启微信客户端", "登录状态保留，事件流从游标续读。"))}
            >
              {busy ? <Loader2 className="animate-spin" /> : <RotateCw />}
              {d.kind === "stopped" ? "启动" : "重启"}
            </Button>
            <Button variant="outline" size="sm" className="w-28" asChild>
              <a href="#/logs">
                <ScrollText />
                上游日志
              </a>
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** 事件流：SSE 连接本身 + 游标。 */
function StreamCard({ d, account }: { d: Daemon; account: Account | null }) {
  const [confirm, setConfirm] = React.useState(false);
  const { busy, run } = useBusy();
  const st = account?.stream;
  const cur = account?.cursor;
  const lagN = cur ? Number(cur.newest) - Number(cur.acked) : NaN;
  const lag = Number.isFinite(lagN) ? lagN : null;
  const up = d.kind === "ready" && !!account;
  const pipeline = account?.pipeline;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Activity className="size-4 text-muted-foreground" />
          事件流
          {up && pipeline && pipeline !== "paused" ? <StateBadge domain="pipeline" state={pipeline} /> : <LevelBadge level="neutral">已暂停</LevelBadge>}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <KV
          items={[
            [
              "连接",
              up && st ? (
                st.state === "connected" ? (
                  <span>
                    SSE 已连接 <span className="text-xs text-muted-foreground">· 自 {fmtTime(st.connectedAt, true)}</span>
                  </span>
                ) : (
                  <span className="text-progress">重连中</span>
                )
              ) : (
                <span className="text-muted-foreground">{d.kind === "ready" ? "账号状态未知，等待读取" : "daemon 不可用，等待恢复"}</span>
              ),
            ],
            ["最后事件", st?.lastEventAt ? <span>{fmtTime(st.lastEventAt, true)} <span className="text-xs text-muted-foreground">· {since(st.lastEventAt)}</span></span> : "—"],
            ["重连 · 24h", <Mono>{st ? `${st.reconnects24h} 次` : "—"}</Mono>],
            ["已确认游标", <Mono>#{cur?.acked || "—"}</Mono>],
            ["上游最新", <Mono>#{cur?.newest || "—"}</Mono>],
            ["落后", <Mono className={lag !== null && lag > 100 ? "text-warn" : ""}>{lag === null ? "—" : `${fmtNum(lag)} 条`}</Mono>],
            ["最早可续读", cur?.retainedFrom ? <Mono>#{cur.retainedFrom}</Mono> : <span className="text-muted-foreground">未知</span>],
            ["消费者名", <Mono>solwind</Mono>],
          ]}
        />
        <p className="mt-3 text-xs text-muted-foreground">游标过期时 solwind 会停止收消息并在总览告警，不会自动跳过缺口。</p>
        {pipeline === "cursor_expired" && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" variant={confirm ? "destructive" : "outline"} className="min-w-24" disabled={!!busy} onClick={() => (confirm ? run("skip", async () => (await clientAction("skip-to-latest", "已跳到最新游标", "跳过的范围已写入运行日志。")) && setConfirm(false)) : setConfirm(true))}>
              {busy ? <Loader2 className="animate-spin" /> : <FastForward />}
              {confirm ? "确认执行" : "跳到最新"}
            </Button>
            {confirm && (
              <>
                <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
                  取消
                </Button>
                <span className="text-xs text-error">缺口内的消息不会再收到，确认后立即生效。</span>
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const LEVEL_OF = { info: "neutral", warn: "warn", review: "review", error: "error" } as const;

/** agent-wechat 账号控制库：未完结工作（卡在上游的发送、同步、媒体）+ 存储占用。 */
function UpstreamStorageCard({ u }: { u: UpstreamStorage }) {
  const rows = Object.entries(u.unresolved).filter(([, n]) => n > 0);
  const attention = rows.filter(([k]) => ["review", "error"].includes(UNRESOLVED_META[k]?.level ?? "info"));
  const max = Math.max(1, ...u.tables.map((t) => t.bytes));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Database className="size-4 text-muted-foreground" />
          上游积压与存储
          {attention.length > 0 ? <LevelBadge level="review">{attention.reduce((n, [, v]) => n + v, 0)} 项需处理</LevelBadge> : <LevelBadge level="ok">无积压</LevelBadge>}
        </CardTitle>
        <span className="text-xs text-muted-foreground">更新于 {fmtTime(u.checkedAt)}</span>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-3">
          <div className="text-xs font-medium text-muted-foreground">未完结的上游工作</div>
          {rows.length === 0 ? (
            <p className="rounded-md bg-muted/50 px-3 py-6 text-center text-sm text-muted-foreground">agent-wechat 没有挂起的同步、发送或媒体任务。</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {rows.map(([k, n]) => {
                const m = UNRESOLVED_META[k] ?? { label: k, group: "其他", level: "info" as const };
                return (
                  <li key={k} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <span className="w-9 shrink-0 text-xs text-muted-foreground">{m.group}</span>
                    <span className="min-w-0 flex-1">{m.label}</span>
                    <LevelBadge level={LEVEL_OF[m.level]}>{fmtNum(n)}</LevelBadge>
                    {k === "sendsNeedReview" && (
                      <a href="#/sends" className="w-12 text-right text-xs text-primary hover:underline">
                        去核对
                      </a>
                    )}
                    {k !== "sendsNeedReview" && <span className="w-12" />}
                  </li>
                );
              })}
            </ul>
          )}
          {u.blockedControls.length > 0 && (
            <div className="rounded-lg border border-error/30 bg-error/5 p-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <TriangleAlert className="size-4 text-error" />
                被阻塞的同步批次
              </div>
              <ul className="mt-2 flex flex-col gap-1.5 text-xs">
                {u.blockedControls.map((b, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Mono className="text-foreground">
                      type {b.messageType ?? "—"}
                      {b.systemKind ? ` · ${b.systemKind}` : ""}
                    </Mono>
                    <span className="text-muted-foreground">{b.peerKind === "group" ? "群聊" : b.peerKind ?? "—"}</span>
                    <span className="text-muted-foreground">
                      {b.commands} 条 / {b.batches} 批
                    </span>
                    <span className="w-full text-muted-foreground">{b.reason}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-muted-foreground">被阻塞批次之后的消息会延迟到达。通常升级 agent-wechat 后可继续应用。</p>
            </div>
          )}
          {u.skippedControls.length > 0 && (
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer select-none">已跳过的不支持指令 · {fmtNum(u.skippedControls.reduce((n, x) => n + x.commands, 0))} 条（不影响收发）</summary>
              <ul className="mt-2 flex flex-col gap-1 pl-4">
                {u.skippedControls.map((x, i) => (
                  <li key={i}>
                    <Mono className="text-foreground">{x.classification ?? `type ${x.messageType}`}</Mono> · {x.commands} 条 · {x.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <div className="flex flex-col gap-3">
          <div className="text-xs font-medium text-muted-foreground">控制库 control.sqlite</div>
          <div className="grid grid-cols-3 gap-2">
            {[
              ["占用", fmtBytes(u.fileBytes)],
              ["可回收", fmtBytes(u.freeBytes)],
              ["防重放摘要", fmtNum(u.retiredKeys)],
            ].map(([l, v]) => (
              <div key={l} className="rounded-lg bg-muted/50 px-3 py-2">
                <div className="text-xs text-muted-foreground">{l}</div>
                <div className="mt-0.5 font-semibold tabular">{v}</div>
              </div>
            ))}
          </div>
          <ul className="flex flex-col gap-2">
            {u.tables.map((t) => (
              <li key={t.name} className="text-xs">
                <div className="flex justify-between gap-2">
                  <Mono className="text-foreground">{t.name}</Mono>
                  <span className="text-muted-foreground tabular">
                    {fmtNum(t.rows)} 行 · {fmtBytes(t.bytes)}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary/70" style={{ width: `${(t.bytes / max) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}

export function ClientPage() {
  const { overview, stream } = useLive();
  const auth = useAuth();
  const header = <PageHeader title="微信客户端" description="solwind 内置 agent-wechat 作为微信客户端，绑定一个微信账号收发消息。" actions={stream === "reconnecting" ? <Reconnecting /> : undefined} />;
  if (!overview)
    return (
      <div className="flex flex-col gap-4">
        {header}
        <Card>
          <Loading />
        </Card>
      </div>
    );
  const { session: s, daemon: d, account, storage } = overview.client;
  const managedHint = account ? account.daemon.mode === "managed" : auth.state === "ready" && auth.session.managed;

  return (
    <div className="flex flex-col gap-4">
      {header}

      {d.kind === "ready" && (
        <>
          {!s && (
            <Card>
              <CardContent className="flex flex-col gap-4 pt-4 sm:flex-row sm:items-center">
                <span className="grid size-14 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
                  <CircleHelp className="size-6" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-base font-semibold">账号状态未知</h2>
                  <p className="mt-1 text-sm text-muted-foreground">正在读取微信账号的登录状态，读出后自动更新。期间入站管线暂停。</p>
                </div>
              </CardContent>
            </Card>
          )}
          {s?.kind === "online" && overview.client.login?.step === "syncing" && <LoginCard step="syncing" relogin={false} />}
          {s?.kind === "online" && overview.client.login?.step !== "syncing" && <ProfileCard firstLoginDone={s.firstLoginDone} account={account} />}
          {s?.kind === "first_run" && (
            <>
              <Onboarding step={s.step} version={account?.daemon.version} />
              <LoginCard step={s.step} relogin={false} />
            </>
          )}
          {s?.kind === "signed_out" && (
            <>
              <ReasonCard s={s} />
              <LoginCard step={s.step} relogin alias={account?.alias} />
            </>
          )}
          {(s?.kind === "disconnected" || s?.kind === "reconnecting") && <StatusCard s={s} />}
        </>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <DaemonCard d={d} account={account} managedHint={managedHint} />
        {s?.kind !== "first_run" && <StreamCard d={d} account={account} />}
      </div>
      {s?.kind !== "first_run" && storage && <UpstreamStorageCard u={storage} />}
    </div>
  );
}
