import * as React from "react";
import { toast } from "sonner";
import { ArrowRight, Cable, Database, Image, Info, LifeBuoy, Loader2, Network, Palette, ShieldCheck, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LoadError, Loading, PageHeader } from "@/components/common";
import { ConfigGroup, setAutoValues, useConfigValues, type Values } from "@/components/config-form";
import { ApiError, api, errorText, loadSession, useQuery } from "@/lib/api";
import { useLeaveGuard, routeOf } from "@/lib/leave";
import type { ConfigSnapshot } from "@/lib/types";
import { CONFIG, OBSERVABILITY } from "@/lib/config-schema";
import { SETTINGS_TREE, itemsOf, uncoveredKeys, type SettingsCategory, type SettingsSection } from "@/lib/settings-tree";
import { cn } from "@/lib/utils";

const ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  smartphone: Smartphone,
  network: Network,
  cable: Cable,
  shield: ShieldCheck,
  image: Image,
  lifebuoy: LifeBuoy,
  database: Database,
  palette: Palette,
  info: Info,
};

const ABOUT: SettingsCategory = { id: "about", label: "关于与指标", icon: "info", description: "版本信息和计划中的可观测指标。", sections: [] };
const CATS = [...SETTINGS_TREE, ABOUT];

if (import.meta.env.DEV) {
  const missing = uncoveredKeys();
  if (missing.length) console.warn("[settings] 未归类的配置项：", missing);
}

function readLoc() {
  const p = new URLSearchParams(location.hash.split("?")[1] ?? "");
  return { cat: p.get("cat") ?? "wechat", sec: p.get("sec") };
}
const go = (cat: string, sec?: string) => (location.hash = `/system?cat=${cat}${sec ? `&sec=${sec}` : ""}`);

/** 左侧两级菜单 */
function Tree({ cat, sec }: { cat: string; sec: string | null }) {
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
                {c.sections.map((s) => (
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
                      {s.keys.length > 0 && <span className="ml-1 text-[11px] opacity-60 tabular">{s.keys.length}</span>}
                    </button>
                  </li>
                ))}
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
    <Select value={value} onValueChange={(v) => { const [c, s] = v.split("/"); go(c, s); }}>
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
                {"　"}{s.label}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

function EndpointLink({ s }: { s: SettingsSection }) {
  return (
    <a href="#/endpoints" className="flex items-center justify-between gap-3 px-4 py-4 text-sm hover:bg-accent/40">
      <span className="text-muted-foreground">在“OneBot 端点”中按端点设置：连接、鉴权、心跳与重连、协议兼容、投递队列、入站过滤、出站权限、限速。</span>
      <span className="inline-flex shrink-0 items-center gap-1 font-medium text-primary">
        前往端点 <ArrowRight className="size-4" />
      </span>
      <span className="sr-only">{s.label}</span>
    </a>
  );
}

function SectionCard({ s, values, set, dirty }: { s: SettingsSection; values: Record<string, unknown>; set: (k: string, v: unknown) => void; dirty: Set<string> }) {
  return (
    <section id={`sec-${s.id}`} className="scroll-mt-16 rounded-lg border bg-card">
      <header className="flex items-baseline gap-2 border-b bg-muted/30 px-4 py-2.5">
        <h3 className="text-sm font-semibold">{s.label}</h3>
        {s.description && <p className="min-w-0 text-xs text-muted-foreground">{s.description}</p>}
      </header>
      {s.kind === "endpoint-link" ? (
        <EndpointLink s={s} />
      ) : (
        <div className="px-4">
          <ConfigGroup items={itemsOf(s.keys)} values={values} set={set} dirty={dirty} />
        </div>
      )}
    </section>
  );
}

// 界面偏好只存在当前浏览器（不经后端）
const PREFS_KEY = "solwind.preferences";
const loadPrefs = (): Values => {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Values;
  } catch {
    return {};
  }
};
const savePrefs = (v: Values) => {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...v }));
  } catch {
    /* 存储不可用时只在本次会话生效 */
  }
};
const isPref = (k: string) => k.startsWith("preferences.");

/** 后端读回的值 → 表单值：密钥只回 {configured}，表单留空（留空保存即保留现值）；自动值显示推算结果。 */
function seedOf(snap: ConfigSnapshot): Values {
  const out: Values = { ...loadPrefs() };
  for (const [k, v] of Object.entries(snap.values)) out[k] = v !== null && typeof v === "object" && !Array.isArray(v) && "configured" in v ? "" : v;
  for (const [k, a] of Object.entries(snap.automatic)) if (a && (out[k] === "" || out[k] === undefined)) out[k] = a.value;
  return out;
}

