import type React from "react";
import type { DatArm, Experiments, SolArm } from "@/lib/data";

/** Readable names for the activity transforms in `datrisk experiment` arm names. */
const FEATURE: Record<string, string> = {
  dex_mom: "DEX volume, 7d vs 30d",
  dex_g30: "DEX volume, 30-day change",
  dex_yoy: "DEX volume, year over year",
  dex_lvl: "DEX volume, level",
  fees_mom: "chain fees, 7d vs 30d",
  fees_g30: "chain fees, 30-day change",
  fees_yoy: "chain fees, year over year",
  fees_lvl: "chain fees, level",
  stable_g30: "stablecoins, 30-day change",
  stable_g90: "stablecoins, 90-day change",
  stable_yoy: "stablecoins, year over year",
  tvl_sol_g30: "TVL in SOL, 30-day change",
  tvl_sol_g90: "TVL in SOL, 90-day change",
  tvl_sol_yoy: "TVL in SOL, year over year",
  tvl_g30: "TVL in USD, 30-day change",
  tvl_yoy: "TVL in USD, year over year",
};

const TARGET: Record<string, string> = {
  return: "k-day return",
  "vol-scaled return": "return ÷ volatility",
  log_px: "log price",
  r_px: "daily return",
  e_px: "excess return",
  baseline: "no model",
  blend: "average",
};

function label(arm: string): string {
  const s = arm.replace(/\b(dex|fees|stable|tvl_sol|tvl)_(mom|g30|g90|yoy|lvl)\b/g, (m) => FEATURE[m] ?? m);
  return /^[a-z]/.test(s) ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

const signedPct = (v: number | null | undefined, digits = 1) =>
  v == null || !Number.isFinite(v) ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v * 100).toFixed(digits)}%`;
const signed = (v: number | null | undefined) =>
  v == null || !Number.isFinite(v) ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(4)}`;

const th = "px-2 text-right font-medium";
const td = "px-2 text-right";

