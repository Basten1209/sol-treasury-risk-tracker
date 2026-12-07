import type { ReactNode } from "react";
import { riskLevel } from "@/lib/format";

export function Card({ title, subtitle, children, className = "" }: { title?: string; subtitle?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-xl border border-border bg-surface p-4 sm:p-5 ${className}`}>
      {title && <h2 className="text-sm font-semibold">{title}</h2>}
      {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
      <div className={title ? "mt-3" : ""}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-surface px-4 py-3">
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}

const LEVEL_CLASS = {
  low: "bg-low-bg text-low",
  medium: "bg-medium-bg text-medium",
  high: "bg-high-bg text-high",
  none: "bg-border/40 text-muted",
} as const;

export function RiskBadge({ score }: { score: number | null | undefined }) {
  const level = riskLevel(score);
  return (
    <span className={`inline-flex min-w-11 justify-center rounded-md px-2 py-0.5 text-sm font-semibold ${LEVEL_CLASS[level]}`}>
      {score == null ? "–" : Math.round(score)}
    </span>
  );
}

export function CohortTag({ cohort }: { cohort: string }) {
  const label = { core: "core", case: "case study", display: "small", optional: "CAD filer" }[cohort] ?? cohort;
  return <span className="rounded border border-border px-1.5 py-px text-[10px] uppercase tracking-wide text-muted">{label}</span>;
}

/** Inline SVG line with a dotted reference at 1.0 (mNAV parity). */
export function Sparkline({ points, width = 120, height = 32 }: { points: [string, number | null][]; width?: number; height?: number }) {
  const vals = points.map((p) => p[1]).filter((v): v is number => v != null && Number.isFinite(v));
  if (vals.length < 2) return <span className="text-xs text-muted">–</span>;
  const lo = Math.min(...vals, 1);
  const hi = Math.max(...vals, 1);
  const y = (v: number) => height - 2 - ((v - lo) / (hi - lo || 1)) * (height - 4);
  const step = width / (points.length - 1);
  let d = "";
  points.forEach(([, v], i) => {
    if (v == null || !Number.isFinite(v)) return;
    d += `${d ? "L" : "M"}${(i * step).toFixed(1)},${y(v).toFixed(1)}`;
  });
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <line x1={0} x2={width} y1={y(1)} y2={y(1)} stroke="var(--muted)" strokeDasharray="2 3" strokeWidth={1} opacity={0.6} />
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
    </svg>
  );
}

export function ComponentBars({
  parts,
}: {
  parts: { label: string; score: number | null | undefined; weight?: number; note?: ReactNode }[];
}) {
  const withNotes = parts.some((p) => p.note != null);
  return (
    <div className="space-y-1.5">
      {parts.map((p) => (
        <div
          key={p.label}
          className={`grid items-center gap-2 text-xs ${withNotes ? "grid-cols-[9rem_1fr_2.5rem_8.5rem]" : "grid-cols-[9rem_1fr_2.5rem]"}`}
        >
          <span className="text-muted">
            {p.label} {p.weight != null && <span className="opacity-70">({p.weight}%)</span>}
          </span>
          <span className="h-1.5 rounded bg-border">
            {p.score != null && (
              <span
                className="block h-1.5 rounded"
                style={{ width: `${Math.max(2, p.score)}%`, background: `var(--${riskLevel(p.score)})` }}
              />
            )}
          </span>
          <span className="text-right font-medium">{p.score == null ? "–" : Math.round(p.score)}</span>
          {withNotes && <span className="text-muted">{p.note}</span>}
        </div>
      ))}
    </div>
  );
}
