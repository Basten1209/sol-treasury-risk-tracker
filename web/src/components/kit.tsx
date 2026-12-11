import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { CardAction, CardContent, CardDescription, CardHeader, CardTitle, Card as UiCard } from "@/components/ui/card";
import { riskLevel } from "@/lib/format";

// The dashboard's building blocks on shadcn/ui: a titled card, a status badge and a headline
// figure. Pages use these rather than the ui/ primitives so the hierarchy stays the same
// everywhere: a card title says what the figure answers, the description says how to read it.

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
    <UiCard id={id} className={`min-w-0 scroll-mt-20 gap-4 py-5 [--card-spacing:--spacing(5)] ${className}`}>
      {(title || action || subtitle) && (
        <CardHeader>
          {eyebrow && <div className="text-xs font-medium text-muted-foreground">{eyebrow}</div>}
          {title && <CardTitle className="text-base font-semibold tracking-tight">{title}</CardTitle>}
          {subtitle && <CardDescription className="max-w-4xl text-[13px] leading-relaxed">{subtitle}</CardDescription>}
          {action && <CardAction className="text-xs text-muted-foreground">{action}</CardAction>}
        </CardHeader>
      )}
      <CardContent>{children}</CardContent>
    </UiCard>
  );
}

export type Tone = "critical" | "warning" | "good" | "accent" | "neutral";

const TONE: Record<Tone, { bar: string; chip: string; mark: string }> = {
  critical: { bar: "bg-high", chip: "bg-high-bg text-high", mark: "▲" },
  warning: { bar: "bg-medium", chip: "bg-medium-bg text-medium", mark: "◆" },
  good: { bar: "bg-low", chip: "bg-low-bg text-low", mark: "●" },
  accent: { bar: "bg-sol", chip: "bg-sol/10 text-sol", mark: "✓" },
  neutral: { bar: "bg-border", chip: "bg-secondary text-secondary-foreground", mark: "" },
};

/** Status label: a shape and a word, never color alone. */
export function Chip({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  const t = TONE[tone];
  return (
    <Badge title={title} variant="secondary" className={`rounded-md ${t.chip}`}>
      {t.mark && (
        <span aria-hidden className="text-[8px]">
          {t.mark}
        </span>
      )}
      {children}
    </Badge>
  );
}

/** A headline figure: what it is, the number, and one line that says why it matters. */
export function Stat({ label, value, hint, tone = "neutral", chip }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone; chip?: ReactNode }) {
  return (
    <UiCard size="sm" className="relative gap-1 px-4 py-3.5">
      {tone !== "neutral" && <span aria-hidden className={`absolute inset-y-3 left-0 w-0.5 rounded-r ${TONE[tone].bar}`} />}
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium text-muted-foreground">{label}</div>
        {chip}
      </div>
      <div className="text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
      {hint && <div className="text-xs leading-snug text-muted-foreground">{hint}</div>}
    </UiCard>
  );
}

const LEVEL_CLASS = {
  low: "bg-low-bg text-low",
  medium: "bg-medium-bg text-medium",
  high: "bg-high-bg text-high",
  none: "bg-border/40 text-muted-foreground",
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
  return <span className="rounded border border-border px-1.5 py-px text-[10px] uppercase tracking-wide text-muted-foreground">{label}</span>;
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
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="shrink-0" role="img" aria-label={`${label}: from ${vals[0].toFixed(2)} to ${vals[vals.length - 1].toFixed(2)}`}>
      {reference != null && <line x1={0} x2={w} y1={y(reference)} y2={y(reference)} stroke="var(--axis)" strokeDasharray="2 3" strokeWidth={1} />}
      <path d={d} fill="none" stroke="var(--sol)" strokeWidth={1.5} strokeLinejoin="round" />
      {last && <circle cx={last[0]} cy={last[1]} r={2.5} fill="var(--sol)" />}
    </svg>
  );
}