function SolTable({ arms, folds, selectionFolds }: { arms: SolArm[]; folds: number; selectionFolds: number }) {
  const rows = [...arms].sort((a, b) => a.mean_loss - b.mean_loss);
  return (
    <table className="w-full min-w-[44rem] text-sm">
      <thead>
        <tr className="border-b border-border text-xs text-muted-foreground">
          <th className="py-2 pl-4 pr-2 text-left font-medium sm:pl-0">Features (target)</th>
          <th className={th}>Loss</th>
          <th className={th}>vs market only</th>
          <th className={th}>Better folds</th>
          <th className={th}>Newest {folds - selectionFolds} folds</th>
          <th className={`${th} pr-4 sm:pr-0`}>q10 · q50 · q90 vs random walk</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const key = r.arm === "production" || r.arm === "market" || r.arm === "random walk";
          return (
            <tr key={r.arm} className={`border-b border-border/60 last:border-0 ${key ? "font-medium" : ""}`}>
              <td className="py-1.5 pl-4 pr-2 sm:pl-0">
                {label(r.arm.replace(", vol-scaled target", ""))}
                {r.target !== "return" && <span className="text-muted-foreground"> ({TARGET[r.target] ?? r.target})</span>}
              </td>
              <td className={td}>{r.mean_loss.toFixed(4)}</td>
              <td className={`${td} ${r.vs_market_pct < 0 ? "text-low" : r.vs_market_pct > 0 ? "text-high" : ""}`}>
                {r.arm === "market" ? "–" : signedPct(r.vs_market_pct)}
              </td>
              <td className={`${td} text-muted-foreground`}>{r.arm === "market" ? "–" : `${r.folds_better_than_market}/${folds}`}</td>
              <td className={`${td} text-muted-foreground`}>{r.arm === "market" ? "–" : signedPct(r.holdout_vs_market_pct)}</td>
              <td className={`${td} pr-4 sm:pr-0`}>
                {r.arm === "random walk"
                  ? "–"
                  : ["0.1", "0.5", "0.9"].map((a, i) => (
                      <span key={a} className={r.vs_rw_pct[a] < 0 ? "text-low" : "text-muted-foreground"}>
                        {i > 0 && " · "}
                        {signedPct(r.vs_rw_pct[a], 0)}
                      </span>
                    ))}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Diff({ d, lo, hi, none }: { d?: number | null; lo?: number | null; hi?: number | null; none: boolean }) {
  if (none || d == null) return <>–</>;
  const sig = lo != null && hi != null && (hi < 0 || lo > 0);
  const tone = !sig ? "text-muted-foreground" : d < 0 ? "text-low" : "text-high";
  return (
    <span className={`whitespace-nowrap ${tone}`}>
      {signed(d)} [{signed(lo)}, {signed(hi)}]
    </span>
  );
}

function DatTable({ arms }: { arms: DatArm[] }) {
  const names = [...new Set(arms.map((a) => a.arm))];
  const get = (arm: string, h: number) => arms.find((a) => a.arm === arm && a.horizon === h);
  const horizons = [...new Set(arms.map((a) => a.horizon))].sort((a, b) => a - b);
  const last = horizons[horizons.length - 1];
  names.sort((a, b) => (get(a, last)?.wql ?? 9) - (get(b, last)?.wql ?? 9));
  return (
    <table className="w-full min-w-[60rem] text-sm">
      <thead>
        <tr className="border-b border-border text-xs text-muted-foreground">
          <th className="py-2 pl-4 pr-2 text-left font-medium sm:pl-0">Model</th>
          <th className="px-2 text-left font-medium">Target</th>
          {horizons.map((h) => (
            <th key={h} className={th}>
              {h} sessions
            </th>
          ))}
          <th className={th}>vs production, {last} sessions [95% CI]</th>
          <th className={th}>vs Chronos-2 alone</th>
          <th className={`${th} pr-4 sm:pr-0`}>80% band holds</th>
        </tr>
      </thead>
      <tbody>
        {names.map((n) => {
          const r = get(n, last);
          const prod = n.endsWith("(production)");
          const chronos = n === "price";
          return (
            <tr key={n} className={`border-b border-border/60 last:border-0 ${prod || chronos ? "font-medium" : ""}`}>
              <td className="py-1.5 pl-4 pr-2 sm:pl-0">{label(n)}</td>
              <td className="px-2 text-muted-foreground">{TARGET[r?.target ?? ""] ?? r?.target}</td>
              {horizons.map((h) => (
                <td key={h} className={td}>
                  {get(n, h)?.wql.toFixed(4) ?? "–"}
                </td>
              ))}
              <td className={td}>
                <Diff d={r?.vs_production} lo={r?.ci_lo} hi={r?.ci_hi} none={prod} />
              </td>
              <td className={td}>
                <Diff d={r?.vs_chronos} lo={r?.ci2_lo} hi={r?.ci2_hi} none={chronos} />
              </td>
              <td className={`${td} pr-4 text-muted-foreground sm:pr-0`}>{r ? `${Math.round(r.coverage_80 * 100)}%` : "–"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const signedCi = (d?: number | null, lo?: number | null, hi?: number | null) => `${signed(d)} [${signed(lo)}, ${signed(hi)}]`;

function Findings({ sol, dat }: Experiments) {
  const items: React.ReactNode[] = [];
  if (sol) {
    const by = (n: string) => sol.arms.find((a) => a.arm === n);
    const models = sol.arms.filter((a) => a.arm !== "random walk");
    const best = models.reduce((a, b) => (b.mean_loss < a.mean_loss ? b : a));
    const yoy = by("market + year-over-year");
    const sel = by("market + selected");
    const scaled = by("production, vol-scaled target");
    const beatsRw = best.vs_rw_pct["0.5"] < 0;
    items.push(
      <>
        <strong>SOL model.</strong> The best feature set ({label(best.arm)}) is {signedPct(best.vs_market_pct)} against market features alone,
        better in {best.folds_better_than_market} of {sol.folds.length} windows, {beatsRw ? "and" : "but still"} {signedPct(best.vs_rw_pct["0.5"])}{" "}
        {beatsRw ? "ahead of" : "behind"} the random walk at the median{beatsRw ? "." : ", so SOL scenarios stay on the random walk."}
        {yoy && <> Year-over-year changes {yoy.vs_market_pct > 0 ? "made it worse" : "helped"} as a family ({signedPct(yoy.vs_market_pct)}).</>}
        {scaled && <> Training on the return ÷ volatility instead of the raw return gave {signedPct(scaled.vs_market_pct)}.</>}
        {sel && <> Keeping the features that helped on older windows gave {signedPct(sel.holdout_vs_market_pct)} on the newest{sel.holdout_vs_market_pct > 0 ? ": selection overfits" : ""}.</>}
      </>,
    );
  }
  if (dat) {
    const at = (n: string) => dat.arms.find((a) => a.arm === n && a.horizon === 20);
    const line = at("β line");
    const prod = dat.arms.find((a) => a.arm.endsWith("(production)") && a.horizon === 20);
    // which of the two ingredients wins for each company, from the per-company losses of this run
    const lineBy = dat.byTicker["β line"] ?? {};
    const chronosBy = dat.byTicker["price"] ?? {};
    const tickers = Object.keys(lineBy).filter((t) => chronosBy[t] != null);
    const lineWins = tickers.filter((t) => lineBy[t] < chronosBy[t]);
    const chronosWins = tickers.filter((t) => lineBy[t] >= chronosBy[t]);
    if (line && prod)
      items.push(
        <>
          <strong>Share prices, SOL path known.</strong> A β line (last price + β × the SOL path) against Chronos-2 alone:{" "}
          {signedCi(line.vs_chronos, line.ci2_lo, line.ci2_hi)} at 20 sessions. Their average, which the dashboard publishes:{" "}
          {signedCi(prod.vs_chronos, prod.ci2_lo, prod.ci2_hi)} against Chronos-2 and {signedCi(line.vs_production, line.ci_lo, line.ci_hi)} from the
          line to the average (an interval that spans zero is within noise).
          {tickers.length > 0 && (
            <>
              {" "}
              By company, the line is ahead for {lineWins.join(", ") || "none"} and Chronos-2 for {chronosWins.join(", ") || "none"}.
            </>
          )}
        </>,
      );
  }
  return (
    <ul className="mb-5 list-disc space-y-1.5 pl-5 text-sm leading-relaxed">
      {items.map((it, i) => (
        <li key={i}>{it}</li>
      ))}
    </ul>
  );
}

export function ExperimentTables({ experiments }: { experiments: Experiments }) {
  const { sol, dat } = experiments;
  return (
    <>
      <Findings sol={sol} dat={dat} />
      {sol && (
        <div>
          <h3 className="text-sm font-semibold">SOL model: which network activity, in which form</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            LightGBM on the same {sol.folds.length} expanding windows as production (run {sol.created_at.slice(0, 10)}; &ldquo;production&rdquo; is
            the feature set in use at that time). Loss is the mean
            pinball loss of q10, q50 and q90 of the SOL log return; green is better than market features alone. &ldquo;Selected&rdquo; keeps
            the single features that helped on the {sol.selection_folds} older windows; the newest {sol.folds.length - sol.selection_folds} windows
            show whether that held up.
          </p>
          <details className="mt-2">
            <summary className="cursor-pointer text-xs font-medium text-sol">All {sol.arms.length} feature sets</summary>
            <div className="-mx-4 mt-2 overflow-x-auto sm:mx-0">
              <SolTable arms={sol.arms} folds={sol.folds.length} selectionFolds={sol.selection_folds} />
            </div>
          </details>
        </div>
      )}
      {dat && (
        <div className="mt-6">
          <h3 className="text-sm font-semibold">Share price model: covariates and target, with the SOL path known</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Chronos-2 on {dat.origins} weekly origins (run {dat.created_at.slice(0, 10)}), mean pinball loss over 7 quantiles of the log price,
            core companies. The interval is a block bootstrap over origins; it is colored only when it excludes zero. Return targets are
            summed over the horizon by simulation. &ldquo;Excess return&rdquo; is what β × SOL leaves over: Chronos-2 forecasts it and
            β × the SOL path is added back.
          </p>
          <details className="mt-2">
            <summary className="cursor-pointer text-xs font-medium text-sol">All {new Set(dat.arms.map((a) => a.arm)).size} models, every horizon</summary>
            <div className="-mx-4 mt-2 overflow-x-auto sm:mx-0">
              <DatTable arms={dat.arms} />
            </div>
          </details>
        </div>
      )}
    </>
  );
}
