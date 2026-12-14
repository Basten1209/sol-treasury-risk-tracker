import type { ReactNode } from "react";
import { riskLevel } from "@/lib/format";

// A report section has a heading and a rule. All plots align to the page grid.
export function Card({
  title,
  subtitle,
  action,
  children,
  className = "",
  id,
  eyebrow,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
  /** a short label above the title, such as the question the card answers */
  eyebrow?: ReactNode;
}) {
  return (
    <section id={id} className={`flex min-w-0 flex-col gap-4 border-t pt-5 text-sm ${className}`}>
      {(title || action || subtitle) && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-80 space-y-1">
            {eyebrow && <div className="annotation">{eyebrow}</div>}
            {title && <h2 className="section-heading">{title}</h2>}
            {subtitle && <div className="max-w-4xl leading-relaxed text-muted-foreground">{subtitle}</div>}
          </div>
          {action && <div className="annotation max-w-44 break-words max-sm:max-w-full">{action}</div>}
        </div>
      )}
      <div className="min-w-0">{children}</div>
    </section>
  );
}

export type Tone = "critical" | "warning" | "good" | "accent" | "neutral";

const TONE: Record<Tone, string> = {
  critical: "text-high",
  warning: "text-medium",
  good: "text-low",
  accent: "text-sol",
  neutral: "text-foreground",
};

/** Display the status as text so it stays readable without color. */
export function Status({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`font-sans font-medium ${TONE[tone]}`}>
      {children}
    </span>
  );
}

export function Stat({
  label,
  value,
  hint,
  tone = "neutral",
  chip,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: Tone;
  chip?: ReactNode;
}) {
  return (
    <div className="space-y-1 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm text-muted-foreground">
        <span>{label}</span>
        {chip}
      </div>
      <div className={`figure ${TONE[tone]}`}>{value}</div>
      {hint && <div className="annotation">{hint}</div>}
    </div>
  );
}

const LEVEL_CLASS = {
  low: "text-low",
  medium: "text-medium",
  high: "text-high",
  none: "text-muted-foreground",
} as const;

export function RiskBadge({ score }: { score: number | null | undefined }) {
  return <span className={`font-mono text-sm ${LEVEL_CLASS[riskLevel(score)]}`}>{score == null ? "–" : Math.round(score)}</span>;
}

export function CohortTag({ cohort }: { cohort: string }) {
  const label = { core: "Core", case: "Case study", display: "Small", optional: "CAD filer" }[cohort] ?? cohort;
  return <span className="text-foreground">{label}</span>;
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
  if (vals.length < 2) return <span className="text-xs text-muted-foreground">–</span>;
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
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="min-w-0 shrink"
      role="img"
      aria-label={`${label}: from ${vals[0].toFixed(2)} to ${vals[vals.length - 1].toFixed(2)}`}
    >
      {reference != null && <line x1={0} x2={w} y1={y(reference)} y2={y(reference)} stroke="var(--axis)" strokeDasharray="2 3" strokeWidth={1} />}
      <path d={d} fill="none" stroke="var(--sol)" strokeWidth={1.5} strokeLinejoin="round" />
      {last && <circle cx={last[0]} cy={last[1]} r={2.5} fill="var(--sol)" />}
    </svg>
  );
}
