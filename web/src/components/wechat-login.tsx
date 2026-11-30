import * as React from "react";
import { ChevronRight, CircleCheck, CircleHelp, Clock, Loader2, LogOut, PlugZap, RotateCw, ScrollText, Smartphone, TriangleAlert, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyText, Dot, Mono, StateBadge, fmtTime } from "@/components/common";
import { MessageTrend } from "@/components/message-trend";
import { Avatar } from "@/components/badges";
import {
  REASON,
  cancelLogin,
  clientAction,
  ensureLogin,
  refreshLogin,
  reloadClient,
  useAccount,
  useBusy,
  useDaemon,
  useLive,
  useLogin,
  useOverview,
  useSession,
  type LoginStep,
} from "@/lib/session";
import type { LoginAttempt } from "@/lib/types";
import { cn } from "@/lib/utils";

/** 有效期倒计时，跟随登录尝试的 expiresAt；没有截止时间时显示“—”。 */
export function useCountdown(expiresAt: string | null | undefined) {
  const left = () => (expiresAt ? Math.max(0, Math.round((Date.parse(expiresAt) - Date.now()) / 1000)) : null);
  const [value, setValue] = React.useState(left);
  React.useEffect(() => {
    setValue(left());
    if (!expiresAt) return;
    const t = setInterval(() => setValue(left()), 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expiresAt]);
  return value === null ? "—" : `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

/** 当前登录尝试的步骤：有登录尝试时以它为准，否则取会话里的步骤。 */
export function useLoginStep(fallback: LoginStep) {
  const login = useLogin();
  return { login, step: login?.step ?? fallback };
}

/** 本次登录的时长，“已登录 3 小时 12 分”，每 30 秒更新。 */
export function useLoginDuration(since: string | null | undefined) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, [since]);
  if (!since) return null;
  const min = Math.max(0, Math.floor((now - Date.parse(since)) / 60000));
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  return d ? `${d} 天 ${h} 小时` : h ? `${h} 小时 ${m} 分` : m ? `${m} 分钟` : "不到 1 分钟";
}

/** 登录尝试失效的原因（上游 reason / code / 终止状态），显示在“二维码已失效”下面一行。 */
const EXPIRED_REASON: Record<string, string> = {
  expired: "二维码已过期。",
  attempt_deadline: "二维码已过期。",
  operation_expired: "二维码已过期。",
  cancelled: "登录已取消。",
  rejected: "手机上拒绝了这次登录。",
  needs_login: "需要重新扫码登录。",
  login_poll_failed: "确认登录时微信返回失败。",
  login_lan_challenge_failed: "手机无法通过局域网连到这台电脑，检查网络后再试。",
  failed: "登录失败。",
};
export const expiredReason = (reason?: string) => (reason ? (EXPIRED_REASON[reason] ?? `登录失败（${reason}）。`) : "二维码已过期。");

/** 各步骤的标题，完整登录卡、总览小卡和首次引导共用。 */
export function loginTitle(step: LoginStep, relogin: boolean) {
  return {
    starting: "正在获取二维码",
    awaiting_scan: relogin ? "用原微信号扫码重新登录" : "用微信扫码登录",
    awaiting_approval: "请在手机上确认登录",
    authenticating: "已确认，正在登录",
    syncing: "登录成功",
    expired: "二维码已失效",
  }[step];
}
/** 标题下的一行说明；awaiting_scan 带有效期倒计时。 */
export function LoginHint({ step, login }: { step: LoginStep; login: LoginAttempt | null }) {
  const left = useCountdown(login?.expiresAt);
  if (step === "awaiting_scan")
    return (
      <>
        手机微信 ＋ → 扫一扫。有效期剩余 <Mono className="text-foreground">{left}</Mono>
      </>
    );
  return {
    starting: "稍等几秒，二维码马上出现。",
    awaiting_approval: "已扫码。在手机上点“登录”，确认前不会更换二维码。",
    authenticating: "手机已确认，正在建立登录，通常几秒内完成。",
    syncing: "正在同步联系人和群，完成后自动进入在线状态。",
    expired: `${expiredReason(login?.reason)}点二维码重新获取。`,
  }[step];
}

/** 二维码上方的居中浮层卡片。 */
function Overlay({ children }: { children: React.ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center p-2">
      <span className="flex max-w-full flex-col items-center gap-1.5 rounded-lg bg-background/95 px-3 py-2 text-center text-sm font-medium shadow" role="status">
        {children}
      </span>
    </div>
  );
}

/**
 * 二维码区，完整登录卡、总览小卡和首次引导共用。按登录步骤显示：获取中（占位 + 转圈）、
 * 二维码、已扫码 / 已确认 / 登录成功浮层、失效（淡化 + 点击刷新）。二维码由面板本地地址提供，不暴露上游令牌。
 */
export function LoginQR({ step, login, className }: { step: LoginStep; login: LoginAttempt | null; className?: string }) {
  const [refreshing, setRefreshing] = React.useState(false);
  const [slow, setSlow] = React.useState(false);
  const [broken, setBroken] = React.useState<string | null>(null);
  const starting = useLive().loginStarting;
  React.useEffect(() => {
    if (!login) ensureLogin();
  }, [login]);
  const fetching = refreshing || starting;
  React.useEffect(() => {
    setSlow(false);
    if (!fetching) return;
    const t = setTimeout(() => setSlow(true), 1500);
    return () => clearTimeout(t);
  }, [fetching]);
  const refresh = async () => {
    if (fetching) return;
    setRefreshing(true);
    try {
      if (login) await refreshLogin(login.id);
      else await ensureLogin(false);
    } finally {
      setRefreshing(false);
    }
  };
  // 没有登录尝试且没在获取（自动获取失败）也给刷新入口。
  const stale = step === "expired" || (!login && !starting);
  const placeholder = !login || (step === "starting" && !stale) || broken === login.qrUrl;
  const box = cn("size-48 rounded-md bg-white p-1", className);
  const qr = placeholder ? (
    <div className={cn(box, "grid place-items-center")} />
  ) : (
    <img key={login.qrUrl} src={login.qrUrl} alt="微信登录二维码" className={box} onError={() => (setBroken(login.qrUrl), void reloadClient())} />
  );
  if (stale)
    return (
      <button
        type="button"
        className="group relative shrink-0 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={() => void refresh()}
        aria-label={fetching ? "正在获取二维码" : "刷新二维码"}
        aria-busy={fetching || undefined}
      >
        <div className="opacity-25 blur-[1px] transition-opacity group-hover:opacity-35">{qr}</div>
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
          <span className="grid size-12 place-items-center rounded-full bg-background/95 text-primary shadow ring-1 ring-border transition-transform group-hover:scale-105">
            {fetching ? <Loader2 className="size-6 animate-spin" /> : <RotateCw className="size-6" />}
          </span>
          {fetching && slow && <span className="rounded bg-background/90 px-1.5 text-xs text-muted-foreground">正在获取二维码…</span>}
        </div>
      </button>
    );
  if (placeholder && step === "starting")
    return (
      <div className={cn(box, "grid shrink-0 place-items-center bg-muted/60 text-muted-foreground")} role="status">
        <span className="flex flex-col items-center gap-2 text-xs">
          <Loader2 className="size-6 animate-spin" />
          正在获取二维码…
        </span>
      </div>
    );
  return (
    <div className="relative shrink-0">
      <div className={cn(step !== "awaiting_scan" && "opacity-25 blur-[1px]")}>{qr}</div>
      {step === "awaiting_approval" && (
        <Overlay>
          <span className="relative">
            <Smartphone className="size-5 text-primary" />
            <span className="absolute -top-0.5 -right-1">
              <Dot level="progress" pulse />
            </span>
          </span>
          已扫码
          <span className="text-xs font-normal text-muted-foreground">请在手机上确认</span>
        </Overlay>
      )}
      {step === "authenticating" && (
        <Overlay>
          <Loader2 className="size-5 animate-spin text-progress" />
          已确认
          <span className="text-xs font-normal text-muted-foreground">正在登录…</span>
        </Overlay>
      )}
      {step === "syncing" && (
        <Overlay>
          <CircleCheck className="size-5 text-ok" />
          登录成功
          <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
            <Loader2 className="size-3 animate-spin" />
            正在同步联系人和群…
          </span>
        </Overlay>
      )}
    </div>
  );
}

/** 总览里的紧凑扫码区。 */
function CompactLogin({ step: sessionStep, relogin }: { step: LoginStep; relogin: boolean }) {
  const { login, step } = useLoginStep(sessionStep);
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
      <LoginQR step={step} login={login} className="size-36" />
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <StateBadge domain="operation" state={step} />
        </div>
        <div className="text-base font-semibold">{loginTitle(step, relogin)}</div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          <LoginHint step={step} login={login} />
        </p>
        {relogin && (
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-warn" />
            换成别的微信号会被视为换绑，self_id 会变化。
          </p>
        )}
      </div>
    </div>
  );
}

function StateRow({
  icon: Icon,
  tone,
  title,
  text,
  spin,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  tone: "error" | "progress" | "neutral";
  title: React.ReactNode;
  text: React.ReactNode;
  spin?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <span
          className={cn(
            "grid size-11 shrink-0 place-items-center rounded-xl",
            tone === "error" && "bg-error/12 text-error",
            tone === "progress" && "bg-progress/10 text-progress",
            tone === "neutral" && "bg-muted text-muted-foreground",
          )}
        >
          <Icon className={cn("size-5", spin && "animate-spin")} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-base font-semibold">{title}</div>
          <p className="mt-0.5 text-sm text-muted-foreground">{text}</p>
        </div>
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

/**
 * 总览的“微信账号”卡：在线时展示账号资料；首次安装直接给二维码；
 * 退出 / 断开 / 重连 / 内置 daemon 不可用时给出状态和下一步按钮。
 */
export function WechatAccountCard({ className }: { className?: string }) {
  const s = useSession();
  const d = useDaemon();
  const account = useAccount();
  const login = useLogin();
  const hourly = useOverview()?.metrics.hourly;
  const duration = useLoginDuration(account?.since);
  const { busy, run } = useBusy();
  const [relogin, setRelogin] = React.useState(false);
  React.useEffect(() => setRelogin(false), [s?.kind]);

  let body: React.ReactNode;
  if (d.kind !== "ready") {
    body =
      d.kind === "restarting" || d.kind === "starting" ? (
        <StateRow
          icon={Loader2}
          spin
          tone="progress"
          title="微信客户端正在重启"
          text={
            d.kind === "restarting"
              ? `agent-wechat 进程意外退出（退出码 ${d.exitCode}），第 ${d.attempt}/${d.maxAttempts} 次自动重启，${d.nextRetrySec} 秒后再试。账号状态暂时未知，恢复后从游标续读，不丢消息。`
              : "agent-wechat 正在启动，稍后显示账号状态。"
          }
        >
          <Button variant="outline" asChild className="w-32 justify-between">
            <a href="#/client">
              查看详情
              <ChevronRight />
            </a>
          </Button>
        </StateRow>
      ) : (
        <StateRow
          icon={Unplug}
          tone="error"
          title="微信客户端已停止"
          text={`agent-wechat 连续 ${d.attempts} 次启动失败（最后退出码 ${d.exitCode}），已停止自动重启。收发消息暂停，账号状态未知。`}
        >
          <Button onClick={() => run("restart", () => clientAction("restart", "已请求重启微信客户端"))} disabled={!!busy} className="w-32">
            {busy === "restart" ? <Loader2 className="animate-spin" /> : <RotateCw />}
            重启客户端
          </Button>
          <Button variant="outline" asChild className="w-32">
            <a href="#/logs">
              <ScrollText />
              查看日志
            </a>
          </Button>
        </StateRow>
      );
  } else if (!s) {
    // daemon 可用但还没读出账号身份：状态未知，不当作“已退出”
    body = <StateRow icon={CircleHelp} tone="neutral" title="账号状态未知" text="正在读取微信账号的登录状态，读出后自动更新。收发消息暂停。" />;
  } else if (s.kind === "online" && login?.step === "syncing") {
    // 登录成功、首次同步未完成：保留扫码区的“登录成功 · 正在同步”，同步完成后切到在线视图
    body = <CompactLogin step="syncing" relogin={false} />;
  } else if (s.kind === "online") {
    body = (
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <Avatar name={account?.nickname || "微信"} native={account?.wxid || undefined} size="lg" self />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-semibold">{account?.nickname || "—"}</span>
              <StateBadge domain="endpoint" state="connected" prefix="在线" />
            </div>
            <div className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground" title={account?.since ? `登录于 ${fmtTime(account.since, true)}` : undefined}>
              <Clock className="size-3" />
              {duration ? `已登录 ${duration}` : "登录时间未知"}
            </div>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
          <dl className="grid h-fit grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">微信号</dt>
            <dd><Mono>{account?.alias || "—"}</Mono></dd>
            <dt className="text-muted-foreground">wxid</dt>
            <dd className="min-w-0">{account ? <CopyText value={account.wxid} /> : "—"}</dd>
            <dt className="text-muted-foreground">self_id</dt>
            <dd className="min-w-0">{account ? <CopyText value={String(account.selfId)} /> : "—"}</dd>
          </dl>
          <MessageTrend buckets={hourly} />
        </div>
        {s.firstLoginDone && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-ok/8 px-3 py-2 text-sm">
            <span className="flex-1">登录成功。下一步：添加一个 OneBot 端点。</span>
            <Button size="sm" asChild>
              <a href="#/endpoints">添加端点</a>
            </Button>
          </div>
        )}
      </div>
    );
  } else if (s.kind === "first_run") {
    body = <CompactLogin step={s.step} relogin={false} />;
  } else if (s.kind === "signed_out") {
    body = relogin ? (
      <div className="flex flex-col gap-3">
        <CompactLogin step={s.step} relogin />
        <div>
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => (login && void cancelLogin(login.id), setRelogin(false))}>
            取消
          </Button>
        </div>
      </div>
    ) : (
      <StateRow icon={LogOut} tone="error" title="账号已退出" text={`${REASON[s.reason]?.title ?? s.reason}（${fmtTime(s.at, true)}）。收发消息已暂停，资料和 ID 映射都保留。`}>
        <Button className="w-32" onClick={() => (ensureLogin(false), setRelogin(true))}>
          重新登录
        </Button>
        <Button variant="outline" asChild className="w-32 justify-between">
          <a href="#/client">
            查看原因
            <ChevronRight />
          </a>
        </Button>
      </StateRow>
    );
  } else if (s.kind === "disconnected") {
    body = (
      <StateRow icon={Unplug} tone="neutral" title="已断开连接" text={`${fmtTime(s.at, true)} 手动断开，登录信息保留，重新连接不需要扫码。`}>
        <Button className="w-32" disabled={!!busy} onClick={() => run("connect", () => clientAction("connect", "已重新连接"))}>
          {busy === "connect" ? <Loader2 className="animate-spin" /> : <PlugZap />}
          重新连接
        </Button>
      </StateRow>
    );
  } else {
    body = (
      <StateRow icon={Loader2} spin tone="progress" title="连接中断，正在自动重连" text={`第 ${s.attempt} 次重试，${s.nextRetrySec} 秒后再试。登录仍然有效，恢复后补发期间的消息。`}>
        <Button variant="outline" className="w-32" disabled={!!busy} onClick={() => run("disconnect", () => clientAction("disconnect", "已停止重连"))}>
          {busy === "disconnect" ? <Loader2 className="animate-spin" /> : <Unplug />}
          停止重连
        </Button>
      </StateRow>
    );
  }

  return (
    <Card className={className}>
      <CardHeader className="pb-1">
        <CardTitle className="flex items-center gap-2">
          <Smartphone className="size-4 text-muted-foreground" />
          微信账号
        </CardTitle>
        <a href="#/client" className="text-xs text-primary hover:underline">
          微信客户端
        </a>
      </CardHeader>
      <CardContent className="pt-2">{body}</CardContent>
    </Card>
  );
}
