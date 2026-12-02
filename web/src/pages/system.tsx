import * as React from "react";
import { toast } from "sonner";
import { Database, Eye, EyeOff, Image, Info, KeyRound, Loader2, Palette, ShieldCheck, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field, KV, LoadError, Loading, Mono, PageHeader } from "@/components/common";
import { ConfigGroup, configuredOf, parseBackoffPreview, setAutoValues, useConfigValues, type Values } from "@/components/config-form";
import { ApiError, api, errorText, loadSession, useAuth, useQuery } from "@/lib/api";
import { useLeaveGuard, routeOf } from "@/lib/leave";
import type { ConfigSnapshot } from "@/lib/types";
import { CONFIG } from "@/lib/config-schema";
import { SETTINGS_TREE, itemsOf, uncoveredKeys, visibleSectionKeys, type RunMode, type SettingsCategory, type SettingsSection } from "@/lib/settings-tree";
import { cn } from "@/lib/utils";
import { applyTheme, loadPrefs, savePrefs, themeMode, type ThemeMode } from "@/lib/preferences";

const ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  image: Image,
  smartphone: Smartphone,
  shield: ShieldCheck,
  database: Database,
  palette: Palette,
  info: Info,
};

const ABOUT: SettingsCategory = { id: "about", label: "关于", icon: "info", description: "版本与当前运行环境信息。", sections: [] };
const CATS = [...SETTINGS_TREE, ABOUT];

if (import.meta.env.DEV) {
  const missing = uncoveredKeys();
  if (missing.length) console.warn("[settings] 未归类的配置项：", missing);
}

function readLoc() {
  const p = new URLSearchParams(location.hash.split("?")[1] ?? "");
  return { cat: p.get("cat") ?? CATS[0].id, sec: p.get("sec") };
}
const go = (cat: string, sec?: string) => (location.hash = `/system?cat=${cat}${sec ? `&sec=${sec}` : ""}`);

const PASSWORD_ERROR_ZH: Record<string, string> = {
  invalid_credentials: "当前密码不正确，请重新输入。",
  invalid_password: "新密码长度至少 12 个字符，且不能包含控制字符。",
  login_throttled: "密码尝试次数过多，请 15 分钟后再试。",
  invalid_request: "输入格式无效，请检查后重试。",
  csrf_rejected: "安全校验失败，请刷新页面后重试。",
  unauthenticated: "登录已失效，请重新登录。",
};

function passwordErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    return PASSWORD_ERROR_ZH[e.code] ?? errorText(e);
  }
  return e instanceof Error ? e.message : "修改密码失败，请稍后重试。";
}

