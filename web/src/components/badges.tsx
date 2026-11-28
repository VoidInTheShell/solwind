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

export function PeerBadge({ peer }: { peer: string }) {
  return <span className="inline-flex rounded-md bg-muted px-2 py-0.5 text-xs whitespace-nowrap text-muted-foreground">{peerKind(peer).badge}</span>;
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

export function Avatar({ name, size = "md", self, className }: { name: string; size?: "sm" | "md" | "lg"; self?: boolean; className?: string }) {
  const h = hue(name);
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-lg font-semibold",
        { sm: "size-9 text-sm", md: "size-10 text-sm", lg: "size-14 text-xl rounded-xl" }[size],
        self && "bg-primary text-primary-foreground",
        className,
      )}
      style={self ? undefined : { background: `oklch(0.92 0.05 ${h})`, color: `oklch(0.42 0.11 ${h})` }}
    >
      {[...name][0]}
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
