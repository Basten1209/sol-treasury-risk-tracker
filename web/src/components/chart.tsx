"use client";

import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { formatValue, type ValueFormat } from "@/lib/format";

// Time-series chart drawn as SVG with the page's CSS variables, so it follows the theme without
// re-rendering. One y-axis only; values are read from the end labels, the axis and the hover readout.

export type Pt = [string, number | null];

export type ChartSeries = {
  name: string;
  color: string; // a CSS variable such as "--sol", or any CSS color
  points: Pt[];
  step?: boolean;
  dashed?: boolean;
  width?: number;
  /** value label at the line's right end (default true) */
  endLabel?: boolean;
  /** light wash from the line down to the bottom of the plot (e.g. the zone under a threshold) */
  fillBelow?: boolean;
};

/** A shaded interval between two lines (forecast quantiles, confidence intervals). */
export type ChartBand = { name: string; color: string; lo: Pt[]; hi: Pt[]; opacity?: number };

export type ChartRef = { value: number; label: string; color?: string };

export type ChartMarker = { time: string; kind: "buy" | "sell" };

type Props = {
  series: ChartSeries[];
  bands?: ChartBand[];
  refs?: ChartRef[];
  markers?: ChartMarker[];
  /** vertical marker, e.g. the forecast origin */
  vline?: { time: string; label: string };
  format?: ValueFormat;
  height?: number;
  log?: boolean;
  intraday?: boolean;
  /** follow the page's range tabs (RangeProvider) */
  ranged?: boolean;
  /** first date shown, overriding the range tabs */
  since?: string;
  /** keep the y-axis from zooming in further than this */
  include?: number[];
  ariaLabel?: string;
};

const css = (c: string) => (c.startsWith("--") ? `var(${c})` : c);
const ms = (t: string) => Date.parse(t.length === 10 ? `${t}T00:00:00Z` : t);
const finite = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

// ------------------------------------------------------------------ range tabs

export type RangeKey = "3M" | "6M" | "1Y" | "All";
const RANGE_DAYS: Record<RangeKey, number | null> = { "3M": 92, "6M": 183, "1Y": 366, All: null };
const RangeContext = createContext<{ since: string | null }>({ since: null });

