"use client";

import { useMemo, useState } from "react";
import type { ForecastRow } from "@/lib/data";
import { TimeChart, type ChartLine } from "./time-chart";

const ORDER = ["stress_-40", "stress_-20", "stress_-10", "stress_+0", "stress_+10", "stress_+20", "stress_+40"];
const MODEL = ["lgbm_q10", "lgbm_q50", "lgbm_q90"];

function label(s: string): string {
  if (s.startsWith("stress_")) {
    const v = Number(s.slice(7));
    return v === 0 ? "SOL flat" : `SOL ${v > 0 ? "+" : "−"}${Math.abs(v)}%`;
  }
  return { lgbm_q10: "SOL model 10th pct", lgbm_q50: "SOL model median", lgbm_q90: "SOL model 90th pct" }[s] ?? s;
}

const money = (v: number) => (v >= 100 ? `$${v.toFixed(0)}` : `$${v.toFixed(2)}`);
const chg = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(0)}%`;

type Props = {
  ticker: string;
  rows: ForecastRow[];
  history: [string, number | null][];
  close: number;
  sol: number;
  mnavNow: number | null;
  origin: string;
};

export function ScenarioExplorer({ ticker, rows, history, close, sol, mnavNow, origin }: Props) {
  const scenarios = useMemo(() => [...ORDER, ...MODEL].filter((s) => rows.some((r) => r.scenario === s)), [rows]);
  const [scenario, setScenario] = useState(scenarios.includes("stress_-20") ? "stress_-20" : scenarios[0]);
  const path = useMemo(() => rows.filter((r) => r.scenario === scenario).sort((a, b) => a.horizon - b.horizon), [rows, scenario]);
  const end = path.at(-1);

  const lines: ChartLine[] = useMemo(() => {
    const join = (key: keyof ForecastRow): [string, number | null][] => [
      [origin, close],
      ...path.map((r) => [r.target_date, r[key] as number] as [string, number]),
    ];
    return [
      { name: "Share price (history)", color: "--foreground", points: history },
      { name: "Median", color: "--accent", points: join("px_q50") },
      { name: "10th–90th percentile", color: "--accent", points: join("px_q10"), dashed: true },
      { name: " ", color: "--accent", points: join("px_q90"), dashed: true },
    ];
  }, [history, path, origin, close]);

  if (!end) return null;
  const solMove = end.sol_price / sol - 1;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {scenarios.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setScenario(s)}
            className={`rounded-md border px-2 py-1 text-xs ${s === scenario ? "border-accent bg-accent text-white" : "border-border text-muted hover:text-foreground"}`}
          >
            {label(s)}
          </button>
        ))}
      </div>
      <p className="text-sm">
        If SOL goes from {money(sol)} to <strong>{money(end.sol_price)}</strong> ({chg(solMove)}) over 20 sessions, {ticker}&apos;s
        median price is <strong>{money(end.px_q50)}</strong> ({chg(end.px_q50 / close - 1)}), with an 80% range of{" "}
        {money(end.px_q10)}–{money(end.px_q90)}
        {end.mnav_q50 != null && (
          <>
            , and mNAV ({end.mnav_basis === "ev" ? "EV" : "market cap"}) moves from {mnavNow?.toFixed(2) ?? "–"} to{" "}
            <strong>{end.mnav_q50.toFixed(2)}</strong>
          </>
        )}
        .
      </p>
      <TimeChart lines={lines} format="usd" height={240} />
    </div>
  );
}
