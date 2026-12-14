"use client";

import { useWidth } from "@/hooks/use-width";
import { useState } from "react";
import { dateText, pct } from "@/lib/format";
import { decompose, type OutlookPoint } from "@/lib/outlook";

// Share price = SOL price x SOL per share x mNAV (market cap), exactly. A waterfall on a log
// scale: each factor's bar starts where the previous one ended, and the last bar is the share
// price's own change, so the three add up to it by construction. No model is involved.

const PERIODS = [
  { key: "21", label: "1M" },
  { key: "63", label: "3M" },
  { key: "126", label: "6M" },
  { key: "252", label: "1Y" },
];

const FACTORS = [
  { key: "sol", label: "SOL price", color: "var(--sol)" },
  { key: "mnav", label: "mNAV", color: "var(--chart-3)" },
  { key: "sps", label: "SOL per share", color: "var(--chart-2)" },
] as const;


export function DecompositionChart({
  companies,
  initial = "63",
  periods = false,
}: {
  companies: { ticker: string; points: OutlookPoint[] }[];
  initial?: string;
  /** show the 1M/3M/6M/1Y toggle */
  periods?: boolean;
}) {
  const [period, setPeriod] = useState(initial);
  const [box, W] = useWidth(600);
  const rows = companies.map((c) => ({ ticker: c.ticker, d: decompose(c.points, Number(period)) })).filter((r) => r.d);
  const first = rows[0]?.d;
  const sub = rows.length === 1 ? 26 : 16; // one company (its own page): taller bars, same layout
  const block = 4 * sub + 16;
  const L = rows.length > 1 ? 52 : 22;
  const R = W < 480 ? 126 : 150;
  const H = 22 + rows.length * block;
  const cums = rows.flatMap(({ d }) => {
    const a = Math.log(d!.sol);
    const b = a + Math.log(d!.mnav);
    return [0, a, b, b + Math.log(d!.sps)];
  });
  const lo = Math.min(...cums, Math.log(0.8)) - 0.08;
  const hi = Math.max(...cums, Math.log(1.1)) + 0.08;
  const X = (v: number) => L + Math.round(((v - lo) / (hi - lo)) * (W - L - R - 8) * 10) / 10;
  // Keep zero visible when the label column leaves little room for the log axis.
  const ticks = [0];
  for (const p of [-0.25, 0.25, -0.5, 0.5, -0.75, 1, -0.9, 2, 4]) {
    const value = Math.log(1 + p);
    if (value <= lo || value >= hi) continue;
    if (ticks.every((other) => Math.abs(X(value) - X(Math.log(1 + other))) >= 42)) ticks.push(p);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-muted-foreground">{first ? `${dateText(first.from)} → ${dateText(first.to)}` : "Not enough history"}</div>
        {periods && (
          <div role="group" aria-label="Decomposition period" className="switcher">
            {PERIODS.map((p) => (
              <button key={p.key} onClick={() => setPeriod(p.key)} aria-pressed={period === p.key}>
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div ref={box}>
        <svg width="100%" viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label="Share-price change split into SOL price, mNAV and SOL per share">
          {ticks.map((p) => (
            <g key={p}>
              <line x1={X(Math.log(1 + p))} x2={X(Math.log(1 + p))} y1={14} y2={H} stroke={p === 0 ? "var(--axis)" : "var(--grid)"} />
              <text x={X(Math.log(1 + p))} y={10} textAnchor="middle" className="fill-muted-foreground text-xs tabular-nums">
                {pct(p)}
              </text>
            </g>
          ))}
          {rows.map(({ ticker, d }, i) => {
            const y0 = 22 + i * block;
            let c = 0;
            const bars = FACTORS.map((f) => {
              const v = Math.log(d![f.key]);
              const a = c;
              c += v;
              return { ...f, a, b: c, r: d![f.key] };
            });
            return (
              <g key={ticker}>
                {rows.length > 1 && (
                  <text x={0} y={y0 + 2 * sub + 3} className="fill-foreground font-mono text-xs font-semibold">
                    {ticker}
                  </text>
                )}
                {bars.map((b, j) => (
                  <g key={b.key}>
                    <rect x={Math.min(X(b.a), X(b.b))} y={y0 + j * sub} width={Math.max(2, Math.abs(X(b.b) - X(b.a)))} height={sub - 3} fill={b.color}>
                      <title>{`${b.label}: ${pct(b.r - 1)}`}</title>
                    </rect>
                    {j > 0 && <line x1={X(b.a)} x2={X(b.a)} y1={y0 + j * sub - 3} y2={y0 + j * sub + sub - 3} stroke="var(--axis)" />}
                    <text x={W - R + 6} y={y0 + j * sub + sub / 2 + 3} className="fill-muted-foreground text-xs tabular-nums">
                      {b.label} <tspan className="fill-foreground">{pct(b.r - 1)}</tspan>
                    </text>
                  </g>
                ))}
                <rect x={Math.min(X(0), X(c))} y={y0 + 3 * sub} width={Math.max(2, Math.abs(X(c) - X(0)))} height={sub - 2} fill="var(--foreground)">
                  <title>{`Share price: ${pct(d!.total - 1)}`}</title>
                </rect>
                <text x={W - R + 6} y={y0 + 3 * sub + sub / 2 + 4} className="fill-foreground text-xs font-semibold tabular-nums">
                  Share price {pct(d!.total - 1)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {FACTORS.map((f) => (
          <span key={f.key} className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-2.5 w-2.5" style={{ background: f.color }} />
            {f.label}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-2.5 w-2.5 bg-foreground" />
          Share price (the product, splits undone)
        </span>
      </div>
    </div>
  );
}
