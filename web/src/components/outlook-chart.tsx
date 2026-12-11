"use client";

import { useWidth } from "@/hooks/use-width";
import { useMemo, useState, type PointerEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { dateText, money, pct, usd } from "@/lib/format";
import type { Decomposition, Scenario } from "@/lib/outlook";

// "If SOL keeps going as it has, where does the stock go?" Two panels on one time axis: SOL on
// top, the share price below, each with three paths from the forecast origin (the SOL benchmark
// and SOL -20% / +20% over 20 sessions). The same path has the same stroke in both panels, so
// the eye goes from a SOL path to the share price it implies. No ranges: one line per path.

export type OutlookCompany = {
  ticker: string;
  close: number;
  /** SOL at the origin's US close */
  sol: number;
  beta: number;
  coverPx: number | null;
  netCash: boolean;
  /** share price at the US close, the last ~3 months up to the origin */
  history: [string, number][];
  paths: Partial<Record<Scenario, { t: string; sol: number; px: number }[]>>;
  decomposition: Decomposition | null;
};

export type OutlookFit = {
  move: number;
  phi: number;
  phi_se: number;
  from: string;
  to: string;
  window: number;
  windows: Record<string, { move: number }>;
};

type Props = {
  origin: string;
  sol0: number;
  solHistory: [string, number][];
  companies: OutlookCompany[];
  initial?: string;
  /** one company only (the company page): no tabs */
  fixed?: boolean;
  fit: OutlookFit | null;
  backtest: Record<string, { wql: number; coverage_80: number; n: number }>;
};

const PATHS: { key: Scenario; label: string; color: string; dash?: string; width: number }[] = [
  { key: "stress_+20", label: "SOL +20%", color: "var(--mark-muted)", dash: "5 4", width: 1.5 },
  { key: "benchmark", label: "Benchmark", color: "var(--sol)", width: 2.25 },
  { key: "stress_-20", label: "SOL −20%", color: "var(--mark-muted)", dash: "5 4", width: 1.5 },
];

const DAY = 86_400_000;

function logTicks(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let e = Math.floor(Math.log10(lo)) - 1; e <= Math.ceil(Math.log10(hi)); e++)
    for (const m of [1, 1.5, 2, 3, 4, 5, 6, 8]) {
      const v = m * 10 ** e;
      if (v >= lo && v <= hi) out.push(v);
    }
  const step = Math.max(1, Math.ceil(out.length / 4));
  return out.filter((_, i) => i % step === 0);
}


