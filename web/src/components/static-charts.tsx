import type { ReactNode } from "react";

// Server-rendered SVG figures for the methodology page. Each scales with its container through
// its viewBox, takes colors from the page's CSS variables, and carries its numbers as text (or a
// title on the mark), so nothing depends on hover or on color alone.

const f = (n: number) => n.toFixed(1);

function ticksBetween(lo: number, hi: number, count: number): number[] {
  const span = hi - lo || 1;
  const mag = 10 ** Math.floor(Math.log10(span / count));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

// ------------------------------------------------------------------ forest plot

export type ForestRow = {
  label: string;
  /** small text under the label */
  note?: string;
  est: number | null;
  lo?: number | null;
  hi?: number | null;
  /** extra marks on the same axis, e.g. one per company */
  dots?: { label: string; value: number }[];
  /** right-hand text; defaults to the estimate with its interval */
  text?: string;
  tone?: "pass" | "fail" | "neutral";
  strong?: boolean;
};

/** Estimates with intervals on one axis, with a line at zero. The interval's color says whether it excludes zero in the helpful direction. */
export function ForestPlot({
  rows,
  domain,
  format = (v) => v.toFixed(2),
  axisLabel,
  labelWidth = 190,
  textWidth = 150,
  width = 760,
  better = "left",
  rowHeight,
}: {
  rows: ForestRow[];
  domain?: [number, number];
  format?: (v: number) => string;
  axisLabel?: string;
  labelWidth?: number;
  textWidth?: number;
  width?: number;
  better?: "left" | "right";
  rowHeight?: number;
}) {
  const vals = rows.flatMap((r) => [r.est, r.lo, r.hi, ...(r.dots ?? []).map((d) => d.value)]).filter((v): v is number => v != null && Number.isFinite(v));
  const lo = domain?.[0] ?? Math.min(0, ...vals);
  const hi = domain?.[1] ?? Math.max(0, ...vals);
  const pad = (hi - lo) * 0.04;
  const [d0, d1] = domain ?? [lo - pad, hi + pad];
  const rowH = rowHeight ?? (rows.some((r) => r.note) ? 36 : 26);
  const top = 20;
  const plotW = width - labelWidth - textWidth - 16;
  const x = (v: number) => labelWidth + ((Math.min(Math.max(v, d0), d1) - d0) / (d1 - d0)) * plotW;
  const height = top + rows.length * rowH + 22;
  const ticks = ticksBetween(d0, d1, 6);
  const color = { pass: "var(--sol)", fail: "var(--high)", neutral: "var(--muted-foreground)" } as const;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="block h-auto w-full" style={{ maxWidth: width * 1.25 }} role="img" aria-label={axisLabel ?? "estimates with intervals"}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={top - 4} y2={top + rows.length * rowH} stroke={t === 0 ? "var(--axis)" : "var(--grid)"} strokeWidth={1} />
          <text x={x(t)} y={top + rows.length * rowH + 14} textAnchor="middle" fontSize={10} fill="var(--muted-foreground)">
            {format(t)}
          </text>
        </g>
      ))}
      {axisLabel && (
        <text x={better === "left" ? labelWidth : labelWidth + plotW} y={10} textAnchor={better === "left" ? "start" : "end"} fontSize={10} fill="var(--muted-foreground)">
          {better === "left" ? `← ${axisLabel}` : `${axisLabel} →`}
        </text>
      )}
      {rows.map((r, i) => {
        const cy = top + i * rowH + rowH / 2;
        const c = color[r.tone ?? "neutral"];
        return (
          <g key={r.label}>
            {i % 2 === 1 && <rect x={0} y={cy - rowH / 2} width={width} height={rowH} fill="var(--muted)" opacity={0.5} />}
            <text x={0} y={cy + (r.note ? -3 : 4)} fontSize={12} fontWeight={r.strong ? 600 : 400} fill="var(--foreground)">
              {r.label}
            </text>
            {r.note && (
              <text x={0} y={cy + 11} fontSize={10} fill="var(--muted-foreground)">
                {r.note}
              </text>
            )}
            {(r.dots ?? []).map((d) => (
              <circle key={d.label} cx={x(d.value)} cy={cy} r={2.5} fill="none" stroke="var(--muted-foreground)" strokeWidth={1}>
                <title>{`${d.label}: ${format(d.value)}`}</title>
              </circle>
            ))}
            {r.lo != null && r.hi != null && <line x1={x(r.lo)} x2={x(r.hi)} y1={cy} y2={cy} stroke={c} strokeWidth={2} strokeLinecap="round" />}
            {r.est != null && <circle cx={x(r.est)} cy={cy} r={4.5} fill={c} stroke="var(--card)" strokeWidth={1.5} />}
            <text x={width} y={cy + 4} textAnchor="end" fontSize={11} fontWeight={r.strong ? 600 : 400} fill={r.tone === "neutral" || r.tone == null ? "var(--muted-foreground)" : "var(--foreground)"} style={{ fontVariantNumeric: "tabular-nums" }}>
              {r.text ?? (r.est == null ? "–" : `${format(r.est)}${r.lo != null && r.hi != null ? ` [${format(r.lo)}, ${format(r.hi)}]` : ""}`)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

// ------------------------------------------------------------------ bar rows

export type BarRow = { label: string; value: number | null; text?: string; note?: string; strong?: boolean; tone?: "accent" | "muted" };

/** One bar per row on a shared zero-based axis, with an optional reference value drawn through all rows. */
export function BarRows({
  rows,
  format = (v) => v.toFixed(3),
  reference,
  labelWidth = 300,
  width = 760,
}: {
  rows: BarRow[];
  format?: (v: number) => string;
  reference?: { value: number; label: string };
  labelWidth?: number;
  width?: number;
}) {
  const max = Math.max(...rows.map((r) => r.value ?? 0), reference?.value ?? 0) * 1.02 || 1;
  const rowH = 24;
  const top = reference ? 16 : 4;
  const noteW = rows.some((r) => r.note) ? 230 : 0;
  const plotW = width - labelWidth - 56 - noteW;
  const x = (v: number) => labelWidth + (v / max) * plotW;
  const height = top + rows.length * rowH + 4;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="block h-auto w-full" style={{ maxWidth: width * 1.25 }} role="img" aria-label="bars">
      {rows.map((r, i) => {
        const cy = top + i * rowH + rowH / 2;
        return (
          <g key={r.label}>
            <text x={0} y={cy + 4} fontSize={12} fontWeight={r.strong ? 600 : 400} fill="var(--foreground)">
              {r.label}
            </text>
            {r.value != null && (
              <rect x={labelWidth} y={cy - 5} width={Math.max(1, x(r.value) - labelWidth)} height={10} rx={3} fill={r.tone === "accent" ? "var(--sol)" : "var(--mark-muted)"} />
            )}
            <text x={r.value != null ? x(r.value) + 6 : labelWidth} y={cy + 4} fontSize={11} fontWeight={r.strong ? 600 : 400} fill="var(--foreground)" style={{ fontVariantNumeric: "tabular-nums" }}>
              {r.value == null ? "–" : (r.text ?? format(r.value))}
            </text>
            {r.note && (
              <text x={width} y={cy + 4} textAnchor="end" fontSize={11} fill="var(--muted-foreground)">
                {r.note}
              </text>
            )}
          </g>
        );
      })}
      {reference && (
        <g>
          <line x1={x(reference.value)} x2={x(reference.value)} y1={top - 2} y2={height - 2} stroke="var(--foreground)" strokeWidth={1} strokeDasharray="3 3" />
          <text x={x(reference.value)} y={10} textAnchor="middle" fontSize={10} fill="var(--muted-foreground)">
            {reference.label}
          </text>
        </g>
      )}
    </svg>
  );
}

// ------------------------------------------------------------------ x-y lines

export type XYSeries = { name: string; color: string; points: [number, number][]; dashed?: boolean };

/** Lines over a numeric x-axis, with optional labelled marks on a line (e.g. where a company sits on a curve). */
export function XYChart({
  series,
  marks = [],
  xLabel,
  yFormat = (v) => `${Math.round(v * 100)}%`,
  xFormat = (v) => String(v),
  diagonal = false,
  width = 520,
  height = 260,
  yMax,
}: {
  series: XYSeries[];
  marks?: { x: number; y: number; label: string; color?: string }[];
  xLabel?: string;
  yFormat?: (v: number) => string;
  xFormat?: (v: number) => string;
  diagonal?: boolean;
  width?: number;
  height?: number;
  yMax?: number;
}) {
  const pts = series.flatMap((s) => s.points);
  const x0 = Math.min(...pts.map((p) => p[0]));
  const x1 = Math.max(...pts.map((p) => p[0]));
  const y1 = yMax ?? Math.max(...pts.map((p) => p[1])) * 1.05;
  const m = { l: 40, r: 14, t: 10, b: 34 };
  const x = (v: number) => m.l + ((v - x0) / (x1 - x0 || 1)) * (width - m.l - m.r);
  const y = (v: number) => m.t + (1 - v / (y1 || 1)) * (height - m.t - m.b);
  const css = (c: string) => (c.startsWith("--") ? `var(${c})` : c);
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="block h-auto w-full" style={{ maxWidth: width * 1.3 }} role="img" aria-label={series.map((s) => s.name).join(", ")}>
        {ticksBetween(0, y1, 4).map((t) => (
          <g key={`y${t}`}>
            <line x1={m.l} x2={width - m.r} y1={y(t)} y2={y(t)} stroke="var(--grid)" />
            <text x={m.l - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill="var(--muted-foreground)">
              {yFormat(t)}
            </text>
          </g>
        ))}
        {ticksBetween(x0, x1, 6).map((t) => (
          <text key={`x${t}`} x={x(t)} y={height - m.b + 14} textAnchor="middle" fontSize={10} fill="var(--muted-foreground)">
            {xFormat(t)}
          </text>
        ))}
        {xLabel && (
          <text x={(m.l + width - m.r) / 2} y={height - 4} textAnchor="middle" fontSize={10} fill="var(--muted-foreground)">
            {xLabel}
          </text>
        )}
        {diagonal && <line x1={x(x0)} y1={y(x0)} x2={x(Math.min(x1, y1))} y2={y(Math.min(x1, y1))} stroke="var(--axis)" strokeDasharray="3 3" />}
        {series.map((s) => (
          <path
            key={s.name}
            d={s.points.map((p, i) => `${i ? "L" : "M"}${f(x(p[0]))},${f(y(p[1]))}`).join("")}
            fill="none"
            stroke={css(s.color)}
            strokeWidth={2}
            strokeDasharray={s.dashed ? "5 4" : undefined}
            strokeLinejoin="round"
          />
        ))}
        {marks.map((mk) => (
          <g key={mk.label}>
            <circle cx={x(mk.x)} cy={y(mk.y)} r={4.5} fill={css(mk.color ?? "--foreground")} stroke="var(--card)" strokeWidth={1.5} />
            <text x={x(mk.x) + 7} y={y(mk.y) - 6} fontSize={11} fontWeight={600} fill="var(--foreground)" stroke="var(--card)" strokeWidth={3} paintOrder="stroke">
              {mk.label}
            </text>
          </g>
        ))}
      </svg>
      <Legend items={series.map((s) => ({ name: s.name, color: s.color, dashed: s.dashed }))} />
    </div>
  );
}

/** Points on two numeric axes that share a unit, with the zero lines and an optional y = x diagonal. */
export function ScatterPlot({
  points,
  xLabel,
  yLabel,
  diagonal = false,
  format = (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v * 100).toFixed(0)}%`,
  width = 360,
  height = 280,
}: {
  points: { x: number; y: number; label: string }[];
  xLabel: string;
  yLabel: string;
  diagonal?: boolean;
  format?: (v: number) => string;
  width?: number;
  height?: number;
}) {
  const span = Math.max(0.02, ...points.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)])) * 1.12;
  const m = { l: 44, r: 10, t: 10, b: 36 };
  const x = (v: number) => m.l + ((v + span) / (2 * span)) * (width - m.l - m.r);
  const y = (v: number) => m.t + (1 - (v + span) / (2 * span)) * (height - m.t - m.b);
  const ticks = ticksBetween(-span, span, 4);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="block h-auto w-full" style={{ maxWidth: width * 1.3 }} role="img" aria-label={`${yLabel} against ${xLabel}, ${points.length} points`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={m.l} x2={width - m.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--axis)" : "var(--grid)"} />
          <line x1={x(t)} x2={x(t)} y1={m.t} y2={height - m.b} stroke={t === 0 ? "var(--axis)" : "var(--grid)"} />
          <text x={m.l - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill="var(--muted-foreground)">
            {format(t)}
          </text>
          <text x={x(t)} y={height - m.b + 13} textAnchor="middle" fontSize={10} fill="var(--muted-foreground)">
            {format(t)}
          </text>
        </g>
      ))}
      {diagonal && <line x1={x(-span)} y1={y(-span)} x2={x(span)} y2={y(span)} stroke="var(--axis)" strokeDasharray="3 3" />}
      {points.map((p) => (
        <circle key={p.label} cx={x(p.x)} cy={y(p.y)} r={4.5} fill="var(--sol)" fillOpacity={0.75} stroke="var(--card)" strokeWidth={1.5}>
          <title>{`${p.label}: ${xLabel} ${format(p.x)}, ${yLabel} ${format(p.y)}`}</title>
        </circle>
      ))}
      <text x={(m.l + width - m.r) / 2} y={height - 4} textAnchor="middle" fontSize={10.5} fill="var(--muted-foreground)">
        {xLabel}
      </text>
      <text x={11} y={(m.t + height - m.b) / 2} textAnchor="middle" fontSize={10.5} fill="var(--muted-foreground)" transform={`rotate(-90 11 ${(m.t + height - m.b) / 2})`}>
        {yLabel}
      </text>
    </svg>
  );
}

export function Legend({ items }: { items: { name: string; color: string; dashed?: boolean; swatch?: boolean }[] }) {
  return (
    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((s) => (
        <span key={s.name} className="inline-flex items-center gap-1.5">
          {s.swatch ? (
            <span className="inline-block h-2.5 w-3 rounded-sm" style={{ background: s.color.startsWith("--") ? `var(${s.color})` : s.color }} />
          ) : (
            <svg width={16} height={6} aria-hidden>
              <line x1={0} x2={16} y1={3} y2={3} stroke={s.color.startsWith("--") ? `var(${s.color})` : s.color} strokeWidth={2} strokeDasharray={s.dashed ? "4 3" : undefined} />
            </svg>
          )}
          {s.name}
        </span>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ calibration

/** Observed against expected shares per interval: the probability-integral-transform histogram of a set of quantile forecasts. */
export function ShareBars({
  labels,
  observed,
  expected,
  width = 520,
  height = 200,
}: {
  labels: string[];
  observed: number[];
  expected: number[];
  width?: number;
  height?: number;
}) {
  const max = Math.max(...observed, ...expected) * 1.15;
  const m = { l: 34, r: 8, t: 14, b: 30 };
  const band = (width - m.l - m.r) / labels.length;
  const y = (v: number) => m.t + (1 - v / max) * (height - m.t - m.b);
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="block h-auto w-full" style={{ maxWidth: width * 1.3 }} role="img" aria-label="observed and expected shares per interval">
        {ticksBetween(0, max, 3).map((t) => (
          <g key={t}>
            <line x1={m.l} x2={width - m.r} y1={y(t)} y2={y(t)} stroke="var(--grid)" />
            <text x={m.l - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill="var(--muted-foreground)">
              {Math.round(t * 100)}%
            </text>
          </g>
        ))}
        {labels.map((l, i) => {
          const cx = m.l + i * band + band / 2;
          const w = Math.min(24, band - 14);
          return (
            <g key={l}>
              <rect x={cx - w / 2} y={y(observed[i])} width={w} height={Math.max(0, y(0) - y(observed[i]))} rx={3} fill="var(--sol)">
                <title>{`${l}: observed ${(observed[i] * 100).toFixed(0)}%, expected ${(expected[i] * 100).toFixed(0)}%`}</title>
              </rect>
              <line x1={cx - w / 2 - 4} x2={cx + w / 2 + 4} y1={y(expected[i])} y2={y(expected[i])} stroke="var(--foreground)" strokeWidth={2} />
              <text x={cx} y={y(observed[i]) - 4} textAnchor="middle" fontSize={10} fontWeight={600} fill="var(--foreground)">
                {(observed[i] * 100).toFixed(0)}
              </text>
              <text x={cx} y={height - m.b + 13} textAnchor="middle" fontSize={9.5} fill="var(--muted-foreground)">
                {l}
              </text>
            </g>
          );
        })}
        <text x={(m.l + width - m.r) / 2} y={height - 3} textAnchor="middle" fontSize={10} fill="var(--muted-foreground)">
          where the outcome fell among the forecast quantiles
        </text>
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-3 rounded-sm bg-sol" /> observed share (%)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width={16} height={6} aria-hidden>
            <line x1={0} x2={16} y1={3} y2={3} stroke="var(--foreground)" strokeWidth={2} />
          </svg>
          expected if calibrated
        </span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ pipeline flow

export type FlowStage = { title: string; subtitle: string; lines: ReactNode[]; tone?: "accent" };

/** The pipeline as a row of stages with arrows between them (a column on narrow screens). */
export function Flow({ stages }: { stages: FlowStage[] }) {
  return (
    <ol className="grid gap-2 lg:grid-flow-col lg:auto-cols-fr lg:gap-0">
      {stages.map((s, i) => (
        <li key={s.title} className="relative flex lg:pr-5 lg:last:pr-0">
          <div className={`flex-1 rounded-lg border p-3 ${s.tone === "accent" ? "border-sol/50 bg-sol/5" : "border-border bg-muted/50"}`}>
            <div className="flex items-baseline gap-2">
              <span className="text-[10px] font-semibold text-muted-foreground">{i + 1}</span>
              <span className="text-sm font-semibold">{s.title}</span>
            </div>
            <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{s.subtitle}</div>
            <ul className="mt-2 space-y-0.5 text-xs leading-snug">
              {s.lines.map((l, j) => (
                <li key={j}>{l}</li>
              ))}
            </ul>
          </div>
          {i < stages.length - 1 && (
            <span aria-hidden className="absolute right-0.5 top-1/2 hidden -translate-y-1/2 text-axis lg:block">
              →
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}
