"use client";

import { useState } from "react";
import Link from "next/link";
import type { Stress } from "@/lib/data";
import { chance, money, usd } from "@/lib/format";

const ALL = ["stress_-40", "stress_-20", "stress_-10", "stress_+0", "stress_+10", "stress_+20", "stress_+40"];
const COMPACT = ["stress_-40", "stress_-20", "stress_+0", "stress_+20", "stress_+40"];

/** Diverging wash: red for a fall, teal for a rise, nothing at zero. The signed figure carries the value. */
function heat(v: number): string {
  const a = Math.min(1, Math.abs(v) / 0.5);
  const color = v < 0 ? "var(--high)" : "var(--chart-2)";
  return `color-mix(in srgb, ${color} ${Math.round(a * 34)}%, transparent)`;
}

const signed = (v: number) => (Math.abs(v) < 0.005 ? "0%" : `${v > 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(0)}%`);

/** ln(price ratio) per ln(SOL ratio) between the two outermost scenarios of a row. */
export function elasticity(row: { sol_price: number; px_q50: number }[]): number | null {
  if (row.length < 2) return null;
  const a = row[0];
  const b = row[row.length - 1];
  const dx = Math.log(b.sol_price / a.sol_price);
  return dx === 0 ? null : Math.log(b.px_q50 / a.px_q50) / dx;
}

export function StressMatrix({ data, compact = false }: { data: Stress; compact?: boolean }) {
  const [prices, setPrices] = useState(false);
  const columns = compact ? COMPACT : ALL;
  const cell = (t: string, s: string) => data.cells.find((c) => c.ticker === t && c.scenario === s);
  // same order as the risk board: closest to (or furthest below) the cover price first, no net debt last
  const room = (t: string) => {
    const c = data.cells.find((x) => x.ticker === t);
    return c?.cover_px ? c.sol_origin / c.cover_px : Infinity;
  };
  const tickers = [...new Set(data.cells.map((c) => c.ticker))].sort((a, b) => room(a) - room(b));
  const solOrigin = data.cells[0].sol_origin;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Share price units" className="switcher">
          {["Return (%)", "Price ($)"].map((label, index) => (
            <button type="button" key={label} aria-pressed={prices === (index === 1)} onClick={() => setPrices(index === 1)}>
              {label}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground lg:hidden">Scroll for more scenarios →</span>
      </div>
      <div className="overflow-x-auto">
        <table className={`w-full border-separate border-spacing-0.5 text-sm ${compact ? "min-w-[34rem]" : "min-w-[58rem]"}`}>
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th className="sticky left-0 bg-card py-2 pr-2 pl-3 text-left align-bottom font-medium sm:pl-0">
                SOL move
                {data.frequency && <div className="font-normal">Historical frequency</div>}
              </th>
              {columns.map((c) => {
                const v = Number(c.slice(7));
                const f = data.frequency?.moves.find((m) => Math.round(m.move * 100) === v);
                return (
                  <th key={c} className="px-2 py-1.5 text-right align-bottom font-medium">
                    <div className="text-base font-semibold text-foreground">{v === 0 ? "Flat" : `${v > 0 ? "+" : "−"}${Math.abs(v)}%`}</div>
                    <div className="font-normal">{usd(solOrigin * (1 + v / 100), 0)}</div>
                    {data.frequency && (
                      <div
                        className="font-normal whitespace-nowrap"
                        title={
                          f
                            ? `Since 2020, SOL ended ${chance(f.p_beyond)} of all ${data.frequency.horizon_days}-day windows at least this far ${v < 0 ? "down" : "up"}, at today's 30-day volatility.`
                            : undefined
                        }
                      >
                        {f ? `${chance(f.p_beyond)} of windows` : " "}
                      </div>
                    )}
                  </th>
                );
              })}
              {!compact && (
                <th
                  className="px-2 py-1.5 text-right align-bottom font-medium"
                  title="Slope of the row: % change in the share price per 1% change in SOL, between the −40% and +40% columns"
                >
                  Elasticity
                  <div className="font-normal">row · β60 · EV÷cap</div>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {tickers.map((t) => {
              const base = cell(t, "stress_+0");
              const row = ALL.map((s) => cell(t, s)).filter((c) => c != null);
              const e = elasticity(row);
              return (
                <tr key={t}>
                  <td className="sticky left-0 bg-card py-2 pr-2 pl-3 sm:pl-0">
                    <Link href={`/company/${t}`} className="text-base font-semibold hover:text-sol hover:underline">
                      {t}
                    </Link>
                    <div className="text-xs whitespace-nowrap text-muted-foreground">
                      {money(base?.close)}{" "}
                      <span className="max-md:hidden">
                        · mNAV {base?.mnav_now?.toFixed(2) ?? "–"}
                        {!compact && base?.cover_px != null && <span className="block xl:inline"> · cover {usd(base.cover_px, 0)}</span>}
                      </span>
                    </div>
                  </td>
                  {columns.map((s) => {
                    const c = cell(t, s);
                    if (!c) return <td key={s} />;
                    const ch = c.px_q50 / c.close - 1;
                    const under = c.cover_px != null && c.sol_price < c.cover_px;
                    return (
                      <td
                        key={s}
                        className="px-2.5 py-3 text-right hover:ring-1 hover:ring-inset hover:ring-sol"
                        style={{ background: Math.abs(ch) < 0.005 ? "var(--muted)" : heat(ch) }}
                        title={`${t}: median ${money(c.px_q50)}, 80% range ${money(c.px_q10)} to ${money(c.px_q90)}${under ? `. SOL at ${usd(c.sol_price, 0)} is below the ${usd(c.cover_px, 0)} cover price` : ""}`}
                      >
                        <div className="mb-0.5 font-mono text-base font-medium">
                          {under && (
                            <span className="mr-1 text-[9px] text-high" aria-label="SOL below the cover price">
                              ▲
                            </span>
                          )}
                          {prices ? money(c.px_q50) : signed(ch)}
                        </div>
                        <div className="text-xs whitespace-nowrap text-foreground/85">
                          {compact
                            ? c.mnav_q50 != null
                              ? `mNAV ${c.mnav_q50.toFixed(2)}`
                              : "–"
                            : prices
                              ? `${money(c.px_q10)} to ${money(c.px_q90)}`
                              : `${signed(c.px_q10 / c.close - 1)} to ${signed(c.px_q90 / c.close - 1)}`}
                        </div>
                        {!compact && <div className="text-xs text-foreground/75">{c.mnav_q50 != null ? `mNAV ${c.mnav_q50.toFixed(2)}` : "–"}</div>}
                      </td>
                    );
                  })}
                  {!compact && (
                    <td className="px-2 py-1.5 text-right">
                      <div className="font-semibold">{e == null ? "–" : e.toFixed(2)}</div>
                      <div className="text-xs text-muted-foreground">
                        {base?.beta_60 != null ? base.beta_60.toFixed(2) : "–"} ·{" "}
                        {base?.equity_elasticity != null ? base.equity_elasticity.toFixed(2) : "–"}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