function CategoryPanel({ c, sec, snap, onSaved }: { c: SettingsCategory; sec: string | null; snap: ConfigSnapshot; onSaved: (s: ConfigSnapshot) => void }) {
  const items = itemsOf(c.sections.flatMap((s) => s.keys));
  const { values, set, dirty, reset, commit } = useConfigValues(items, seedOf(snap));
  const [saving, setSaving] = React.useState(false);
  const restart = [...dirty].some((k) => CONFIG.find((i) => i.key === k)?.apply === "restart");
  // 离开本页或切到别的分类会丢失改动
  useLeaveGuard(dirty.size > 0, (next, prev) => routeOf(next) !== routeOf(prev) || new URLSearchParams(next.hash.split("?")[1] ?? "").get("cat") !== new URLSearchParams(prev.hash.split("?")[1] ?? "").get("cat"));
  React.useEffect(() => {
    if (sec) document.getElementById(`sec-${sec}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    else window.scrollTo({ top: 0 });
  }, [sec, c.id]);
  const onSet = (k: string, v: unknown) => {
    set(k, v);
    if (k === "preferences.appearance.mode") {
      const dark = v === "dark" || (v === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
      document.documentElement.classList.toggle("dark", dark);
    }
  };
  const save = async () => {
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
      if ("manager.password" in patch) {
        // 修改管理密码会吊销全部会话，需要用新密码重新登录
        commit();
        toast.success("管理密码已修改，请用新密码重新登录");
        void loadSession();
        return;
      }
      const applied = await api.post<ConfigSnapshot>("/api/config/apply");
      commit();
      onSaved(applied);
      if (applied.applyErrors.length) toast.error("已保存，部分设置未能应用", { description: applied.applyErrors.map((x) => `${x.key ? `${x.key}：` : ""}${x.wording}`).join("；") });
      else toast.success(applied.restartRequired.length || saved.restartRequired.length ? "已保存，部分设置重启后生效" : "已保存并应用");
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
        <p className="rounded-md bg-error/8 px-3 py-2 text-xs text-error">{snap.applyErrors.map((x) => `${x.key ? `${x.key}：` : ""}${x.wording}`).join("；")}</p>
      )}
      {c.sections.map((s) => (
        <SectionCard key={s.id} s={s} values={values} set={onSet} dirty={dirty} />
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
          <Button variant="outline" disabled={!dirty.size || saving} onClick={reset}>
            放弃修改
          </Button>
          <Button disabled={!dirty.size || saving} onClick={() => void save()}>
            {saving && <Loader2 className="animate-spin" />}
            保存并应用
          </Button>
        </div>
      </div>
    </div>
  );
}

function About() {
  const about = useQuery(() => api.get<{ version: string; node: string; uptimeSeconds: number; platform: string }>("/api/about"), []);
  const groups = Object.entries(
    OBSERVABILITY.reduce<Record<string, typeof OBSERVABILITY>>((acc, o) => {
      const k = o.where ?? "其他";
      (acc[k] ??= []).push(o);
      return acc;
    }, {}),
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-lg border bg-card p-4 text-sm">
        {about.error && !about.data ? (
          <LoadError error={about.error} onRetry={about.reload} />
        ) : (
          <>
            <div className="font-semibold">solwind {about.data?.version ?? "—"}</div>
            <p className="mt-1 text-muted-foreground">把 agent-wechat 的微信消息转成 OneBot v11，供 Hermes、MaiBot、AstrBot 等后端使用。</p>
            {about.data && (
              <p className="mt-1 text-xs text-muted-foreground">
                Node {about.data.node} · {about.data.platform} · 已运行 {Math.floor(about.data.uptimeSeconds / 3600)} 小时 {Math.floor((about.data.uptimeSeconds % 3600) / 60)} 分
              </p>
            )}
          </>
        )}
      </div>
      <div className="rounded-lg border bg-card">
        <div className="border-b px-4 py-3">
          <h2 className="text-sm font-semibold">可观测指标清单 · {OBSERVABILITY.length} 项</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">评审用：每个指标计划出现的位置和来源。</p>
        </div>
        <div className="divide-y">
          {groups.map(([where, items]) => (
            <div key={where} className="px-4 py-3">
              <div className="text-xs font-medium text-muted-foreground">{where}</div>
              <ul className="mt-2 grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
                {items.map((o) => (
                  <li key={o.key} className="flex gap-2">
                    <span className="mt-0.5 shrink-0 rounded border px-1 text-[10.5px] text-muted-foreground">{o.kind}</span>
                    <span>
                      {o.label}
                      {o.source && <span className="text-xs text-muted-foreground"> · {o.source}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function SystemPage() {
  const [loc, setLoc] = React.useState(readLoc);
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
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="设置" description="全局设置按领域分类。每个端点自己的设置在“OneBot 端点”里。" />
      <div className="grid gap-5 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <aside className="hidden lg:block">
          <div className="sticky top-16 rounded-lg border bg-card p-2">
            <Tree cat={c.id} sec={loc.sec} />
          </div>
        </aside>
        <MobileTree cat={c.id} sec={loc.sec} />
        {c.id === "about" ? (
          <About />
        ) : config.data ? (
          <CategoryPanel key={`${c.id}-${config.data.revision}`} c={c} sec={loc.sec} snap={config.data} onSaved={config.setData} />
        ) : (
          <div className="rounded-lg border bg-card">{config.error ? <LoadError error={config.error} onRetry={config.reload} /> : <Loading />}</div>
        )}
      </div>
    </div>
  );
}
