import type { ReactNode } from "react";
import { riskLevel } from "@/lib/format";

export function Card({
  title,
  subtitle,
  action,
  children,
  className = "",
  id,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={`min-w-0 scroll-mt-20 rounded-xl border border-border bg-surface p-4 sm:p-5 ${className}`}>
      {(title || action) && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          {title && <h2 className="text-[15px] font-semibold leading-snug">{title}</h2>}
          {action && <div className="text-xs">{action}</div>}
        </div>
      )}
      {subtitle && <p className="mt-1 max-w-4xl text-xs leading-relaxed text-muted">{subtitle}</p>}
      <div className={title ? "mt-4" : ""}>{children}</div>
    </section>
  );
}

export type Tone = "critical" | "warning" | "good" | "accent" | "neutral";

const TONE: Record<Tone, { bar: string; chip: string; mark: string }> = {
  critical: { bar: "bg-high", chip: "bg-high-bg text-high", mark: "▲" },
  warning: { bar: "bg-medium", chip: "bg-medium-bg text-medium", mark: "◆" },
  good: { bar: "bg-low", chip: "bg-low-bg text-low", mark: "●" },
  accent: { bar: "bg-accent", chip: "bg-accent/10 text-accent", mark: "✓" },
  neutral: { bar: "bg-border", chip: "bg-surface-2 text-muted", mark: "" },
};

/** Status label: a shape and a word, never color alone. */
export function Chip({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  const t = TONE[tone];
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-none whitespace-nowrap ${t.chip}`}>
      {t.mark && <span aria-hidden className="text-[8px]">{t.mark}</span>}
      {children}
    </span>
  );
}

/** A headline figure: what it is, the number, and one line that says why it matters. */
export function Stat({ label, value, hint, tone = "neutral", chip }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone; chip?: ReactNode }) {
  return (
    <div className="relative overflow-hidden rounded-xl border border-border bg-surface py-3 pl-5 pr-4">
      <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${TONE[tone].bar}`} />
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium text-muted">{label}</div>
        {chip}
      </div>
      <div className="mt-1 text-2xl font-semibold tracking-tight">{value}</div>
      {hint && <div className="mt-1 text-xs leading-snug text-muted">{hint}</div>}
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

/** Inline SVG line scaled to its own range, with a dot on the latest value and an optional reference level. */
export function Sparkline({
  points,
  width = 112,
  height = 30,
  reference,
  label = "trend",
}: {
  points: [string, number | null][];
  width?: number;
  height?: number;
  reference?: number;
  label?: string;
}) {
  const vals = points.map((p) => p[1]).filter((v): v is number => v != null && Number.isFinite(v));
  if (vals.length < 2) return <span className="text-xs text-muted">–</span>;
  const lo = Math.min(...vals, ...(reference != null ? [reference] : []));
  const hi = Math.max(...vals, ...(reference != null ? [reference] : []));
  const w = width - 5;
  const y = (v: number) => height - 3 - ((v - lo) / (hi - lo || 1)) * (height - 6);
  const step = w / (points.length - 1);
  let d = "";
  let end: [number, number] | null = null;
  points.forEach(([, v], i) => {
    if (v == null || !Number.isFinite(v)) return;
    d += `${d ? "L" : "M"}${(i * step).toFixed(1)},${y(v).toFixed(1)}`;
    end = [i * step, y(v)];
  });
  const last = end as [number, number] | null;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="shrink-0" role="img" aria-label={`${label}: from ${vals[0].toFixed(2)} to ${vals[vals.length - 1].toFixed(2)}`}>
      {reference != null && <line x1={0} x2={w} y1={y(reference)} y2={y(reference)} stroke="var(--axis)" strokeDasharray="2 3" strokeWidth={1} />}
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeLinejoin="round" />
      {last && <circle cx={last[0]} cy={last[1]} r={2.5} fill="var(--accent)" />}
    </svg>
  );
}