/** One row of range tabs that scopes every `ranged` chart below it. `anchor` is the latest date in the data. */
export function RangeProvider({ anchor, initial = "1Y", label, children }: { anchor: string; initial?: RangeKey; label?: ReactNode; children: ReactNode }) {
  const [key, setKey] = useState<RangeKey>(initial);
  const days = RANGE_DAYS[key];
  const since = days == null ? null : new Date(ms(anchor) - days * 86_400_000).toISOString().slice(0, 10);
  return (
    <RangeContext.Provider value={{ since }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div role="group" aria-label="Chart range" className="inline-flex rounded-lg border border-border bg-card p-0.5 text-xs">
          {(Object.keys(RANGE_DAYS) as RangeKey[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={k === key}
              onClick={() => setKey(k)}
              className={`rounded-md px-2.5 py-1 font-medium ${k === key ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"}`}
            >
              {k}
            </button>
          ))}
        </div>
      </div>
      {children}
    </RangeContext.Provider>
  );
}

// ------------------------------------------------------------------ geometry

type P = { t: number; v: number };

function prepare(points: Pt[], since: number | null, step: boolean | undefined): P[][] {
  // contiguous runs of finite values; a step series keeps the value it had when the window opens
  const runs: P[][] = [];
  let run: P[] = [];
  let carry: P | null = null;
  for (const [ts, v] of points) {
    const t = ms(ts);
    if (!finite(v)) {
      if (run.length) runs.push(run);
      run = [];
      carry = null;
      continue;
    }
    if (since != null && t < since) {
      carry = { t: since, v };
      continue;
    }
    if (carry && step && !run.length) run.push(carry);
    carry = null;
    run.push({ t, v });
  }
  if (run.length) runs.push(run);
  return runs;
}

function niceTicks(lo: number, hi: number, count: number): number[] {
  const span = hi - lo || Math.abs(hi) || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

function logTicks(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let k = Math.floor(Math.log10(lo)); k <= Math.ceil(Math.log10(hi)); k++) {
    for (const m of [1, 2, 5]) {
      const v = m * 10 ** k;
      if (v >= lo && v <= hi) out.push(v);
    }
  }
  return out.length > 7 ? out.filter((_, i) => i % 2 === 0) : out;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function timeTicks(t0: number, t1: number, max: number): { t: number; label: string; strong: boolean }[] {
  const span = t1 - t0;
  const out: { t: number; label: string; strong: boolean }[] = [];
  const hours = [1, 2, 3, 6, 12].find((h) => span / (h * HOUR) <= max);
  if (hours) {
    for (let t = Math.ceil(t0 / (hours * HOUR)) * hours * HOUR; t <= t1; t += hours * HOUR) {
      const d = new Date(t);
      const midnight = d.getUTCHours() === 0;
      out.push({ t, label: midnight ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}` : `${String(d.getUTCHours()).padStart(2, "0")}:00`, strong: midnight });
    }
    return out;
  }
  const days = [1, 2, 7, 14].find((n) => span / (n * DAY) <= max);
  if (days) {
    for (let t = Math.ceil(t0 / DAY) * DAY; t <= t1; t += days * DAY) {
      const d = new Date(t);
      out.push({ t, label: `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`, strong: false });
    }
    return out;
  }
  const months = [1, 2, 3, 6, 12].find((n) => span / (n * 30.44 * DAY) <= max) ?? 12;
  const start = new Date(t0);
  const year = start.getUTCFullYear();
  // first month boundary on or after t0, aligned to the step (quarters start in Jan, Apr, Jul, Oct)
  for (let m = Math.ceil((start.getUTCMonth() + (start.getUTCDate() > 1 ? 1 : 0)) / months) * months; m < 1200; m += months) {
    const t = Date.UTC(year + Math.floor(m / 12), m % 12, 1);
    if (t > t1) break;
    const d = new Date(t);
    const jan = d.getUTCMonth() === 0;
    out.push({ t, label: jan ? String(d.getUTCFullYear()) : MONTHS[d.getUTCMonth()], strong: jan });
  }
  return out;
}

function dateLabel(t: number, intraday: boolean): string {
  const d = new Date(t);
  const day = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  return intraday ? `${day} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC` : day;
}

/** Value of a run-split series at time t: an exact point, or for a step series the last point before t. */
function valueAt(runs: P[][], t: number, step: boolean | undefined): number | null {
  for (const run of runs) {
    if (t < run[0].t || (!step && t > run[run.length - 1].t)) continue;
    let lo = 0;
    let hi = run.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (run[mid].t <= t) lo = mid;
      else hi = mid - 1;
    }
    if (run[lo].t === t || step) return run[lo].v;
  }
  return null;
}

// ------------------------------------------------------------------ component

const M = { top: 10, bottom: 22, left: 6 };

export function LineChart({
  series,
  bands = [],
  refs = [],
  markers = [],
  vline,
  format = "plain",
  height = 240,
  log = false,
  intraday = false,
  ranged = false,
  since,
  include = [],
  ariaLabel,
}: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const clip = useId();
  const ctx = useContext(RangeContext);
  const sinceIso = since ?? (ranged ? ctx.since : null);
  const sinceMs = sinceIso ? ms(sinceIso) : null;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const model = useMemo(() => {
    const S = series.map((s) => ({ ...s, runs: prepare(s.points, sinceMs, s.step) }));
    const B = bands.map((b) => ({ ...b, loRuns: prepare(b.lo, sinceMs, false), hiRuns: prepare(b.hi, sinceMs, false) }));
    const all: P[] = [...S.flatMap((s) => s.runs.flat()), ...B.flatMap((b) => [...b.loRuns.flat(), ...b.hiRuns.flat()])];
    if (!all.length) return null;
    const times = [...new Set(all.map((p) => p.t))].sort((a, b) => a - b);
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of all) {
      if (log && p.v <= 0) continue;
      if (p.v < lo) lo = p.v;
      if (p.v > hi) hi = p.v;
    }
    for (const v of [...refs.map((r) => r.value), ...include]) {
      if (log && v <= 0) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!Number.isFinite(lo)) return null;
    if (log) {
      const pad = (Math.log10(hi) - Math.log10(lo) || 0.2) * 0.08;
      lo = 10 ** (Math.log10(lo) - pad);
      hi = 10 ** (Math.log10(hi) + pad);
    } else {
      const pad = (hi - lo || Math.abs(hi) * 0.1 || 1) * 0.08;
      // a positive series never gets a negative axis from padding alone
      lo = lo >= 0 && lo - pad < 0 ? 0 : lo - pad;
      hi += pad;
    }
    return { S, B, times, t0: times[0], t1: times[times.length - 1], lo, hi };
  }, [series, bands, refs, include, sinceMs, log]);

  if (!model) return <div ref={wrap} style={{ height }} className="flex items-center justify-center text-xs text-muted-foreground">no data in this range</div>;

  const { S, B, times, t0, t1, lo, hi } = model;
  const drawn = S.filter((s) => s.name.trim() && s.runs.length); // the legend names only what is on the chart
  const labelled = S.filter((s) => s.endLabel !== false && s.runs.length);
  const yTicks = log ? logTicks(lo, hi) : niceTicks(lo, hi, 4);
  const tickText = yTicks.map((v) => formatValue(format, v));
  const left = M.left + Math.max(...tickText.map((t) => t.length)) * 6.2 + 6;
  const endText = labelled.map((s) => formatValue(format, s.runs[s.runs.length - 1][s.runs[s.runs.length - 1].length - 1].v));
  const right = Math.max(14, ...endText.map((t) => t.length * 6.6 + 14));
  const W = Math.max(width, 240);
  const pw = W - left - right;
  const ph = height - M.top - M.bottom;
  const x = (t: number) => left + (t1 === t0 ? pw / 2 : ((t - t0) / (t1 - t0)) * pw);
  const y = log
    ? (v: number) => M.top + (1 - (Math.log10(Math.max(v, lo)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo))) * ph
    : (v: number) => M.top + (1 - (v - lo) / (hi - lo)) * ph;
  const f = (n: number) => n.toFixed(1);

  const linePath = (runs: P[][], step?: boolean) =>
    runs
      .map((run) =>
        run
          .map((p, i) => (i === 0 ? `M${f(x(p.t))},${f(y(p.v))}` : step ? `H${f(x(p.t))}V${f(y(p.v))}` : `L${f(x(p.t))},${f(y(p.v))}`))
          .join(""),
      )
      .join("");
  const areaPath = (runs: P[][], step?: boolean) =>
    runs
      .map((run) => `${linePath([run], step)}V${f(M.top + ph)}H${f(x(run[0].t))}Z`)
      .join("");
  const bandPath = (b: (typeof B)[number]) =>
    b.hiRuns
      .map((run) => {
        const lows = run.map((p) => valueAt(b.loRuns, p.t, false));
        if (lows.some((v) => v == null)) return "";
        const up = run.map((p, i) => `${i === 0 ? "M" : "L"}${f(x(p.t))},${f(y(p.v))}`).join("");
        const down = run.map((p, i) => `L${f(x(p.t))},${f(y(lows[i] as number))}`).reverse().join("");
        return `${up}${down}Z`;
      })
      .join("");

  // end labels, pushed apart when two lines finish close together
  const ends = labelled
    .map((s, i) => {
      const last = s.runs[s.runs.length - 1];
      const p = last[last.length - 1];
      return { color: s.color, text: endText[i], x: x(p.t), y0: y(p.v), y: y(p.v) };
    })
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
  for (let i = ends.length - 1; i >= 0; i--) {
    const cap = i === ends.length - 1 ? M.top + ph : ends[i + 1].y - 13;
    ends[i].y = Math.min(ends[i].y, cap);
  }

  const xTicks = timeTicks(t0, t1, Math.max(2, Math.floor(pw / 78)));
  const hoverT = hover;
  const readout =
    hoverT == null
      ? null
      : {
          t: hoverT,
          rows: [
            ...S.map((s) => ({ name: s.name, color: s.color, dashed: s.dashed, v: valueAt(s.runs, hoverT, s.step), text: "" })),
            ...B.map((b) => {
              const a = valueAt(b.loRuns, hoverT, false);
              const c = valueAt(b.hiRuns, hoverT, false);
              return { name: b.name, color: b.color, dashed: false, v: a != null && c != null ? a : null, text: a != null && c != null ? `${formatValue(format, a)} – ${formatValue(format, c)}` : "" };
            }),
          ].filter((r) => r.v != null && r.name.trim()),
        };

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = t0 + ((e.clientX - box.left) / box.width) * (t1 - t0);
    let lo2 = 0;
    let hi2 = times.length - 1;
    while (lo2 < hi2) {
      const mid = (lo2 + hi2) >> 1;
      if (times[mid] < t) lo2 = mid + 1;
      else hi2 = mid;
    }
    const pick = lo2 > 0 && t - times[lo2 - 1] < times[lo2] - t ? times[lo2 - 1] : times[lo2];
    setHover(pick);
  };

  const summary =
    ariaLabel ??
    S.filter((s) => s.name.trim() && s.runs.length)
      .map((s) => {
        const last = s.runs[s.runs.length - 1];
        return `${s.name} ${formatValue(format, last[last.length - 1].v)}`;
      })
      .join(", ");

  return (
    <div>
      <div ref={wrap} className="relative" style={{ height }}>
        {width > 0 && (
          <svg width={W} height={height} role="img" aria-label={summary} className="block select-none">
            <defs>
              <clipPath id={clip}>
                <rect x={left} y={M.top - 4} width={pw} height={ph + 8} />
              </clipPath>
            </defs>
            {yTicks.map((v, i) => (
              <g key={v}>
                <line x1={left} x2={left + pw} y1={y(v)} y2={y(v)} stroke="var(--grid)" strokeWidth={1} />
                <text x={left - 6} y={y(v) + 3.5} textAnchor="end" fontSize={10.5} fill="var(--muted-foreground)">
                  {tickText[i]}
                </text>
              </g>
            ))}
            {xTicks.map((tk) => (
              <text key={tk.t} x={x(tk.t)} y={height - 5} textAnchor="middle" fontSize={10.5} fill="var(--muted-foreground)" fontWeight={tk.strong ? 600 : 400}>
                {tk.label}
              </text>
            ))}
            <g clipPath={`url(#${clip})`}>
              {S.filter((s) => s.fillBelow).map((s) => (
                <path key={`fill-${s.name}`} d={areaPath(s.runs, s.step)} fill={css(s.color)} opacity={0.07} />
              ))}
              {B.map((b) => (
                <path key={`band-${b.name}`} d={bandPath(b)} fill={css(b.color)} opacity={b.opacity ?? 0.14} />
              ))}
              {refs.map((r) => (
                <line key={`ref-${r.label}`} x1={left} x2={left + pw} y1={y(r.value)} y2={y(r.value)} stroke={css(r.color ?? "--axis")} strokeWidth={1} strokeDasharray="4 3" />
              ))}
              {vline && ms(vline.time) >= t0 && ms(vline.time) <= t1 && (
                <line x1={x(ms(vline.time))} x2={x(ms(vline.time))} y1={M.top} y2={M.top + ph} stroke="var(--axis)" strokeWidth={1} strokeDasharray="2 3" />
              )}
              {S.map((s) => (
                <path
                  key={`line-${s.name}`}
                  d={linePath(s.runs, s.step)}
                  fill="none"
                  stroke={css(s.color)}
                  strokeWidth={s.width ?? 2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  strokeDasharray={s.dashed ? "5 4" : undefined}
                />
              ))}
              {S[0] &&
                markers
                  .filter((mk) => ms(mk.time) >= t0 && ms(mk.time) <= t1)
                  .map((mk, i) => {
                    const t = ms(mk.time);
                    const v = valueAt(S[0].runs, t, true);
                    if (v == null) return null;
                    const cx = x(t);
                    const cy = y(v);
                    const buy = mk.kind === "buy";
                    const d = buy ? `M${f(cx)},${f(cy + 5)}l4.5,8h-9z` : `M${f(cx)},${f(cy - 5)}l4.5,-8h-9z`;
                    return <path key={`${mk.time}-${i}`} d={d} fill={css(buy ? "--low" : "--high")} stroke="var(--card)" strokeWidth={1.5} />;
                  })}
            </g>
            {vline && ms(vline.time) >= t0 && ms(vline.time) <= t1 && (
              <text x={x(ms(vline.time)) + 4} y={M.top + 9} fontSize={10} fill="var(--muted-foreground)">
                {vline.label}
              </text>
            )}
            {refs.map((r) => (
              <text key={`reflabel-${r.label}`} x={left + 4} y={y(r.value) - 4} fontSize={10} fill="var(--muted-foreground)" stroke="var(--card)" strokeWidth={3} paintOrder="stroke">
                {r.label}
              </text>
            ))}
            {ends.map((e, i) => (
              <g key={i}>
                <circle cx={e.x} cy={e.y0} r={3.5} fill={css(e.color)} stroke="var(--card)" strokeWidth={1.5} />
                {Math.abs(e.y - e.y0) > 2 && <line x1={e.x + 4} x2={left + pw + 5} y1={e.y0} y2={e.y} stroke="var(--axis)" strokeWidth={1} />}
                <text x={left + pw + 8} y={e.y + 3.5} fontSize={11} fontWeight={600} fill="var(--foreground)">
                  {e.text}
                </text>
              </g>
            ))}
            {readout && (
              <g pointerEvents="none">
                <line x1={x(readout.t)} x2={x(readout.t)} y1={M.top} y2={M.top + ph} stroke="var(--axis)" strokeWidth={1} />
                {S.map((s) => {
                  const v = valueAt(s.runs, readout.t, s.step);
                  return v == null ? null : <circle key={s.name} cx={x(readout.t)} cy={y(v)} r={3.5} fill={css(s.color)} stroke="var(--card)" strokeWidth={1.5} />;
                })}
              </g>
            )}
            <rect
              x={left}
              y={M.top}
              width={pw}
              height={ph}
              fill="transparent"
              onPointerMove={onMove}
              onPointerLeave={() => setHover(null)}
              style={{ touchAction: "pan-y" }}
            />
          </svg>
        )}
        {readout && readout.rows.length > 0 && (
          <div
            className="pointer-events-none absolute top-1 z-10 min-w-36 rounded-lg border border-border bg-card px-2.5 py-2 text-xs shadow-lg"
            style={x(readout.t) > left + pw / 2 ? { right: W - x(readout.t) + 10 } : { left: x(readout.t) + 10 }}
          >
            <div className="mb-1 text-muted-foreground">{dateLabel(readout.t, intraday)}</div>
            {readout.rows.map((r) => (
              <div key={r.name} className="flex items-center gap-2 whitespace-nowrap">
                <span className="inline-block h-0.5 w-3 shrink-0 rounded" style={{ background: css(r.color) }} />
                <span className="font-semibold tabular-nums">{r.text || formatValue(format, r.v as number)}</span>
                <span className="text-muted-foreground">{r.name}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      {drawn.length + B.length + (markers.length ? 1 : 0) > 1 && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {drawn.map((s) => (
            <span key={s.name} className="inline-flex items-center gap-1.5">
              <svg width={16} height={6} aria-hidden>
                <line x1={0} x2={16} y1={3} y2={3} stroke={css(s.color)} strokeWidth={2} strokeDasharray={s.dashed ? "4 3" : undefined} />
              </svg>
              {s.name}
            </span>
          ))}
          {B.map((b) => (
            <span key={b.name} className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-4 rounded-sm" style={{ background: css(b.color), opacity: (b.opacity ?? 0.14) * 2 }} />
              {b.name}
            </span>
          ))}
          {markers.length > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <svg width={22} height={10} aria-hidden>
                <path d="M5,1l4.5,8h-9z" fill="var(--low)" />
                <path d="M17,9l4.5,-8h-9z" fill="var(--high)" />
              </svg>
              purchase / sale
            </span>
          )}
        </div>
      )}
    </div>
  );
}
