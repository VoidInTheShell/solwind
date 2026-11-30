import * as React from "react";
import { Building2, Crown, Newspaper, Settings, Shield, User, Users } from "lucide-react";
import { ROLE_LABEL, peerKind, threadKind } from "@/lib/catalog";
import { cn } from "@/lib/utils";

/** 会话类型用分类色（与状态语义色分开，不表达好坏）。 */
const THREAD_STYLE: Record<string, { icon: React.ComponentType<{ className?: string }>; cls: string }> = {
  T01: { icon: User, cls: "bg-sky-500/10 text-sky-700 ring-sky-500/20 dark:text-sky-300" },
  T02: { icon: Users, cls: "bg-teal-500/10 text-teal-700 ring-teal-500/20 dark:text-teal-300" },
  T03: { icon: Building2, cls: "bg-amber-500/12 text-amber-700 ring-amber-500/25 dark:text-amber-300" },
  T04: { icon: Newspaper, cls: "bg-violet-500/10 text-violet-700 ring-violet-500/20 dark:text-violet-300" },
  T05: { icon: Settings, cls: "bg-zinc-500/10 text-zinc-600 ring-zinc-500/20 dark:text-zinc-300" },
};

export function ThreadBadge({ kind, className }: { kind: string; className?: string }) {
  const s = THREAD_STYLE[kind] ?? THREAD_STYLE.T05;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset", s.cls, className)}>
      <s.icon className="size-3.5" />
      {threadKind(kind).short}
    </span>
  );
}

/** Shown next to a ThreadBadge only when it adds information (e.g. 好友/陌生人 for a private chat). */
export function PeerBadge({ peer, thread }: { peer: string; thread?: string }) {
  const badge = peerKind(peer).badge;
  if (thread && (peer === "P04" || badge === threadKind(thread).short)) return null;
  return <span className="inline-flex rounded-md bg-muted px-2 py-0.5 text-xs whitespace-nowrap text-muted-foreground">{badge}</span>;
}

export function RoleBadge({ role }: { role?: string }) {
  if (!role) return null;
  if (role === "owner")
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/12 px-2 py-0.5 text-xs font-medium text-amber-700 ring-1 ring-amber-500/25 ring-inset dark:text-amber-300">
        <Crown className="size-3.5" />
        {ROLE_LABEL.owner}
      </span>
    );
  if (role === "admin")
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary ring-1 ring-primary/20 ring-inset">
        <Shield className="size-3.5" />
        {ROLE_LABEL.admin}
      </span>
    );
  return <span className="text-sm text-muted-foreground">{ROLE_LABEL[role] ?? role}</span>;
}

function hue(s: string) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

/**
 * 本页面生命周期内已经显示过的头像地址。再次挂载（切换会话、列表重排）时直接显示图片，
 * 不先显示首字再换图——浏览器缓存里已有这张图，首字那一帧就是“闪”。
 */
const avatarLoaded = new Set<string>();
/** 头像取不到的地址记一分钟（服务端同样记一分钟后再向上游取），期间直接显示首字。 */
const avatarMiss = new Map<string, number>();
const AVATAR_RETRY_MS = 60_000;
/** 上游正在拉取（群成员头像）时服务端答 avatar_refreshing：隔一会儿再取，有上限。 */
const REFRESH_RETRY_MS = [2000, 3000, 5000, 8000, 13000];

/** img 的 onError 看不到状态码：再取一次，区分“正在刷新”和“确实没有”。 */
async function refreshing(src: string) {
  try {
    const r = await fetch(src, { credentials: "same-origin" });
    if (r.ok) return false;
    const body = (await r.json().catch(() => null)) as { error?: { code?: string } } | null;
    return body?.error?.code === "avatar_refreshing";
  } catch {
    return false;
  }
}

/**
 * 头像：有原生 id 时显示真实头像（GET /api/avatars/:native，群成员带 room），
 * 图片到达前和取不到时显示首字。尺寸和形状不变。
 */
export function Avatar({ name, native, room, size = "md", self, className }: { name: string; native?: string; room?: string; size?: "sm" | "md" | "lg"; self?: boolean; className?: string }) {
  const h = hue(name);
  const src = native ? `/api/avatars/${encodeURIComponent(native)}${room ? `?room=${encodeURIComponent(room)}` : ""}` : undefined;
  const known = src !== undefined && avatarLoaded.has(src);
  const missed = src !== undefined && !known && Date.now() - (avatarMiss.get(src) ?? -Infinity) < AVATAR_RETRY_MS;
  const [state, setState] = React.useState<{ src?: string; status: "loading" | "ok" | "failed"; attempt: number }>({ src, status: known ? "ok" : "loading", attempt: 0 });
  // 地址变了：在渲染中重置（不经过 effect，就没有一帧用旧状态画新头像）
  if (state.src !== src) setState({ src, status: src !== undefined && avatarLoaded.has(src) ? "ok" : "loading", attempt: 0 });
  const status = state.src === src ? state.status : known ? "ok" : "loading";
  const attempt = state.src === src ? state.attempt : 0;
  React.useEffect(() => {
    if (status !== "failed" || src === undefined || attempt >= REFRESH_RETRY_MS.length) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void refreshing(src).then((again) => {
      if (!alive) return;
      if (!again) return void avatarMiss.set(src, Date.now());
      timer = setTimeout(() => setState((s) => (s.src === src ? { src, status: "loading", attempt: s.attempt + 1 } : s)), REFRESH_RETRY_MS[attempt]);
    });
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [status, src, attempt]);
  const showImg = src !== undefined && (known || (!missed && status !== "failed"));
  const ok = showImg && status === "ok";
  // 重试换一个查询参数，避开浏览器对失败请求的复用；服务端忽略它
  const imgSrc = src && attempt > 0 ? `${src}${src.includes("?") ? "&" : "?"}retry=${attempt}` : src;
  return (
    <span
      aria-hidden
      className={cn(
        "relative grid shrink-0 place-items-center overflow-hidden rounded-lg font-semibold",
        { sm: "size-9 text-sm", md: "size-10 text-sm", lg: "size-14 text-xl rounded-xl" }[size],
        self && "bg-primary text-primary-foreground",
        className,
      )}
      style={self ? undefined : { background: `oklch(0.92 0.05 ${h})`, color: `oklch(0.42 0.11 ${h})` }}
    >
      {ok ? null : [...name][0]}
      {showImg && (
        <img
          key={attempt}
          src={imgSrc}
          alt=""
          loading={known ? "eager" : "lazy"}
          decoding={known ? "sync" : "async"}
          draggable={false}
          className={cn("absolute inset-0 size-full object-cover", !ok && "invisible")}
          onLoad={() => {
            avatarLoaded.add(src);
            avatarMiss.delete(src);
            setState((s) => (s.src === src ? { ...s, status: "ok" } : s));
          }}
          onError={() => {
            avatarLoaded.delete(src);
            setState((s) => (s.src === src ? { ...s, status: "failed" } : s));
          }}
        />
      )}
    </span>
  );
}

/** 迷你横条：相对最大值的比例 */
export function MiniBar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.max(value > 0 ? 4 : 0, Math.round((value / max) * 100)) : 0;
  return (
    <span className="inline-flex w-full max-w-24 items-center">
      <span className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <span className="block h-full rounded-full bg-primary/60" style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}
