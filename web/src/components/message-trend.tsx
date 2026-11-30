// 总览“微信账号”卡里的消息趋势：近 24 小时每小时收到 / 发出的消息数，堆叠柱。
// 内联 SVG，只用颜色令牌（收到 = primary，发出 = muted-foreground），浅色 / 深色自动跟随。
import * as React from "react";
import { fmtNum } from "@/components/common";
import type { MessageBucket } from "@/lib/types";
import { cn } from "@/lib/utils";

const W = 240;
const H = 72;
const GAP = 2; // 柱间、堆叠段之间的表面色间隙
const hour = (iso: string) => `${String(new Date(iso).getHours()).padStart(2, "0")}:00`;

function Swatch({ className }: { className: string }) {
  return <span className={cn("inline-block size-2 rounded-[2px]", className)} />;
}

export function MessageTrend({ buckets, className }: { buckets: MessageBucket[] | undefined; className?: string }) {
  const [active, setActive] = React.useState<number | null>(null);
  const rows = buckets ?? [];
  const totalIn = rows.reduce((n, b) => n + b.inbound, 0);
  const totalOut = rows.reduce((n, b) => n + b.outbound, 0);
  const head = (
    <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">消息趋势</span>
      <span className="tabular" aria-live="polite">
        {active !== null && rows[active]
          ? `${hour(rows[active].at)} · 收 ${fmtNum(rows[active].inbound)} · 发 ${fmtNum(rows[active].outbound)}`
          : "近 24 小时 · 每小时"}
      </span>
    </div>
  );
  if (rows.length === 0 || totalIn + totalOut === 0)
    return (
      <div className={cn("flex min-w-0 flex-col gap-2", className)}>
        {head}
        <p className="grid min-h-[96px] place-items-center rounded-md bg-muted/40 text-center text-xs text-muted-foreground">近 24 小时没有消息。</p>
      </div>
    );

  const max = Math.max(1, ...rows.map((b) => b.inbound + b.outbound));
  const slot = W / rows.length;
  const bar = Math.max(2, slot - GAP);
  const y = (v: number) => (v / max) * (H - 2);
  // 顶端圆角 2px（数据端），底边平直（贴基线或贴下一段）
  const top = (x: number, yTop: number, h: number) => {
    const r = Math.min(2, h / 2, bar / 2);
    const bottom = yTop + h;
    return `M${x},${bottom} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + bar - r} Q${x + bar},${yTop} ${x + bar},${yTop + r} V${bottom} Z`;
  };
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {head}
      <svg viewBox={`0 -6 ${W} ${H + 18}`} className="w-full overflow-visible" role="img" aria-label={`近 24 小时收到 ${totalIn} 条、发出 ${totalOut} 条消息`} onMouseLeave={() => setActive(null)}>
        <line x1={0} x2={W} y1={0} y2={0} className="stroke-border" strokeDasharray="2 3" strokeWidth={1} />
        <text x={0} y={-1.5} className="fill-muted-foreground text-[8px] tabular">
          {fmtNum(max)}
        </text>
        {rows.map((b, i) => {
          const x = i * slot + GAP / 2;
          const hIn = y(b.inbound), hOut = y(b.outbound);
          const dim = active !== null && active !== i;
          return (
            <g key={b.at} className={cn("transition-opacity", dim && "opacity-40")} onMouseEnter={() => setActive(i)}>
              <title>{`${hour(b.at)}–${hour(new Date(Date.parse(b.at) + 3600000).toISOString())} · 收到 ${b.inbound} · 发出 ${b.outbound}`}</title>
              {/* 命中区比柱子大：整列高度 */}
              <rect x={i * slot} y={-6} width={slot} height={H + 6} className="fill-transparent" />
              {b.inbound > 0 && <path d={b.outbound > 0 ? `M${x},${H} V${H - hIn} H${x + bar} V${H} Z` : top(x, H - hIn, hIn)} className="fill-primary" />}
              {b.outbound > 0 && <path d={top(x, H - hIn - hOut - (b.inbound > 0 ? GAP : 0), hOut)} className="fill-muted-foreground/55" />}
            </g>
          );
        })}
        <line x1={0} x2={W} y1={H + 0.5} y2={H + 0.5} className="stroke-border" strokeWidth={1} />
        <text x={0} y={H + 11} className="fill-muted-foreground text-[8px] tabular">
          {hour(rows[0].at)}
        </text>
        <text x={W / 2} y={H + 11} textAnchor="middle" className="fill-muted-foreground text-[8px] tabular">
          {hour(rows[Math.floor(rows.length / 2)].at)}
        </text>
        <text x={W} y={H + 11} textAnchor="end" className="fill-muted-foreground text-[8px]">
          现在
        </text>
      </svg>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Swatch className="bg-primary" />
          收到 <span className="tabular text-foreground">{fmtNum(totalIn)}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Swatch className="bg-muted-foreground/55" />
          发出 <span className="tabular text-foreground">{fmtNum(totalOut)}</span>
        </span>
      </div>
      <table className="sr-only">
        <caption>近 24 小时每小时消息数</caption>
        <thead>
          <tr>
            <th>时段</th>
            <th>收到</th>
            <th>发出</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => (
            <tr key={b.at}>
              <td>{hour(b.at)}</td>
              <td>{b.inbound}</td>
              <td>{b.outbound}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
