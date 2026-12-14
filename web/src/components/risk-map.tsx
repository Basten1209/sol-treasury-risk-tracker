"use client";

import { useWidth } from "@/hooks/use-width";
import { useState } from "react";
import { chance, pct, ratio, usd } from "@/lib/format";

// Where each company stands on the two readings the dashboard trusts: the room before SOL
// reaches its cover price (structural: SOL held = net debt) and mNAV on market cap (the one
// measure that anticipated drawdowns in testing). No composite score: the reader sees which
// corner a company is in, and its tail shows how it got there over the last three months.

export type RiskMapCompany = {
  ticker: string;
  /** weekly, oldest first; cm = 1 - cover price / SOL (negative: SOL is below the cover price) */
  trail: { t: string; cm: number | null; mnav: number | null; netCash: boolean }[];
  coverPx: number | null;
  /** share of 12-week windows in which SOL covered the distance to the cover price */
  reach: number | null;
};

export type DrawdownBandLite = { lo: number; hi: number | null; p50: number | null };

const X_LO = -0.7;
const X_HI = 1.0;
const Y_LO = 0.15;
const Y_HI = 4.5;

type Status = { tone: "critical" | "warning" | "good" | "neutral"; fill: string; word: string };

function status(p: { cm: number | null; netCash: boolean }): Status {
  if (p.netCash) return { tone: "good", fill: "var(--low)", word: "net cash" };
  if (p.cm == null) return { tone: "neutral", fill: "var(--mark-muted)", word: "no balance sheet" };
  if (p.cm < 0) return { tone: "critical", fill: "var(--high)", word: "below its cover price" };
  if (p.cm < 0.3) return { tone: "warning", fill: "var(--medium)", word: "within 30% of its cover price" };
  return { tone: "neutral", fill: "var(--foreground)", word: "far from its cover price" };
}


