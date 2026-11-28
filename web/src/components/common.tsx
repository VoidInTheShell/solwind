import * as React from "react";
import { Copy, Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { LEVEL_LABEL, STATE_LEVEL, stateLabel, type Level } from "@/lib/catalog";
import { Label } from "@/components/ui/label";

const LEVEL_CLASS: Record<Level, string> = {
  ok: "text-ok bg-ok/10 border-ok/25",
  progress: "text-progress bg-progress/10 border-progress/25",
  waiting: "text-waiting bg-waiting/10 border-waiting/25",
  warn: "text-warn bg-warn/12 border-warn/30",
  error: "text-error bg-error/10 border-error/25",
  review: "text-review bg-review/10 border-review/25",
  neutral: "text-muted-foreground bg-muted border-border",
};
const DOT_CLASS: Record<Level, string> = {
  ok: "bg-ok",
  progress: "bg-progress",
  waiting: "bg-waiting",
  warn: "bg-warn",
  error: "bg-error",
  review: "bg-review",
  neutral: "bg-neutral",
};

export function Dot({ level, pulse }: { level: Level; pulse?: boolean }) {
  return (
    <span className="relative inline-flex size-2 shrink-0">
      {pulse && <span className={cn("absolute inline-flex size-full animate-ping rounded-full opacity-60", DOT_CLASS[level])} />}
      <span className={cn("relative inline-flex size-2 rounded-full", DOT_CLASS[level])} />
    </span>
  );
}

/** 状态徽标：domain 取 catalog.STATE_LEVEL 的键（media/send/operation/pipeline/endpoint/delivery）。 */
export function StateBadge({ domain, state, className, prefix }: { domain: string; state: string; className?: string; prefix?: string }) {
  const level = STATE_LEVEL[domain]?.[state] ?? "neutral";
  const label = stateLabel(domain, state);
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap", LEVEL_CLASS[level], className)}
      title={prefix ? `${prefix}：${label}` : LEVEL_LABEL[level]}
    >
      <Dot level={level} pulse={level === "progress"} />
      {prefix ?? label}
    </span>
  );
}

export function LevelBadge({ level, children }: { level: Level; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap", LEVEL_CLASS[level])}>
      <Dot level={level} />
      {children}
    </span>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 pb-4">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold tracking-tight text-balance">{title}</h1>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Mono({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn("font-mono text-[13.5px] tabular", className)}>{children}</span>;
}

export function CopyText({ value, display }: { value: string; display?: React.ReactNode }) {
  return (
    <button
      type="button"
      className="group inline-flex max-w-full items-center gap-1 rounded px-0.5 text-left hover:bg-accent"
      onClick={() => {
        navigator.clipboard?.writeText(value).then(
          () => toast.success("已复制", { description: value }),
          () => toast.error("复制失败，请手动选择文本"),
        );
      }}
    >
      <Mono className="truncate">{display ?? value}</Mono>
      <Copy className="size-3 shrink-0 opacity-0 group-hover:opacity-60" />
    </button>
  );
}

export function KV({ items, className }: { items: [React.ReactNode, React.ReactNode][]; className?: string }) {
  return (
    <dl className={cn("grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-2 text-sm", className)}>
      {items.map(([k, v], i) => (
        <React.Fragment key={i}>
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/** 设置项行：左侧说明，右侧控件；hint 只写影响输入正确性的信息。 */
export function Field({
  id,
  label,
  hint,
  children,
  badge,
}: {
  id?: string;
  label: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
  badge?: React.ReactNode;
}) {
  return (
    <div className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] sm:items-start sm:gap-6">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor={id}>{label}</Label>
          {badge}
        </div>
        {hint && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{hint}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Section({ title, description, children, className }: { title: string; description?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border bg-card", className)}>
      <div className="border-b px-4 py-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      <div className="divide-y px-4">{children}</div>
    </section>
  );
}

export function ApplyBadge({ apply }: { apply: "hot" | "restart" | "readonly" }) {
  if (apply === "hot") return null;
  return (
    <span className="rounded border px-1 text-[10.5px] text-muted-foreground">{apply === "restart" ? "重启后生效" : "只读"}</span>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
export function fmtTime(iso: string | null | undefined, withDate = false) {
  if (!iso) return "—";
  const d = new Date(iso);
  const t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return withDate ? `${d.getMonth() + 1}-${pad(d.getDate())} ${t}` : t;
}
export function fmtNum(n: number) {
  return n.toLocaleString("zh-CN");
}

export function ExampleNote() {
  return (
    <span className="rounded border border-dashed px-1.5 py-px text-[11px] text-muted-foreground" title="MVP 阶段的数据均为合成示例">
      示例数据
    </span>
  );
}

/**
 * 实时流的暂停/继续（运行日志、实时活动共用）。数据流一直在收，只更新列表区域，不刷新整页；
 * 暂停只冻结显示，期间的新记录进缓冲并显示条数，继续时一次追加。
 */
export function LiveToggle({ paused, pending, onChange }: { paused: boolean; pending: number; onChange: (paused: boolean) => void }) {
  return (
    <Button variant={paused ? "default" : "outline"} size="sm" onClick={() => onChange(!paused)} aria-pressed={paused} className="min-w-24">
      {paused ? <Play /> : <Pause />}
      {paused ? "继续" : "暂停"}
      {paused && pending > 0 && <span className="rounded bg-primary-foreground/20 px-1.5 text-[11px] tabular">+{pending}</span>}
    </Button>
  );
}

/** 实时状态：实时 / 已暂停。 */
export function LiveStatus({ paused }: { paused: boolean }) {
  return (
    <span className="inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium whitespace-nowrap">
      <Dot level={paused ? "neutral" : "ok"} pulse={!paused} />
      {paused ? "已暂停" : "实时"}
    </span>
  );
}
