// 首次引导的第 2、3 步，沿用登录页的 400px 卡片（规范 §7）：
// 第 2 步扫码登录微信（与面板内的登录组件相同），第 3 步登录成功 → 进入管理面板。
// 微信已经登录（如保存的设备）时直接到第 3 步。以后的重新登录仍在面板内完成。
import * as React from "react";
import { CircleCheck, Loader2, PlugZap, RotateCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Mono, StateBadge } from "@/components/common";
import { Avatar } from "@/components/badges";
import { LoginHint, LoginQR, loginTitle, useLoginStep } from "@/components/wechat-login";
import { clientAction, useAccount, useBusy, useDaemon, useOverview, useSession } from "@/lib/session";
import { finishOnboarding } from "@/lib/onboarding";
import { AuthCard } from "@/pages/login";

function Waiting({ text }: { text: string }) {
  return (
    <div className="grid min-h-48 place-items-center rounded-md bg-muted/40" role="status">
      <span className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-6 animate-spin" />
        {text}
      </span>
    </div>
  );
}

function Later() {
  return (
    <Button variant="ghost" size="sm" className="self-center text-muted-foreground" onClick={finishOnboarding}>
      稍后再登录，先进入管理面板
    </Button>
  );
}

function ScanStep() {
  const d = useDaemon();
  const s = useSession();
  const overview = useOverview();
  const { busy, run } = useBusy();
  const { login, step } = useLoginStep(s && "step" in s ? s.step : "starting");
  let body: React.ReactNode;
  if (!overview) body = <Waiting text="正在连接管理面板…" />;
  else if (d.kind === "stopped")
    body = (
      <div className="flex flex-col items-center gap-3 rounded-md bg-error/5 p-4 text-center text-sm">
        <Unplug className="size-6 text-error" />
        <p>微信客户端（agent-wechat）已停止，暂时无法登录。</p>
        <Button size="sm" disabled={!!busy} onClick={() => run("restart", () => clientAction("restart", "已请求重启微信客户端"))}>
          {busy === "restart" ? <Loader2 className="animate-spin" /> : <RotateCw />}
          重启客户端
        </Button>
      </div>
    );
  else if (d.kind !== "ready") body = <Waiting text="微信客户端正在启动…" />;
  else if (!s) body = <Waiting text="正在读取微信登录状态…" />;
  else if (s.kind === "disconnected" || s.kind === "reconnecting")
    body = (
      <div className="flex flex-col items-center gap-3 rounded-md bg-muted/40 p-4 text-center text-sm">
        <p className="text-muted-foreground">{s.kind === "disconnected" ? "这个微信账号登录过，当前已断开，重新连接不需要扫码。" : "与微信的连接中断，正在自动重连…"}</p>
        {s.kind === "disconnected" && (
          <Button size="sm" disabled={!!busy} onClick={() => run("connect", () => clientAction("connect", "已重新连接"))}>
            {busy === "connect" ? <Loader2 className="animate-spin" /> : <PlugZap />}
            重新连接
          </Button>
        )}
      </div>
    );
  else
    body = (
      <div className="flex flex-col items-center gap-3 text-center">
        <LoginQR step={step} login={login} />
        <StateBadge domain="operation" state={step} />
        <p className="text-xs leading-relaxed text-muted-foreground">
          <LoginHint step={step} login={login} />
        </p>
      </div>
    );
  return (
    <AuthCard step={1} title={s?.kind === "first_run" || s?.kind === "signed_out" || s?.kind === "online" ? loginTitle(step, false) : "登录微信"} description="登录后，这个微信账号收到的消息会转给你配置的机器人后端。">
      {body}
      <Later />
    </AuthCard>
  );
}

function DoneStep() {
  const account = useAccount();
  return (
    <AuthCard step={2} title="微信登录成功" description="下一步：在管理面板里添加一个 OneBot 端点，把消息接到机器人后端。">
      <div className="flex items-center gap-3 rounded-lg border border-ok/30 bg-ok/5 p-3">
        <Avatar name={account?.nickname || "微信"} native={account?.wxid || undefined} size="lg" self />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-base font-semibold">
            <CircleCheck className="size-4 shrink-0 text-ok" />
            <span className="truncate">{account?.nickname || "微信账号"}</span>
          </div>
          {account?.alias && (
            <div className="text-xs text-muted-foreground">
              微信号 <Mono>{account.alias}</Mono>
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Button className="w-full" onClick={() => (finishOnboarding(), (location.hash = "/endpoints"))}>
          进入管理面板，添加端点
        </Button>
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => (finishOnboarding(), (location.hash = "/overview"))}>
          先去总览
        </Button>
      </div>
    </AuthCard>
  );
}

export function OnboardingPage() {
  const d = useDaemon();
  const s = useSession();
  const { login } = useLoginStep("starting");
  const done = d.kind === "ready" && s?.kind === "online" && login?.step !== "syncing";
  return done ? <DoneStep /> : <ScanStep />;
}