const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function OutlookChart({ origin, sol0, solHistory, companies, initial, fixed, fit, backtest }: Props) {
  const [ticker, setTicker] = useState(initial ?? companies[0]?.ticker);
  const [hover, setHover] = useState<string | null>(null);
  const [box, width] = useWidth(760);
  const c = companies.find((x) => x.ticker === ticker) ?? companies[0];

  const geo = useMemo(() => {
    if (!c) return null;
    const W = width;
    const narrow = W < 560;
    const L = 50;
    const R = narrow ? 86 : 118;
    const top = 22;
    const h1 = narrow ? 140 : 170;
    const gap = 34;
    const h2 = narrow ? 160 : 190;
    const H = top + h1 + gap + h2 + 26;
    const solHist = solHistory.filter(([t]) => t <= origin);
    const pxHist = c.history.filter(([t]) => t <= origin);
    const paths = PATHS.filter((p) => c.paths[p.key]?.length).map((p) => ({ ...p, pts: c.paths[p.key]! }));
    const lastT = paths[0]?.pts.at(-1)?.t ?? origin;
    const t0 = Date.parse(solHist[0]?.[0] ?? origin);
    const t1 = Date.parse(lastT) + DAY;
    const X = (t: string) => L + ((Date.parse(t) - t0) / (t1 - t0)) * (W - L - R);
    const panel = (y0: number, h: number, vals: number[]) => {
      const lo = Math.min(...vals) * 0.94;
      const hi = Math.max(...vals) * 1.05;
      const Y = (v: number) => y0 + ((Math.log(hi) - Math.log(v)) / (Math.log(hi) - Math.log(lo))) * h;
      return { y0, h, lo, hi, Y, ticks: logTicks(lo, hi) };
    };
    const solVals = [...solHist.map((p) => p[1]), ...paths.flatMap((p) => p.pts.map((q) => q.sol))];
    const cover = c.coverPx != null && c.coverPx > Math.min(...solVals) * 0.6 && c.coverPx < Math.max(...solVals) * 1.6 ? c.coverPx : null;
    const top1 = panel(top, h1, cover ? [...solVals, cover] : solVals);
    const top2 = panel(top + h1 + gap, h2, [...pxHist.map((p) => p[1]), ...paths.flatMap((p) => p.pts.map((q) => q.px))]);
    const months: { t: string; label: string }[] = [];
    for (let d = new Date(t0); d.getTime() < t1; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
      const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
      if (first.getTime() < t1)
        months.push({ t: first.toISOString().slice(0, 10), label: first.getUTCMonth() === 0 ? `${MONTHS[0]} '${String(first.getUTCFullYear()).slice(2)}` : MONTHS[first.getUTCMonth()] });
    }
    const dates = [...new Set([...solHist.map((p) => p[0]), ...(paths[0]?.pts.map((p) => p.t) ?? [])])].sort();
    return { W, H, L, R, narrow, X, top1, top2, solHist, pxHist, paths, cover, months, dates, lastT };
  }, [c, width, solHistory, origin]);

  if (!c || !geo) return null;
  const { W, H, L, R, X, top1, top2, solHist, pxHist, paths, cover, months, dates, lastT } = geo;
  const xo = X(origin);
  const bench = c.paths.benchmark?.at(-1);
  const benchSol = bench?.sol ?? null;
  const benchMove = benchSol != null ? benchSol / sol0 - 1 : null;
  const belowAtEnd = bench && c.coverPx != null && bench.sol < c.coverPx;

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    let best: string | null = null;
    let d = Infinity;
    for (const t of dates) {
      const dx = Math.abs(X(t) - x);
      if (dx < d) {
        d = dx;
        best = t;
      }
    }
    setHover(best);
  };

  // end labels, pushed apart so they never overlap
  const endLabels = (Y: (v: number) => number, get: (p: { sol: number; px: number }) => number, base: number) => {
    const out = paths.map((p) => {
      const last = p.pts.at(-1)!;
      return { key: p.key, label: p.label, bench: p.key === "benchmark", v: get(last), y: Y(get(last)), base };
    });
    out.sort((a, b) => a.y - b.y);
    for (let i = 1; i < out.length; i++) if (out[i].y - out[i - 1].y < 28) out[i].y = out[i - 1].y + 28;
    return out;
  };

  const hv = hover
    ? {
        t: hover,
        past: hover <= origin,
        sol: solHist.find((p) => p[0] === hover)?.[1],
        px: pxHist.find((p) => p[0] === hover)?.[1],
        fut: paths.map((p) => ({ ...p, pt: p.pts.find((q) => q.t === hover) })).filter((p) => p.pt),
      }
    : null;

  const panelBody = (P: typeof top1, kind: "sol" | "px") => {
    const hist = kind === "sol" ? solHist : pxHist;
    const v0 = kind === "sol" ? sol0 : c.close;
    const get = (p: { sol: number; px: number }) => (kind === "sol" ? p.sol : p.px);
    return (
      <g>
        <rect x={xo} y={P.y0} width={W - R - xo} height={P.h} fill="var(--muted)" opacity={0.6} />
        {P.ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={P.Y(v)} y2={P.Y(v)} stroke="var(--grid)" />
            <text x={L - 6} y={P.Y(v) + 3.5} textAnchor="end" className="fill-muted-foreground text-[10.5px] tabular-nums">
              {money(v)}
            </text>
          </g>
        ))}
        <text x={L} y={P.y0 - 7} className="fill-muted-foreground text-[11px] font-medium">
          {kind === "sol" ? "SOL at the US close" : `${c.ticker} share price`}
          <tspan className="font-normal"> · log scale</tspan>
        </text>
        {kind === "sol" && cover && (
          <g>
            <line x1={L} x2={W - R} y1={P.Y(cover)} y2={P.Y(cover)} stroke="var(--high)" strokeDasharray="2 3" strokeWidth={1.25} />
            <text x={L + 6} y={P.Y(cover) - 5} className="fill-high text-[10.5px] font-medium">
              ▲ {c.ticker} cover price {usd(cover, 0)}
            </text>
          </g>
        )}
        <path
          d={hist.map(([t, v], i) => `${i ? "L" : "M"}${X(t).toFixed(1)},${P.Y(v).toFixed(1)}`).join("")}
          fill="none"
          stroke="var(--foreground)"
          strokeWidth={1.5}
          strokeLinejoin="round"
        />
        {paths.map((p) => (
          <path
            key={p.key}
            d={`M${xo.toFixed(1)},${P.Y(v0).toFixed(1)}` + p.pts.map((q) => `L${X(q.t).toFixed(1)},${P.Y(get(q)).toFixed(1)}`).join("")}
            fill="none"
            stroke={p.color}
            strokeWidth={p.width}
            strokeDasharray={p.dash}
            strokeLinejoin="round"
          />
        ))}
        {paths.map((p) => {
          const last = p.pts.at(-1)!;
          return <circle key={p.key} cx={X(last.t)} cy={P.Y(get(last))} r={p.key === "benchmark" ? 4 : 3} fill={p.color} stroke="var(--card)" strokeWidth={1.5} />;
        })}
        {endLabels(P.Y, get, v0).map((l) => (
          <g key={l.key}>
            <text x={W - R + 10} y={l.y + 1} className={`fill-foreground text-[12px] tabular-nums ${l.bench ? "font-semibold" : "font-medium"}`}>
              {money(l.v)} <tspan className="fill-muted-foreground font-normal">{pct(l.v / l.base - 1)}</tspan>
            </text>
            <text x={W - R + 10} y={l.y + 14} className="fill-muted-foreground text-[10.5px]">
              {l.label}
            </text>
          </g>
        ))}
        <line x1={xo} x2={xo} y1={P.y0} y2={P.y0 + P.h} stroke="var(--axis)" strokeDasharray="3 3" />
        {hv && (
          <g>
            <line x1={X(hv.t)} x2={X(hv.t)} y1={P.y0} y2={P.y0 + P.h} stroke="var(--axis)" />
            {hv.past
              ? (kind === "sol" ? hv.sol : hv.px) != null && <circle cx={X(hv.t)} cy={P.Y((kind === "sol" ? hv.sol : hv.px) as number)} r={4} fill="var(--foreground)" stroke="var(--card)" strokeWidth={2} />
              : hv.fut.map((p) => <circle key={p.key} cx={X(hv.t)} cy={P.Y(get(p.pt!))} r={4} fill={p.color} stroke="var(--card)" strokeWidth={2} />)}
          </g>
        )}
      </g>
    );
  };

  const tipX = hv ? X(hv.t) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] text-muted-foreground">
            If SOL keeps its {fit ? `last-${fit.window === 365 ? "year" : `${fit.window}-day`}` : ""} drift for 20 sessions, to {dateText(lastT)}
          </div>
          <div className="mt-0.5 text-lg font-semibold tracking-tight tabular-nums">
            {benchSol != null ? (
              <>
                SOL {usd(benchSol)} <span className="font-normal text-muted-foreground">({pct(benchMove)})</span> → {c.ticker} {money(bench?.px)}{" "}
                <span className="font-normal text-muted-foreground">({pct((bench?.px ?? NaN) / c.close - 1)})</span>
              </>
            ) : (
              "No benchmark for this session"
            )}
            {belowAtEnd && (
              <Badge variant="secondary" className="ml-2 rounded-md bg-high-bg align-middle text-high">
                ▲ SOL below {c.ticker}&apos;s cover price
              </Badge>
            )}
          </div>
        </div>
        {!fixed && companies.length > 1 && (
          <Tabs value={c.ticker} onValueChange={(v) => setTicker(String(v))}>
            <TabsList>
              {companies.map((x) => (
                <TabsTrigger key={x.ticker} value={x.ticker} className="px-3 font-mono text-[13px]">
                  {x.ticker}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}
      </div>

      <div ref={box} className="relative">
        <svg
          width="100%"
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full touch-pan-y select-none"
          role="img"
          aria-label={`SOL and ${c.ticker} over the last three months and along three SOL paths for the next 20 sessions`}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          {panelBody(top1, "sol")}
          {panelBody(top2, "px")}
          <text x={xo + 6} y={top1.y0 + 13} className="fill-muted-foreground text-[10.5px]">
            next 20 sessions →
          </text>
          {months.map((m) => (
            <text key={m.t} x={X(m.t)} y={H - 6} textAnchor="middle" className="fill-muted-foreground text-[10.5px]">
              {m.label}
            </text>
          ))}
        </svg>
        {hv && (
          <div
            className="pointer-events-none absolute top-2 z-10 min-w-40 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
            style={tipX > W / 2 ? { right: W - tipX + 12 } : { left: tipX + 12 }}
          >
            <div className="mb-1 font-medium">{dateText(hv.t)}</div>
            {hv.past ? (
              <div className="grid grid-cols-[auto_auto] gap-x-4 tabular-nums">
                <span className="text-muted-foreground">SOL</span>
                <span className="text-right">{usd(hv.sol)}</span>
                <span className="text-muted-foreground">{c.ticker}</span>
                <span className="text-right">{money(hv.px)}</span>
              </div>
            ) : (
              <div className="grid grid-cols-[auto_auto_auto] items-center gap-x-3 gap-y-0.5 tabular-nums">
                {hv.fut.map((p) => (
                  <div key={p.key} className="contents">
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      <Swatch color={p.color} dash={p.dash} />
                      {p.label}
                    </span>
                    <span className="text-right">SOL {usd(p.pt!.sol)}</span>
                    <span className="text-right font-medium">
                      {c.ticker} {money(p.pt!.px)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Swatch color="var(--foreground)" /> Last 3 months
        </span>
        <span className="flex items-center gap-1.5">
          <Swatch color="var(--sol)" /> Benchmark: SOL keeps its last-year drift
        </span>
        <span className="flex items-center gap-1.5">
          <Swatch color="var(--mark-muted)" dash="4 3" /> SOL ±20% over 20 sessions, for comparison
        </span>
        {cover && (
          <span className="flex items-center gap-1.5">
            <Swatch color="var(--high)" dash="2 2" /> Cover price: SOL held = net debt
          </span>
        )}
      </div>

      <EvidenceChain c={c} fit={fit} backtest={backtest} />
    </div>
  );
}

function Swatch({ color, dash }: { color: string; dash?: string }) {
  return (
    <svg width={18} height={8} aria-hidden className="shrink-0">
      <line x1={1} x2={17} y1={4} y2={4} stroke={color} strokeWidth={2} strokeDasharray={dash} strokeLinecap="round" />
    </svg>
  );
}

function EvidenceChain({ c, fit, backtest }: { c: OutlookCompany; fit: OutlookFit | null; backtest: Props["backtest"] }) {
  const line = backtest.beta_line ?? backtest.grid;
  const rw = backtest.random_walk;
  const bm = backtest.benchmark;
  const d = c.decomposition;
  const sign = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}`;
  const steps = [
    {
      n: "1",
      title: "The SOL path",
      value: fit ? `${pct(fit.move, 1)} in 20 sessions` : "–",
      body: fit ? (
        <>
          An AR(1) on daily SOL returns from {dateText(fit.from)} to {dateText(fit.to)}: φ = {sign(fit.phi)} (±{(1.96 * fit.phi_se).toFixed(2)}). Yesterday&apos;s move says
          almost nothing about today&apos;s, so the path is the year&apos;s average drift. Fitted on two years it is {pct(fit.windows["730"]?.move, 1)}, since 2020{" "}
          {pct(fit.windows.all?.move, 1)}: the direction depends on the window, which is why ±20% are drawn beside it.
        </>
      ) : (
        "The benchmark has not been fitted for this session."
      ),
    },
    {
      n: "2",
      title: `How ${c.ticker} follows SOL`,
      value: `${c.beta.toFixed(2)}× SOL`,
      body: (
        <>
          Share price = {money(c.close)} × (SOL ÷ {usd(c.sol)})<sup>{c.beta.toFixed(2)}</sup>, β being the 60-session β shrunk toward 1.
          {line && rw
            ? ` Given the SOL path that happened, this line's 20-session error was ${line.wql.toFixed(3)} against ${rw.wql.toFixed(3)} for a random walk (${line.n} forecasts).`
            : ""}
          {bm ? ` Along the benchmark instead, without knowing SOL: ${bm.wql.toFixed(3)}.` : ""}
        </>
      ),
    },
    {
      n: "3",
      title: c.beta > 1.1 ? "Why more than 1×" : "Why about 1×",
      value: d ? `${pct(d.total - 1)} in 3 months` : "–",
      body: d ? (
        <>
          Share price = SOL price × SOL per share × mNAV, exactly. Since {dateText(d.from)}: SOL {pct(d.sol - 1)}, mNAV {pct(d.mnav - 1)}, SOL per share {pct(d.sps - 1)}.{" "}
          {d.mnav < 0.95 ? "The premium fell with SOL: that is the leverage." : d.mnav > 1.05 ? "The premium rose against SOL, which damped the fall." : "The premium held."}
        </>
      ) : (
        "Not enough history for a 3-month decomposition."
      ),
    },
  ];
  return (
    <ol className="grid gap-3 md:grid-cols-3">
      {steps.map((s) => (
        <li key={s.n} className="rounded-lg border bg-muted/40 p-3">
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <span className="grid size-5 place-items-center rounded-full bg-background text-[11px] font-semibold text-foreground ring-1 ring-border">{s.n}</span>
            {s.title}
          </div>
          <div className="mt-1.5 text-base font-semibold tabular-nums">{s.value}</div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{s.body}</p>
        </li>
      ))}
    </ol>
  );
}