function PasswordInput({
  id,
  value,
  onChange,
  placeholder,
  autoComplete,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoComplete?: string;
  disabled?: boolean;
}) {
  const [show, setShow] = React.useState(false);
  return (
    <div className="relative">
      <Input
        id={id}
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        disabled={disabled}
        className="pr-9 font-mono"
      />
      <button
        type="button"
        className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
        onClick={() => setShow(!show)}
        aria-label={show ? "隐藏" : "显示"}
      >
        {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [currentPassword, setCurrentPassword] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!open) {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setError(null);
      setSubmitting(false);
    }
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword) {
      setError("请输入当前管理密码。");
      return;
    }
    if ([...newPassword].length < 12) {
      setError("新密码长度至少 12 个字符。");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("两次输入的新密码不一致。");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await api.post<{ authenticated: false }>("/api/session/password", { currentPassword, newPassword });
      onOpenChange(false);
      toast.success("管理密码已修改，请用新密码重新登录");
      void loadSession();
    } catch (err) {
      const msg = passwordErrorMessage(err);
      setError(msg);
      if (err instanceof ApiError && err.code === "unauthenticated") {
        onOpenChange(false);
        void loadSession();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !submitting && onOpenChange(o)}>
      <DialogContent>
        <form onSubmit={(e) => void submit(e)}>
          <DialogHeader>
            <DialogTitle>修改管理密码</DialogTitle>
            <DialogDescription>修改成功后，所有已登录的浏览器都会立即退出，需要用新密码重新登录。</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {error && <p className="rounded-md bg-error/8 px-3 py-2 text-xs text-error">{error}</p>}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pwd-current">当前密码</Label>
              <PasswordInput
                id="pwd-current"
                value={currentPassword}
                onChange={setCurrentPassword}
                placeholder="请输入当前管理密码"
                autoComplete="current-password"
                disabled={submitting}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pwd-new">新密码</Label>
              <PasswordInput
                id="pwd-new"
                value={newPassword}
                onChange={setNewPassword}
                placeholder="至少 12 个字符"
                autoComplete="new-password"
                disabled={submitting}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pwd-confirm">确认新密码</Label>
              <PasswordInput
                id="pwd-confirm"
                value={confirmPassword}
                onChange={setConfirmPassword}
                placeholder="请再次输入新密码"
                autoComplete="new-password"
                disabled={submitting}
              />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting && <Loader2 className="animate-spin" />}
              确认修改
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 左侧两级菜单 */
function Tree({ cat, sec, mode }: { cat: string; sec: string | null; mode: RunMode }) {
  return (
    <nav aria-label="设置分类" className="flex flex-col gap-0.5">
      {CATS.map((c) => {
        const Icon = ICON[c.icon];
        const active = c.id === cat;
        return (
          <div key={c.id}>
            <button
              type="button"
              onClick={() => go(c.id)}
              className={cn(
                "flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[15px] transition-colors",
                active ? "bg-primary text-primary-foreground shadow-sm" : "text-foreground/80 hover:bg-accent",
              )}
            >
              <Icon className="size-4 shrink-0" />
              <span className="flex-1 font-medium">{c.label}</span>
            </button>
            {active && c.sections.length > 0 && (
              <ul className="my-1 ml-[1.15rem] flex flex-col border-l pl-2">
                {c.sections.map((s) => {
                  const vis = visibleSectionKeys(s, mode);
                  const count = vis.common.length + vis.advanced.length;
                  return (
                    <li key={s.id}>
                      <button
                        type="button"
                        onClick={() => go(c.id, s.id)}
                        className={cn(
                          "w-full rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
                          sec === s.id ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {s.label}
                        {count > 0 && <span className="ml-1 text-[11px] opacity-60 tabular">{count}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}

function MobileTree({ cat, sec }: { cat: string; sec: string | null }) {
  const value = sec ? `${cat}/${sec}` : cat;
  return (
    <Select
      value={value}
      onValueChange={(v) => {
        const [c, s] = v.split("/");
        go(c, s);
      }}
    >
      <SelectTrigger aria-label="设置分类" className="w-full lg:hidden">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {CATS.map((c) => (
          <SelectGroup key={c.id}>
            <SelectLabel>{c.label}</SelectLabel>
            <SelectItem value={c.id}>{c.label} · 全部</SelectItem>
            {c.sections.map((s) => (
              <SelectItem key={s.id} value={`${c.id}/${s.id}`}>
                {"　"}
                {s.label}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

function SectionCard({
  catId,
  s,
  mode,
  values,
  set,
  dirty,
  configured,
  onOpenPasswordDialog,
}: {
  catId: string;
  s: SettingsSection;
  mode: RunMode;
  values: Record<string, unknown>;
  set: (k: string, v: unknown) => void;
  dirty: Set<string>;
  configured: Record<string, boolean>;
  onOpenPasswordDialog: () => void;
}) {
  const vis = visibleSectionKeys(s, mode);
  const customFields: Record<string, React.ReactNode> = {
    "manager.password": (
      <Field
        label="管理密码"
        hint="用于登录本管理面板的密码（至少 12 个字符）。修改后所有已登录的浏览器都会退出，需要用新密码重新登录。"
      >
        <div>
          <Button type="button" variant="outline" onClick={onOpenPasswordDialog}>
            <KeyRound />
            修改管理密码
          </Button>
        </div>
      </Field>
    ),
  };
  return (
    <section id={`sec-${s.id}`} className="scroll-mt-16 rounded-lg border bg-card">
      <header className="flex items-baseline gap-2 border-b bg-muted/30 px-4 py-2.5">
        <h3 className="text-sm font-semibold">{s.label}</h3>
        {s.description && <p className="min-w-0 text-xs text-muted-foreground">{s.description}</p>}
      </header>
      <div className="px-4">
        <ConfigGroup
          groupId={`sys:${catId}:${s.id}`}
          common={itemsOf(vis.common)}
          advanced={itemsOf(vis.advanced)}
          values={values}
          set={set}
          dirty={dirty}
          configured={configured}
          customFields={customFields}
        />
      </div>
    </section>
  );
}

// 界面偏好只存在当前浏览器（不经后端），见 lib/preferences.ts
const isPref = (k: string) => k.startsWith("preferences.");

/** 后端读回的值 → 表单值：密钥只回 {configured}，表单留空（留空保存即保留现值）；自动值显示推算结果。 */
function seedOf(snap: ConfigSnapshot): Values {
  // 显示模式以 solwind.theme 为准（顶栏的主题切换也写它）
  const out: Values = { ...loadPrefs(), "preferences.appearance.mode": themeMode() };
  for (const [k, v] of Object.entries(snap.values)) {
    out[k] = v !== null && typeof v === "object" && !Array.isArray(v) && "configured" in v ? "" : v;
  }
  for (const [k, a] of Object.entries(snap.automatic)) {
    if (a && (out[k] === "" || out[k] === undefined)) out[k] = a.value;
  }
  return out;
}

function CategoryPanel({
  c,
  sec,
  mode,
  snap,
  onSaved,
}: {
  c: SettingsCategory;
  sec: string | null;
  mode: RunMode;
  snap: ConfigSnapshot;
  onSaved: (s: ConfigSnapshot) => void;
}) {
  const keys = c.sections.flatMap((s) => {
    const vis = visibleSectionKeys(s, mode);
    return [...vis.common, ...vis.advanced];
  });
  const items = itemsOf(keys).filter((i) => i.key !== "manager.password");
  const { values, set, dirty, reset, commit } = useConfigValues(items, seedOf(snap));
  const configured = React.useMemo(() => configuredOf(snap.values as Record<string, unknown>), [snap.values]);
  const [saving, setSaving] = React.useState(false);
  const [pwdOpen, setPwdOpen] = React.useState(false);
  const restart = [...dirty].some((k) => CONFIG.find((i) => i.key === k)?.apply === "restart");

  const themeDirtyRef = React.useRef(false);
  themeDirtyRef.current = dirty.has("preferences.appearance.mode");
  React.useEffect(() => {
    return () => {
      if (themeDirtyRef.current) applyTheme(themeMode());
    };
  }, []);

  // 离开本页或切到别的分类会丢失改动
  useLeaveGuard(
    dirty.size > 0,
    (next, prev) =>
      routeOf(next) !== routeOf(prev) ||
      new URLSearchParams(next.hash.split("?")[1] ?? "").get("cat") !== new URLSearchParams(prev.hash.split("?")[1] ?? "").get("cat"),
  );
  React.useEffect(() => {
    if (sec) document.getElementById(`sec-${sec}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    else window.scrollTo({ top: 0 });
  }, [sec, c.id]);

  const onSet = (k: string, v: unknown) => {
    set(k, v);
    if (k === "preferences.appearance.mode") applyTheme(v as ThemeMode);
  };

  const onReset = () => {
    if (dirty.has("preferences.appearance.mode")) {
      applyTheme(themeMode());
    }
    reset();
  };

  const save = async () => {
    if (dirty.has("upstream.sse.reconnectBackoffMs")) {
      const check = parseBackoffPreview(String(values["upstream.sse.reconnectBackoffMs"] ?? ""));
      if (!check.ok) {
        toast.error("消息通道重连间隔格式无效", { description: check.message });
        return;
      }
    }
    const patch: Values = {};
    const prefs: Values = {};
    for (const i of items) {
      if (!dirty.has(i.key)) continue;
      const v = values[i.key];
      if (isPref(i.key)) prefs[i.key] = v;
      else if ((i.secret || i.type === "secret") && v === "") continue; // 留空保留现值
      else patch[i.key] = Array.isArray(v) ? v.filter((x) => x !== "") : v;
    }
    setSaving(true);
    try {
      savePrefs(prefs);
      if (Object.keys(patch).length === 0) {
        commit();
        toast.success("已保存并应用");
        return;
      }
      const saved = await api.patch<ConfigSnapshot>("/api/config", { revision: snap.revision, values: patch });
      const applied = await api.post<ConfigSnapshot>("/api/config/apply");
      commit();
      onSaved(applied);
      if (applied.applyErrors.length) {
        toast.error("已保存，部分设置未能应用", {
          description: applied.applyErrors.map((x) => `${x.key ? `${x.key}：` : ""}${x.wording}`).join("；"),
        });
      } else {
        toast.success(applied.restartRequired.length || saved.restartRequired.length ? "已保存，部分设置重启后生效" : "已保存并应用");
      }
    } catch (e) {
      toast.error(e instanceof ApiError && e.status === 409 ? "配置已被修改，请刷新后再保存" : "保存失败", { description: errorText(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold">{c.label}</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{c.description}</p>
      </div>
      {snap.applyErrors.length > 0 && (
        <p className="rounded-md bg-error/8 px-3 py-2 text-xs text-error">
          {snap.applyErrors.map((x) => `${x.key ? `${x.key}：` : ""}${x.wording}`).join("；")}
        </p>
      )}
      {c.sections.map((s) => (
        <SectionCard
          key={s.id}
          catId={c.id}
          s={s}
          mode={mode}
          values={values}
          set={onSet}
          dirty={dirty}
          configured={configured}
          onOpenPasswordDialog={() => setPwdOpen(true)}
        />
      ))}
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card/95 px-4 py-3 shadow-sm backdrop-blur">
        <span className="text-xs text-muted-foreground">
          {dirty.size
            ? `${dirty.size} 项未保存${restart ? "，其中有需要重启才生效的项" : ""}`
            : snap.restartRequired.length
              ? `${snap.restartRequired.length} 项已保存，重启后生效`
              : "没有未保存的修改"}
        </span>
        <div className="flex gap-2">
          <Button variant="outline" disabled={!dirty.size || saving} onClick={onReset}>
            放弃修改
          </Button>
          <Button disabled={!dirty.size || saving} onClick={() => void save()}>
            {saving && <Loader2 className="animate-spin" />}
            保存并应用
          </Button>
        </div>
      </div>
      <ChangePasswordDialog open={pwdOpen} onOpenChange={setPwdOpen} />
    </div>
  );
}

function About() {
  const about = useQuery(() => api.get<{ version: string; node: string; uptimeSeconds: number; platform: string }>("/api/about"), []);
  const uptimeText = about.data
    ? `${Math.floor(about.data.uptimeSeconds / 3600)} 小时 ${Math.floor((about.data.uptimeSeconds % 3600) / 60)} 分`
    : "—";
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold">关于</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">版本与当前运行环境信息。</p>
      </div>
      <div className="rounded-lg border bg-card p-4 text-sm">
        {about.error && !about.data ? (
          <LoadError error={about.error} onRetry={about.reload} />
        ) : (
          <>
            <div className="font-semibold">SolWind {about.data?.version ?? "—"}</div>
            <p className="mt-1 text-muted-foreground">将微信消息桥接为 OneBot v11 协议的网关，供 Hermes、MaiBot、AstrBot 等机器人后端使用。</p>
          </>
        )}
      </div>
      <div className="rounded-lg border bg-card px-4 py-2">
        <KV
          items={[
            ["版本号", <Mono>{about.data?.version ?? "—"}</Mono>],
            ["已运行时间", <span className="tabular">{uptimeText}</span>],
            ["Node.js", <Mono>{about.data?.node ?? "—"}</Mono>],
            ["运行平台", <Mono>{about.data?.platform ?? "—"}</Mono>],
          ]}
        />
      </div>
    </div>
  );
}

export function SystemPage() {
  const [loc, setLoc] = React.useState(readLoc);
  const auth = useAuth();
  React.useEffect(() => {
    const on = () => setLoc(readLoc());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const c = CATS.find((x) => x.id === loc.cat) ?? CATS[0];
  const config = useQuery(async () => {
    const snap = await api.get<ConfigSnapshot>("/api/config");
    setAutoValues(Object.fromEntries(Object.entries(snap.automatic).flatMap(([k, a]) => (a ? [[k, a.value]] : []))));
    return snap;
  }, []);
  const mode: RunMode =
    config.data?.values["upstream.mode"] === "headless"
      ? "headless"
      : config.data?.values["upstream.mode"] === "managed"
        ? "managed"
        : auth.state === "ready" && !auth.session.managed
          ? "headless"
          : "managed";
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="设置" description="常用设置默认展开，低频参数收在各组“高级设置”中。每个机器人端点自己的设置在“OneBot 端点”里。" />
      <div className="grid gap-5 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <aside className="hidden lg:block">
          <div className="sticky top-16 rounded-lg border bg-card p-2">
            <Tree cat={c.id} sec={loc.sec} mode={mode} />
          </div>
        </aside>
        <MobileTree cat={c.id} sec={loc.sec} />
        {c.id === "about" ? (
          <About />
        ) : config.data ? (
          <CategoryPanel key={`${c.id}-${config.data.revision}`} c={c} sec={loc.sec} mode={mode} snap={config.data} onSaved={config.setData} />
        ) : (
          <div className="rounded-lg border bg-card">{config.error ? <LoadError error={config.error} onRetry={config.reload} /> : <Loading />}</div>
        )}
      </div>
    </div>
  );
}