export function RiskMap({ companies, bands, sol }: { companies: RiskMapCompany[]; bands: DrawdownBandLite[]; sol: number }) {
  const [box, W] = useWidth(640);
  const [hover, setHover] = useState<string | null>(null);
  const narrow = W < 640;
  const H = narrow ? 300 : 340;
  const L = 44;
  const strip = narrow ? 0 : 92;
  const lane = narrow ? 64 : 76;
  const R = strip + 8;
  const t = narrow ? 12 : 32;
  const b = narrow ? 28 : 40;
  const plotR = W - R;
  const laneX0 = plotR - lane;
  const X = (v: number) => L + ((Math.max(X_LO, Math.min(X_HI, v)) - X_LO) / (X_HI - X_LO)) * (laneX0 - 10 - L);
  const Y = (v: number) => t + Math.round(((Math.log(Y_HI) - Math.log(Math.max(Y_LO, Math.min(Y_HI, v)))) / (Math.log(Y_HI) - Math.log(Y_LO))) * (H - t - b) * 10) / 10;
  const laneMid = laneX0 + lane / 2;
  const pos = (p: { cm: number | null; mnav: number | null; netCash: boolean }, i: number) =>
    [p.netCash ? laneMid + (i - 1.5) * 7 : X(p.cm ?? X_HI), Y(p.mnav as number)] as const;
  const maxDd = Math.max(...bands.map((x) => Math.abs(x.p50 ?? 0)), 0.01);
  const hv = companies.find((c) => c.ticker === hover);

  return (
    <div ref={box} className="relative">
      {narrow && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          <span className="text-high">▲ Below cover</span>
          <span className="text-medium">◆ ≤30% room</span>
          <span className="text-low">● Net cash</span>
        </div>
      )}
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label="Risk map: room before the cover price against mNAV on market cap">
        <rect x={X(X_LO)} y={t} width={X(0) - X(X_LO)} height={H - t - b} fill="var(--high-bg)" />
        <rect x={X(0)} y={t} width={X(0.3) - X(0)} height={H - t - b} fill="var(--medium-bg)" />
        <rect x={laneX0} y={t} width={lane} height={H - t - b} fill="var(--low-bg)" />
        {!narrow && <g>
        <text x={X(X_LO) + 6} y={t + 14} className="fill-high text-xs font-medium">
          ▲ Below cover price
        </text>
        <text x={(X(0) + X(0.3)) / 2} y={t + 14} textAnchor="middle" className="fill-medium text-xs font-medium">
          ◆ ≤30% room
        </text>
        <text x={laneMid} y={t + 14} textAnchor="middle" className="fill-low text-xs font-medium">
          ● Net cash
        </text>
        </g>}
        {[0.25, 0.5, 1, 2].map((v) => (
          <g key={v}>
            <line x1={L} x2={plotR} y1={Y(v)} y2={Y(v)} stroke={v === 1 ? "var(--axis)" : "var(--grid)"} strokeDasharray={v === 1 ? undefined : "3 3"} />
            <text x={L - 6} y={Y(v) + 3.5} textAnchor="end" className="fill-muted-foreground text-xs tabular-nums">
              {v}×
            </text>
          </g>
        ))}
        <text x={laneX0 - 14} y={Y(1) - 5} textAnchor="end" className="fill-muted-foreground text-xs">
          1× = valued at its SOL
        </text>
        {(W < 364 ? [-0.6, 0, 0.6] : narrow ? [-0.6, -0.3, 0, 0.3, 0.6, 0.9] : [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6, 0.8]).map((v) => (
          <text key={v} x={X(v)} y={H - b + 15} textAnchor="middle" className="fill-muted-foreground text-xs tabular-nums">
            {v === 0 ? "0" : `${v < 0 ? "+" : "−"}${Math.abs(v * 100)}%`}
          </text>
        ))}
        {!narrow && <g>
        <text x={X(-0.35)} y={H - 6} textAnchor="middle" className="fill-muted-foreground text-xs">
          ← SOL must rise this much
        </text>
        <text x={X(0.45)} y={H - 6} textAnchor="middle" className="fill-muted-foreground text-xs">
          SOL can fall this much →
        </text>
        </g>}
        {!narrow && (
          <g>
            <text x={plotR + 10} y={t - 17} className="fill-muted-foreground text-xs">
              median max
            </text>
            <text x={plotR + 10} y={t - 3} className="fill-muted-foreground text-xs">
              drawdown, 20d
            </text>
            {bands.map((band) => {
              const y1 = Y(Math.min(band.hi ?? Y_HI, Y_HI));
              const y2 = Y(Math.max(band.lo, Y_LO));
              if (y2 - y1 < 4 || band.p50 == null) return null;
              return (
                <g key={band.lo}>
                  <rect x={plotR + 10} y={y1 + 1} width={18} height={y2 - y1 - 2} fill="var(--foreground)" opacity={0.06 + (Math.abs(band.p50) / maxDd) * 0.36}>
                    <title>{`mNAV ${band.lo}–${band.hi ?? "∞"}×: median 20-session max drawdown ${pct(band.p50)}`}</title>
                  </rect>
                  <text x={plotR + 33} y={(y1 + y2) / 2 + 3.5} className="fill-muted-foreground text-xs tabular-nums">
                    {pct(band.p50)}
                  </text>
                </g>
              );
            })}
          </g>
        )}
        {companies.map((c, i) => {
          const pts = c.trail.filter((p) => p.mnav != null).map((p) => ({ p, xy: pos(p, i) }));
          if (!pts.length) return null;
          const end = pts[pts.length - 1];
          const s = status(end.p);
          const on = hover === c.ticker;
          return (
            <g key={c.ticker} opacity={hover && !on ? 0.35 : 1}>
              <path d={pts.map((q, j) => `${j ? "L" : "M"}${q.xy[0].toFixed(1)},${q.xy[1].toFixed(1)}`).join("")} fill="none" stroke="var(--mark-muted)" strokeWidth={1.25} strokeLinejoin="round" />
              {pts.slice(0, -1).map((q, j) => (
                <circle key={j} cx={q.xy[0]} cy={q.xy[1]} r={j === 0 ? 3 : 1.75} fill={j === 0 ? "var(--card)" : "var(--mark-muted)"} stroke="var(--mark-muted)" strokeWidth={j === 0 ? 1.25 : 0} />
              ))}
              <circle cx={end.xy[0]} cy={end.xy[1]} r={6.5} fill={s.fill} stroke="var(--card)" strokeWidth={2} />
              <text
                x={end.p.netCash ? end.xy[0] : narrow ? Math.max(L + 14, end.xy[0]) : end.xy[0] + (end.xy[0] > laneX0 - 50 ? -10 : 10)}
                y={end.xy[1] + (end.p.netCash || narrow ? -13 : 4)}
                textAnchor={end.p.netCash || narrow ? "middle" : end.xy[0] > laneX0 - 50 ? "end" : "start"}
                paintOrder="stroke" stroke="var(--card)" strokeWidth={3} strokeLinejoin="round" className="fill-foreground font-mono text-xs font-semibold"
              >
                {c.ticker}
              </text>
              <circle cx={end.xy[0]} cy={end.xy[1]} r={16} fill="transparent" onPointerEnter={() => setHover(c.ticker)} onPointerLeave={() => setHover(null)} />
            </g>
          );
        })}
      </svg>
      {narrow && <div className="text-center text-xs text-muted-foreground">SOL move to reach cover</div>}
      {hv &&
        (() => {
          const pts = hv.trail.filter((p) => p.mnav != null);
          const now = pts[pts.length - 1];
          const then = pts[0];
          const s = status(now);
          const [x, y] = pos(now, companies.indexOf(hv));
          return (
            <div
              className="pointer-events-none absolute z-10 w-60 border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
              style={{ top: Math.min(y + 12, H - 110), left: Math.min(W - 240, Math.max(0, x - 120)) }}
            >
              <div className="font-mono font-semibold">{hv.ticker}</div>
              <div className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 tabular-nums">
                <span className="text-muted-foreground">mNAV</span>
                <span>
                  {ratio(now.mnav)} <span className="text-muted-foreground">(3 months ago {ratio(then.mnav)})</span>
                </span>
                <span className="text-muted-foreground">Debt</span>
                <span>
                  {now.netCash
                    ? "net cash"
                    : hv.coverPx != null && now.cm != null
                      ? now.cm < 0
                        ? `cover ${usd(hv.coverPx, 0)}: SOL must rise ${pct(hv.coverPx / sol - 1)}`
                        : `cover ${usd(hv.coverPx, 0)}: SOL ${pct(-now.cm)} away`
                      : s.word}
                </span>
                {hv.reach != null && (
                  <>
                    <span className="text-muted-foreground">12 weeks</span>
                    <span>SOL moved that far in {chance(hv.reach)} of windows</span>
                  </>
                )}
              </div>
            </div>
          );
        })()}
    </div>
  );
}
