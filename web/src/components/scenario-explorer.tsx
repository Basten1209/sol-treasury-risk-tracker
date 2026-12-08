"use client";

import { useMemo, useState } from "react";
import type { ForecastRow, VariantScore } from "@/lib/data";
import { money } from "@/lib/format";
import { LineChart, type ChartBand, type ChartSeries, type Pt } from "./chart";

const STRESS = ["stress_+40", "stress_+20", "stress_+10", "stress_+0", "stress_-10", "stress_-20", "stress_-40"];
const MODEL = ["lgbm_q90", "lgbm_q50", "lgbm_q10"];
const HISTORY_SESSIONS = 60;

const signed = (v: number, digits = 0) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(digits)}%`;

type Props = {
  ticker: string;
  rows: ForecastRow[];
  history: Pt[];
  close: number;
  sol: number;
  mnavNow: number | null;
  origin: string;
  /** SOL price at which the SOL held equals net debt, when the company has net debt */
  coverPx: number | null;
  backtest: VariantScore[];
};

export function ScenarioExplorer({ ticker, rows, history, close, sol, mnavNow, origin, coverPx, backtest }: Props) {
  // the last horizon of every scenario: one row of the ladder each
  const ends = useMemo(() => {
    const m = new Map<string, ForecastRow>();
    for (const r of rows) if (!m.has(r.scenario) || r.horizon > (m.get(r.scenario) as ForecastRow).horizon) m.set(r.scenario, r);
    return m;
  }, [rows]);
  const stress = STRESS.filter((s) => ends.has(s));
  const model = MODEL.filter((s) => ends.has(s));
  const [scenario, setScenario] = useState(stress.includes("stress_-20") ? "stress_-20" : (stress[0] ?? model[0]));
  const path = useMemo(() => rows.filter((r) => r.scenario === scenario).sort((a, b) => a.horizon - b.horizon), [rows, scenario]);
  const end = ends.get(scenario);

  const { series, bands } = useMemo(() => {
    const join = (key: keyof ForecastRow): Pt[] => [[origin, close], ...path.map((r) => [r.target_date, r[key] as number] as Pt)];
    const s: ChartSeries[] = [
      { name: "Share price", color: "--foreground", points: history.slice(-HISTORY_SESSIONS), endLabel: false },
      { name: "Median", color: "--accent", points: join("px_q50") },
    ];
    const b: ChartBand[] = [
      { name: "80% range", color: "--accent", lo: join("px_q10"), hi: join("px_q90"), opacity: 0.12 },
      { name: "50% range", color: "--accent", lo: join("px_q25"), hi: join("px_q75"), opacity: 0.16 },
    ];
    return { series: s, bands: b };
  }, [history, path, origin, close]);

  if (!end) return null;
  // a radio group: arrow keys move the selection (and the focus with it), Tab leaves the group
  const order = [...stress, ...model];
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = order[(order.indexOf(scenario) + step + order.length) % order.length];
    setScenario(next);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-scenario="${next}"]`)?.focus();
  };
  const all = [...ends.values()];
  const lo = Math.min(0, ...all.map((r) => r.px_q10 / close - 1));
  const hi = Math.max(0, ...all.map((r) => r.px_q90 / close - 1));
  const pos = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const solMove = (r: ForecastRow) => r.sol_price / sol - 1;
  // "grid" is this very display scored in the backtest: straight SOL paths read at the move that happened
  const published = ["grid", "blend", "oracle"].map((v) => backtest.find((b) => b.variant === v)).find((b) => b != null);
  const rw = backtest.find((b) => b.variant === "random_walk");

  // a plain function, not a component: a component defined here would remount on every render and drop focus
  const row = (s: string, label: string) => {
    const r = ends.get(s) as ForecastRow;
    const active = s === scenario;
    // mark only the rows where the path crosses the cover price (either way) from where SOL is today
    const under = coverPx != null && r.sol_price < coverPx;
    const crosses = coverPx != null && under !== sol < coverPx;
    return (
      <button
        key={s}
        type="button"
        role="radio"
        aria-checked={active}
        tabIndex={active ? 0 : -1}
        data-scenario={s}
        onClick={() => setScenario(s)}
        className={`grid w-full grid-cols-[7.5rem_1fr_6.5rem] items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs ${active ? "bg-accent/10 ring-1 ring-accent/50" : "hover:bg-surface-2"}`}
      >
        <span>
          <span className={`font-medium ${active ? "text-foreground" : ""}`}>{label}</span>
          <span className="block text-muted">
            ${r.sol_price.toFixed(0)}
            {crosses && (
              <span className={`ml-1 ${under ? "text-high" : "text-low"}`} title={`cover price $${coverPx?.toFixed(2)}`}>
                {under ? "▲ under cover" : "● above cover"}
              </span>
            )}
          </span>
        </span>
        <span className="relative block h-5">
          <span className="absolute inset-y-0 w-px bg-axis" style={{ left: pos(0) }} />
          <span
            className={`absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full ${active ? "bg-accent/45" : "bg-accent/25"}`}
            style={{ left: pos(r.px_q10 / close - 1), right: `calc(100% - ${pos(r.px_q90 / close - 1)})` }}
          />
          <span
            className={`absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface ${active ? "bg-accent" : "bg-accent/70"}`}
            style={{ left: pos(r.px_q50 / close - 1) }}
          />
        </span>
        <span className="text-right tabular-nums">
          <span className="font-semibold">{signed(r.px_q50 / close - 1)}</span> <span className="text-muted">{money(r.px_q50)}</span>
        </span>
      </button>
    );
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <div>
        <div className="mb-1 grid grid-cols-[7.5rem_1fr_6.5rem] gap-2 px-2 text-[11px] text-muted">
          <span>SOL in 20 sessions</span>
          <span className="relative block h-4">
            <span className="absolute -translate-x-1/2" style={{ left: pos(0) }}>
              {ticker} today
            </span>
          </span>
          <span className="text-right">median price</span>
        </div>
        <div role="radiogroup" aria-label="SOL scenario" className="space-y-0.5" onKeyDown={onKeyDown}>
          {stress.map((s) => {
            const v = Number(s.slice(7));
            return row(s, v === 0 ? "SOL flat" : `SOL ${v > 0 ? "+" : "−"}${Math.abs(v)}%`);
          })}
          {model.length > 0 && <div className="px-2 pt-2 text-[11px] text-muted">SOL&apos;s own 80% range (30-day volatility)</div>}
          {model.map((s) => {
            const r = ends.get(s) as ForecastRow;
            const name = { lgbm_q10: "10th pct", lgbm_q50: "median", lgbm_q90: "90th pct" }[s];
            return row(s, `${name} (${signed(solMove(r))})`);
          })}
        </div>
        <p className="mt-2 px-2 text-[11px] leading-relaxed text-muted">
          Dot: median share price after 20 sessions. Bar: 80% range. Pick a row to see its path.
          {coverPx != null &&
            (sol < coverPx
              ? ` SOL is already below the $${coverPx.toFixed(0)} cover price; a row is marked where the path ends back above it.`
              : ` A row is marked where the path ends below the $${coverPx.toFixed(0)} cover price.`)}
        </p>
      </div>
      <div className="min-w-0">
        <p className="text-sm leading-relaxed">
          If SOL goes from {money(sol)} to <strong>{money(end.sol_price)}</strong> ({signed(solMove(end))}) over 20 sessions, {ticker}&apos;s
          median price is <strong>{money(end.px_q50)}</strong> ({signed(end.px_q50 / close - 1)}), with an 80% range of {money(end.px_q10)} to{" "}
          {money(end.px_q90)}
          {end.mnav_q50 != null && (
            <>
              , and mNAV ({end.mnav_basis === "ev" ? "EV" : "market cap"}) moves from {mnavNow?.toFixed(2) ?? "–"}× to{" "}
              <strong>{end.mnav_q50.toFixed(2)}×</strong>
            </>
          )}
          .
        </p>
        <div className="mt-3">
          <LineChart series={series} bands={bands} format="usd" height={250} vline={{ time: origin, label: "forecast →" }} />
        </div>
        {published && rw && (
          <p className="mt-2 text-[11px] leading-relaxed text-muted">
            In the backtest, reading these rows at the SOL move that then happened ({published.n} forecasts for {ticker}, 20 sessions) gave an
            error of {published.wql.toFixed(3)} against {rw.wql.toFixed(3)} for a random walk ({signed(published.wql / rw.wql - 1)}); the 80% range
            held the outcome {(published.coverage_80 * 100).toFixed(0)}% of the time.
          </p>
        )}
      </div>
    </div>
  );
}
