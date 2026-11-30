// 面板登录页（规范 §7）：页面居中 400px 卡片，品牌标、密码框、“登录”主按钮；
// 首次启动（后端 initialized=false）是三步引导的第 1 步：初始化令牌 + 设置管理密码；
// 第 2、3 步（扫码登录微信、完成）在 pages/onboarding.tsx，沿用同一张卡片。
import * as React from "react";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Brand } from "@/components/common";
import { ApiError, bootstrap, login } from "@/lib/api";
import { beginOnboarding, finishOnboarding } from "@/lib/onboarding";
import { cn } from "@/lib/utils";

const STEPS = ["设置管理密码", "登录微信", "完成"];
/** 卡片内的小步骤条：当前步骤用强调色，之前的步骤打勾。 */
export function StepIndicator({ current }: { current: number }) {
  return (
    <ol className="flex items-start" aria-label="初始化步骤">
      {STEPS.map((label, i) => (
        <li key={label} className="flex flex-1 flex-col items-center gap-1 text-center" aria-current={i === current ? "step" : undefined}>
          <div className="flex w-full items-center">
            <span className={cn("h-px flex-1", i === 0 ? "bg-transparent" : i <= current ? "bg-primary/60" : "bg-border")} />
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold",
                i < current ? "bg-ok text-white" : i === current ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
              )}
            >
              {i < current ? <Check className="size-3.5" /> : i + 1}
            </span>
            <span className={cn("h-px flex-1", i === STEPS.length - 1 ? "bg-transparent" : i < current ? "bg-primary/60" : "bg-border")} />
          </div>
          <span className={cn("text-xs", i === current ? "font-medium text-foreground" : "text-muted-foreground")}>{label}</span>
        </li>
      ))}
    </ol>
  );
}

/** 登录页和首次引导共用的 400px 卡片：品牌标、可选步骤条、标题和说明。 */
export function AuthCard({ title, description, step, children }: { title: React.ReactNode; description?: React.ReactNode; step?: number; children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen place-items-center bg-background px-4 py-10">
      <Card className="w-full max-w-[400px] shadow-sm">
        <CardContent className="flex flex-col gap-5 px-6 pt-5 pb-6">
          <div className="-mx-3">
            <Brand />
          </div>
          {step !== undefined && <StepIndicator current={step} />}
          <div>
            <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
            {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
          </div>
          {children}
        </CardContent>
      </Card>
    </div>
  );
}

const WORDING: Record<string, string> = {
  invalid_credentials: "密码不正确。",
  login_throttled: "失败次数过多，请 15 分钟后再试。",
  invalid_password: "管理密码至少 12 个字符。",
  already_initialized: "面板已经初始化过，请用管理密码登录。",
  network_error: "无法连接管理面板，请检查网络。",
};
const message = (e: unknown) => (e instanceof ApiError ? (WORDING[e.code] ?? `${e.wording}（${e.code}）`) : String(e));

export function LoginPage({ initialized }: { initialized: boolean }) {
  const [token, setToken] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!initialized && password !== confirm) {
      setError("两次输入的密码不一致。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (initialized) await login(password);
      else {
        beginOnboarding();
        await bootstrap(token.trim(), password);
      }
    } catch (err) {
      if (!initialized) finishOnboarding();
      setError(message(err));
      setBusy(false);
    }
  };

  return (
    <AuthCard
      step={initialized ? undefined : 0}
      title={initialized ? "登录管理面板" : "初始化管理面板"}
      description={initialized ? "输入管理密码。" : "首次启动：用初始化令牌设置管理密码。令牌保存在数据目录的 panel/manager/bootstrap-token 文件里，初始化后自动删除。"}
    >
      <form className="flex flex-col gap-4" onSubmit={submit}>
        {!initialized && (
          <div className="flex flex-col gap-2">
            <Label htmlFor="bootstrap-token">初始化令牌</Label>
            <Input id="bootstrap-token" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" className="font-mono" required autoFocus />
          </div>
        )}
        <div className="flex flex-col gap-2">
          <Label htmlFor="panel-password">{initialized ? "管理密码" : "设置管理密码"}</Label>
          <Input
            id="panel-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={initialized ? "current-password" : "new-password"}
            required
            autoFocus={initialized}
            aria-invalid={!!error || undefined}
          />
          {!initialized && <p className="text-xs text-muted-foreground">至少 12 个字符，与 OneBot、上游 token 无关。</p>}
        </div>
        {!initialized && (
          <div className="flex flex-col gap-2">
            <Label htmlFor="panel-password-confirm">再次输入</Label>
            <Input id="panel-password-confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
          </div>
        )}
        {error && (
          <p className="text-sm text-error" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={busy} className="w-full">
          {busy && <Loader2 className="animate-spin" />}
          {initialized ? "登录" : "下一步：登录微信"}
        </Button>
      </form>
    </AuthCard>
  );
}
