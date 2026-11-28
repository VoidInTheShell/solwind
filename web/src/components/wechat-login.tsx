import * as React from "react";
import { ChevronRight, Loader2, LogOut, PlugZap, RefreshCw, RotateCw, ScrollText, Smartphone, TriangleAlert, Unplug } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyText, Mono, StateBadge, fmtTime } from "@/components/common";
import { Avatar } from "@/components/badges";
import { account } from "@/lib/mock";
import { REASON, advance, setDaemon, setSession, useDaemon, useSession, type LoginStep } from "@/lib/session";
import { cn } from "@/lib/utils";

/** 占位图案，不是真实二维码。 */
export function FakeQR({ className }: { className?: string }) {
  const cells: React.ReactNode[] = [];
  let s = 7;
  for (let y = 0; y < 25; y++)
    for (let x = 0; x < 25; x++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const finder = (x < 7 && y < 7) || (x > 17 && y < 7) || (x < 7 && y > 17);
      if (finder) continue;
      if (s % 3 === 0) cells.push(<rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />);
    }
  const finder = (x: number, y: number) => (
    <g key={`f${x}${y}`}>
      <rect x={x} y={y} width="7" height="7" />
      <rect x={x + 1} y={y + 1} width="5" height="5" fill="white" />
      <rect x={x + 2} y={y + 2} width="3" height="3" />
    </g>
  );
  return (
    <svg viewBox="-2 -2 29 29" className={cn("size-48 rounded-md bg-white p-1", className)} role="img" aria-label="示例二维码">
      <g fill="#111">
        {cells}
        {finder(0, 0)}
        {finder(18, 0)}
        {finder(0, 18)}
      </g>
    </svg>
  );
}

export function useCountdown(seconds: number, key: unknown) {
  const [left, setLeft] = React.useState(seconds);
  React.useEffect(() => {
    setLeft(seconds);
    const t = setInterval(() => setLeft((x) => Math.max(0, x - 1)), 1000);
    return () => clearInterval(t);
  }, [seconds, key]);
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

/** 二维码 + 遮罩（已扫码 / 过期刷新），完整登录卡和总览小卡共用。 */
export function LoginQR({ step, onRefresh, className }: { step: LoginStep; onRefresh: () => void; className?: string }) {
  return (
    <div className="relative shrink-0">
      <div className={cn(step !== "awaiting_scan" && "opacity-25 blur-[1px]")}>
        <FakeQR className={className} />
      </div>
      {step === "awaiting_approval" && (
        <div className="absolute inset-0 grid place-items-center">
          <span className="flex flex-col items-center gap-1 rounded-lg bg-background/95 px-3 py-2 text-sm font-medium shadow">
            <Smartphone className="size-5 text-primary" />
            已扫码
          </span>
        </div>
      )}
      {step === "expired" && (
        <div className="absolute inset-0 grid place-items-center">
          <Button size="sm" onClick={onRefresh}>
            <RefreshCw />
            刷新
          </Button>
        </div>
      )}
    </div>
  );
}

/** 总览里的紧凑扫码区。 */
function CompactLogin({ step, relogin }: { step: LoginStep; relogin: boolean }) {
  const [round, setRound] = React.useState(0);
  const left = useCountdown(300, `${step}-${round}`);
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
      <LoginQR step={step} className="size-36" onRefresh={() => (advance("awaiting_scan"), setRound((r) => r + 1))} />
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <StateBadge domain="operation" state={step === "expired" ? "failed" : step} />
        </div>
        <div className="text-base font-semibold">
          {step === "awaiting_scan" && (relogin ? "用原微信号扫码重新登录" : "用微信扫码登录")}
          {step === "awaiting_approval" && "请在手机上确认登录"}
          {step === "expired" && "二维码已过期"}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {step === "awaiting_scan" && (
            <>
              手机微信 ＋ → 扫一扫。有效期剩余 <Mono className="text-foreground">{left}</Mono>
            </>
          )}
          {step === "awaiting_approval" && "确认前不会更换二维码。"}
          {step === "expired" && "自动刷新次数已用完，点二维码上的“刷新”重新获取。"}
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
  const [relogin, setRelogin] = React.useState(false);
  React.useEffect(() => setRelogin(false), [s.kind]);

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
          <Button onClick={() => (setDaemon({ kind: "ready" }), toast.success("微信客户端已重启"))} className="w-32">
            <RotateCw />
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
  } else if (s.kind === "online") {
    body = (
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <Avatar name={account.nickname} size="lg" self />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-semibold">{account.nickname}</span>
              <StateBadge domain="endpoint" state="connected" prefix="在线" />
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">在线自 {fmtTime(account.since, true)}</div>
          </div>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">微信号</dt>
          <dd><Mono>{account.alias}</Mono></dd>
          <dt className="text-muted-foreground">wxid</dt>
          <dd className="min-w-0"><CopyText value={account.wxid} /></dd>
          <dt className="text-muted-foreground">self_id</dt>
          <dd className="min-w-0"><CopyText value={String(account.selfId)} /></dd>
        </dl>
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
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setRelogin(false)}>
            取消
          </Button>
        </div>
      </div>
    ) : (
      <StateRow icon={LogOut} tone="error" title="账号已退出" text={`${REASON[s.reason].title}（${fmtTime(s.at, true)}）。收发消息已暂停，资料和 ID 映射都保留。`}>
        <Button className="w-32" onClick={() => setRelogin(true)}>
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
        <Button className="w-32" onClick={() => (setSession({ kind: "online" }), toast.success("已重新连接"))}>
          <PlugZap />
          重新连接
        </Button>
      </StateRow>
    );
  } else {
    body = (
      <StateRow icon={Loader2} spin tone="progress" title="连接中断，正在自动重连" text={`第 ${s.attempt} 次重试，${s.nextRetrySec} 秒后再试。登录仍然有效，恢复后补发期间的消息。`}>
        <Button variant="outline" className="w-32" onClick={() => setSession({ kind: "disconnected", at: new Date().toISOString() })}>
          <Unplug />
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
