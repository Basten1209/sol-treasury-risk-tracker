import type { Metadata } from "next";
import Link from "next/link";
import { ExperimentTables } from "@/components/experiments";
import { NoData } from "@/components/no-data";
import { BarRows, Flow, ForestPlot, ShareBars, XYChart, type ForestRow } from "@/components/static-charts";
import { Card, Chip } from "@/components/kit";
import { getMethodology, type Build, type ConditionalScore, type ValidationRow } from "@/lib/data";
import { bandLabel, leadValuation, valuationEvidence } from "@/lib/evidence";
import { ageText, dateText, money, num, pct, rhoText, usd } from "@/lib/format";

export const metadata: Metadata = { title: "Methodology" };

type BetaStats = { horizon: number; mae: Record<string, number>; per_company: Record<string, Record<string, number>> };
type CostCheck = { ticker: string; period_end: string; filing_cost_per_sol: number; usable: boolean; source: string; tx_cost_per_sol: number | null; tx_coverage: number | null; diff: number | null };
type Adoption = { adopted: string | null; rule: string };

const TOC: [string, string][] = [
  ["#pipeline", "Pipeline"],
  ["#metrics", "Metrics"],
  ["#validation", "What anticipates drawdowns"],
  ["#drawdowns", "mNAV and later drawdowns"],
  ["#cover-risk", "Reaching the cover price"],
  ["#backtest", "Forecast accuracy"],
  ["#sol-benchmark", "SOL benchmark"],
  ["#experiments", "Experiments"],
  ["#track-record", "Live track record"],
  ["#data-quality", "Data quality"],
];

const VARIANT_LABEL: Record<string, string> = {
  random_walk: "Random walk: last price, historical volatility",
  univariate: "Chronos-2, price only",
  past_cov: "Chronos-2 + past covariates (mNAV, β, volume)",
  sol_forecast: "Chronos-2 + SOL held flat",
  oracle: "Chronos-2 + the SOL path that happened",
  past_cov_onchain: "Chronos-2 + past covariates + network activity",
  oracle_onchain: "Chronos-2 + SOL path + network activity",
  oracle_onchain_known: "Chronos-2 + SOL path + the activity that happened",
  beta_line: "β line: last price + β × the SOL path",
  blend: "Average of Chronos-2 and the β line, SOL path known",
  grid: "Published stress grid, read at the SOL move that happened",
  benchmark: "β line along the SOL benchmark (AR(1), last year)",
};
/** Variants that know how SOL moved; the rest forecast without it. */
const KNOWS_SOL = new Set(["oracle", "oracle_onchain", "oracle_onchain_known", "beta_line", "blend", "grid"]);

const METRICS: [string, string, string][] = [
  ["mNAV (market cap)", "market cap ÷ (SOL held × SOL)", "What the stock market pays for the equity per dollar of SOL held. The measure that anticipated drawdowns most consistently."],
  ["mNAV (EV)", "(market cap + debt + preferred − cash) ÷ (SOL held × SOL)", "= mNAV (market cap) + net debt ÷ SOL value. Above 1 the whole company is valued above its SOL. Cash spent on SOL after the balance-sheet date is not subtracted twice."],
  ["Cover price", "(debt + preferred − cash) ÷ SOL held", "The SOL price at which the SOL held equals net debt. With locked SOL excluded it is higher."],
  ["Reached within 4 / 12 weeks", "share of past windows with a move ≥ d;  d = |ln(SOL ÷ cover)| ÷ (σ₃₀ √h)", "How often SOL has covered the distance to the cover price within h days, at today's 30-day volatility σ₃₀. Empirical, from every window since 2020."],
  ["Net debt ÷ SOL value", "(debt + preferred − cash) ÷ (SOL held × SOL)", "Above 1, selling all the SOL would not repay net debt. Equals cover price ÷ SOL."],
  ["SOL vs cost", "SOL ÷ average cost − 1", "Average cost is the filing's cost basis when it counts the SOL it covers, else the weighted price of purchases with a disclosed price (not estimated below 50% coverage)."],
  ["β60, downside β", "slope of daily stock returns on SOL returns, 60 sessions", "SOL is taken at each US close, so both returns cover the same hours. Downside β uses only days SOL fell."],
  ["R² to SOL", "corr(stock return, SOL return)², 60 sessions", "The share of the stock's daily variance that SOL explains: how much of the stock is SOL. It fell to 12% for SKYA after it sold its SOL."],
  ["β interval, shrunk β", "β ± 1.96 × OLS s.e.;  (0.25 β + s.e.²) ÷ (0.25 + s.e.²)", "The shrunk β pulls a noisy estimate toward 1 (normal prior, sd 0.5)."],
  ["EV ÷ market cap", "EV ÷ market cap", "The β the balance sheet implies if mNAV (EV) stayed constant. Far above the measured β: the market does not price the debt as fixed."],
  ["SOL per share, 3 months", "ln[(holdings ÷ shares) today ÷ 63 sessions ago]", "Negative when issuance outpaced SOL purchases. Share counts are restated across splits."],
];

const CHECK_NAME: Record<string, string> = {
  features_rows: "Metrics table is not empty",
  sol_at_latest_close: "SOL price at the latest US close",
  latest_session_is_current: "Latest session is the latest closed session",
  core_price_at_latest_session: "Share price for every core company",
  mnav_in_range: "mNAV within 0.05–20",
  ev_available: "Enterprise value available",
  unattributed_balance_changes: "Balance changes match reported transactions",
  transactions_in_latest_history: "Every stored transaction is still in CoinGecko's history",
  share_sources_agree: "SEC and Yahoo share counts agree",
  debt_tags_complete: "Latest balance sheet: every debt-like XBRL fact is counted",
  debt_tags_complete_history: "Earlier balance sheets: every debt-like XBRL fact is counted",
  manual_items_current: "Hand-entered balance-sheet items match the latest filing date",
  holdings_match_filings: "CoinGecko holdings match the latest filing",
  coingecko_mnav_reference: "CoinGecko's own m_nav (reference)",
};

const m = (v: unknown) => `$${(Number(v) / 1e6).toFixed(1)}M`;

/** One sentence per finding of a quality check, from the detail the build stored. */
function describe(name: string, detail: unknown): string[] {
  const d = detail as never;
  try {
    switch (name) {
      case "ev_available":
        return (d as string[]).map((t) => `${t}: no usable balance sheet in USD`);
      case "core_price_at_latest_session":
        return (d as string[]).map((t) => `${t}: no close for the latest session`);
      case "transactions_in_latest_history":
        return (d as [string, string, number][]).map(([e, day, b]) => `${e} ${day} (balance ${num(b)}): no longer listed upstream, still counted here`);
      case "unattributed_balance_changes":
        return (d as [string, string, number][]).map(([e, day, v]) => `${e} ${day}: balance moved ${v > 0 ? "+" : ""}${num(v)} SOL more than the reported change`);
      case "debt_tags_complete":
        return Object.entries(d as Record<string, Record<string, unknown>>).map(
          ([t, v]) =>
            `${t}, ${v.as_of}: ${Object.entries(v)
              .filter(([k]) => k !== "as_of")
              .map(([k, x]) => `${k} ${m(x)}`)
              .join(", ")} not counted in EV`,
        );
      case "debt_tags_complete_history":
        return Object.entries(d as Record<string, Record<string, Record<string, number>>>).flatMap(([t, byDate]) =>
          Object.entries(byDate).map(
            ([day, tags]) =>
              `${t}, ${day}: ${Object.entries(tags)
                .map(([k, x]) => `${k} ${m(x)}`)
                .join(", ")} not counted`,
          ),
        );
      case "manual_items_current":
        return Object.entries(d as Record<string, { entered_for: string; balance_sheet: string }>).map(
          ([t, v]) => `${t}: item entered for ${v.entered_for} carried forward to the ${v.balance_sheet} balance sheet`,
        );
      case "holdings_match_filings":
        return Object.entries(d as Record<string, [string, number, number]>).map(
          ([t, [day, filing, cg]]) => `${t}, ${day}: filing ${num(filing)} SOL, CoinGecko ${num(cg)} (the filing is used)`,
        );
      case "share_sources_agree":
        return Object.entries(d as Record<string, [string, number, number]>).map(([t, [day, sec, yf]]) => `${t}, ${day}: SEC ${num(sec)}, Yahoo ${num(yf)}`);
      case "latest_session_is_current": {
        const v = d as { published: string; latest_closed: string };
        return [`published through ${v.published}; the latest closed session is ${v.latest_closed}`];
      }
      case "mnav_in_range":
        return Object.entries(d as Record<string, number>).map(([t, v]) => `${t}: ${v}`);
      default:
        return [];
    }
  } catch {
    return [JSON.stringify(detail).slice(0, 200)];
  }
}

function tone(r: ValidationRow | undefined): ForestRow["tone"] {
  if (!r || r.rho == null) return "neutral";
  if (r.passes) return "pass";
  return r.ci_lo != null && r.ci_lo > 0 ? "fail" : "neutral";
}

const MEASURE_LABEL: Record<string, string> = {
  v1: "Composite v1",
  v2a: "Composite v2a",
  v2b: "Composite v2b",
  premium: "Premium band (mNAV EV above 1)",
  solvency: "Solvency band (cover price)",
  dilution: "Dilution band (SOL per share)",
  "market sensitivity": "Sensitivity band (shrunk β)",
  "v1 cost cushion": "Cost cushion band (v1)",
  "v1 leverage (beta)": "β band (v1)",
  "v1 mNAV gap": "|ln mNAV| band (v1)",
};
const ORDER = ["mNAV (market cap)", "mNAV (EV)", "v1", "v2a", "v2b", "premium", "solvency", "dilution", "market sensitivity", "v1 cost cushion", "v1 leverage (beta)", "v1 mNAV gap"];

function forestRows(validation: ValidationRow[], target: string): ForestRow[] {
  return ORDER.map((name) => {
    const r = validation.find((v) => v.measure === name && v.target === target);
    return {
      label: MEASURE_LABEL[name] ?? name,
      est: r?.rho ?? null,
      lo: r?.ci_lo,
      hi: r?.ci_hi,
      dots: Object.entries(r?.per_company ?? {})
        .filter((e): e is [string, number] => e[1] != null)
        .map(([label, value]) => ({ label, value })),
      tone: tone(r),
      strong: Boolean(r?.passes),
      text: r?.rho == null ? "–" : rhoText(r.rho, r.ci_lo, r.ci_hi),
    };
  });
}

function LiveScores({ rows }: { rows: ConditionalScore[] }) {
  const horizons = [...new Set(rows.map((r) => r.horizon))].sort((a, b) => a - b);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_1.6fr]">
      <table className="w-full self-start text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-muted-foreground">
            <th className="py-2 text-left font-medium">Horizon</th>
            <th className="text-right font-medium">Scored</th>
            <th className="text-right font-medium">Loss</th>
            <th className="text-right font-medium">Random walk</th>
            <th className="text-right font-medium">80% range held</th>
          </tr>
        </thead>
        <tbody>
          {horizons.map((h) => {
            const g = rows.filter((r) => r.horizon === h);
            const rw = mean(g.map((r) => r.wql_random_walk).filter((v): v is number => v != null));
            return (
              <tr key={h} className="border-b border-border/60 last:border-0">
                <td className="py-1.5">{h} sessions</td>
                <td className="text-right">{g.length}</td>
                <td className="text-right font-medium">{mean(g.map((r) => r.wql))?.toFixed(4)}</td>
                <td className="text-right text-muted-foreground">{rw?.toFixed(4) ?? "–"}</td>
                <td className="text-right">{pct(mean(g.map((r) => Number(r.covered_80))), 0, false)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="-mx-4 max-h-80 overflow-auto sm:mx-0">
        <table className="w-full min-w-[34rem] text-sm">
          <thead className="sticky top-0 bg-card">
            <tr className="border-b border-border text-xs text-muted-foreground">
              <th className="py-2 pl-4 text-left font-medium sm:pl-0">Forecast → target</th>
              <th className="text-left font-medium">Company</th>
              <th className="text-right font-medium">SOL moved</th>
              <th className="text-right font-medium">Forecast (80% range)</th>
              <th className="pr-4 text-right font-medium sm:pr-0">Outcome</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 40).map((r) => (
              <tr key={`${r.origin}-${r.ticker}-${r.horizon}`} className="border-b border-border/60 whitespace-nowrap last:border-0">
                <td className="py-1.5 pl-4 sm:pl-0">
                  {dateText(r.origin, false)} → {dateText(r.target_date, false)} <span className="text-xs text-muted-foreground">({r.horizon})</span>
                </td>
                <td>{r.ticker}</td>
                <td className="text-right">
                  {pct(Math.exp(r.sol_move) - 1)}
                  {r.extrapolated && (
                    <span className="ml-1 text-xs text-medium" title="Beyond the outermost scenario at this horizon: read by extending the outer pair">
                      ◆
                    </span>
                  )}
                </td>
                <td className="text-right text-muted-foreground">
                  {money(r.px_q50)} ({money(r.px_q10)}–{money(r.px_q90)})
                </td>
                <td className="pr-4 text-right font-medium sm:pr-0">
                  {money(r.actual_px)} <span className={r.covered_80 ? "text-low" : "text-high"}>{r.covered_80 ? "●" : "▲"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DataQuality({ build }: { build: Build }) {
  const rank = (c: Build["checks"][number]) => (c.ok ? 2 : c.severity === "info" ? 1 : 0);
  const checks = [...build.checks].filter((c) => c.name !== "coingecko_mnav_reference").sort((a, b) => rank(a) - rank(b));
  const session = Date.parse(build.finished_at);
  return (
    <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr]">
      <ul className="space-y-2 text-sm">
        {checks.map((c) => {
          const lines = c.ok ? [] : describe(c.name, c.detail);
          return (
            <li key={c.name} className="flex gap-2.5">
              <span className="mt-0.5 shrink-0">
                {c.ok ? <Chip tone="good">ok</Chip> : c.severity === "fatal" ? <Chip tone="critical">failed</Chip> : c.severity === "info" ? <Chip>note</Chip> : <Chip tone="warning">check</Chip>}
              </span>
              <div className="min-w-0">
                <div>{CHECK_NAME[c.name] ?? c.name.replaceAll("_", " ")}</div>
                {lines.length > 0 && (
                  <ul className="mt-0.5 space-y-0.5 text-xs leading-relaxed text-muted-foreground">
                    {lines.map((l) => (
                      <li key={l} className="break-words">
                        {l}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <div>
        <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Latest data per source</h3>
        <table className="mt-1 w-full text-sm">
          <tbody>
            {Object.entries(build.freshness).map(([k, v]) => {
              const age = v ? (session - Date.parse(v.length === 10 ? `${v}T21:00:00Z` : v)) / 86_400_000 : null;
              return (
                <tr key={k} className="border-b border-border/60 last:border-0">
                  <td className="py-1.5">{k.replaceAll("_", " ")}</td>
                  <td className="text-right text-muted-foreground">{v ? v.slice(0, 16).replace("T", " ") : "–"}</td>
                  <td className="w-24 text-right text-xs text-muted-foreground">{age == null ? "" : age < 1 ? `${Math.max(0, Math.round(age * 24))} h before` : `${ageText(age)} before`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-muted-foreground">Age is measured back from the build ({build.finished_at.slice(0, 16)} UTC).</p>
      </div>
    </div>
  );
}

export default async function MethodologyPage() {
  const data = await getMethodology();
  if (!data) return <NoData />;
  const { build, solModel, benchmark, backtest, validation, stats, experiments, conditional } = data;
  const adoption = stats.risk_adoption as Adoption | undefined;
  const betas = stats.beta_estimators as BetaStats | undefined;
  const costs = ((stats.cost_check as CostCheck[] | undefined) ?? []).filter((c) => c.usable);
  const cover = stats.cover_risk;
  const drawdowns = stats.mnav_drawdowns;
  const evidence = valuationEvidence(validation);
  const lead = leadValuation(validation);
  const nEff = validation.find((r) => r.measure === (lead?.measure ?? "mNAV (EV)") && r.target === "maxdd_20")?.n_eff;
  const sm = (solModel?.metrics ?? {}) as Record<string, number | Record<string, string | boolean>>;
  const choice = (sm.choice ?? {}) as Record<string, string>;
  const MODEL_LABEL: Record<string, string> = { rw: "random walk", lgbm: "LightGBM", lgbm_onchain: "LightGBM + activity" };
  const counts = build?.row_counts ?? {};
  const n = (k: string) => (counts[k] != null ? num(counts[k]) : "–");
  const passed = build?.checks.filter((c) => c.ok).length ?? 0;
  const toCheck = build?.checks.filter((c) => !c.ok && c.severity !== "info").length ?? 0;
  const notes = build?.checks.filter((c) => !c.ok && c.severity === "info").length ?? 0;

  // backtest
  const horizons = [...new Set(backtest?.rows.map((r) => r.horizon) ?? [])].sort((a, b) => a - b);
  const row = (v: string, h: number) => backtest?.rows.find((r) => r.variant === v && r.horizon === h);
  const published = row("grid", 20) ? "grid" : row("blend", 20) ? "blend" : "oracle";
  const rw20 = row("random_walk", 20)?.wql;
  const pub20 = row(published, 20);
  const gain = rw20 && pub20 ? 1 - pub20.wql / rw20 : null;
  const blind = ["univariate", "past_cov", "sol_forecast"].map((v) => row(v, 20)?.wql).filter((v): v is number => v != null);
  const variants20 = (backtest?.rows ?? []).filter((r) => r.horizon === 20).sort((a, b) => a.wql - b.wql);
  const pit = backtest?.metrics?.pit?.[published]?.["20"];
  const pitTotal = pit?.reduce((a, b) => a + b, 0) ?? 0;
  const tickers = [...new Set(backtest?.byTicker.map((r) => r.ticker) ?? [])];
  const tk = (t: string, v: string) => backtest?.byTicker.find((r) => r.ticker === t && r.variant === v);

  // cover risk figures
  const curve = cover?.curves?.["84"];
  const cal84 = cover?.calibration?.["84"];
  const cal28 = cover?.calibration?.["28"];
  const bands = drawdowns?.measures?.[lead?.measure ?? "mNAV (market cap)"] ?? [];

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight">Methodology and track record</h1>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
          Where every number comes from, how it is defined, and how far to trust it. Each measure on the dashboard is tested against what
          happened next, and the tests are published here whether or not they came out in its favor.
        </p>
        <nav aria-label="On this page" className="flex flex-wrap gap-1.5 text-xs">
          {TOC.map(([href, label]) => (
            <a key={href} href={href} className="rounded-full border border-border bg-card px-2.5 py-1 text-muted-foreground hover:border-sol hover:text-foreground">
              {label}
            </a>
          ))}
        </nav>
      </section>

      <Card
        id="pipeline"
        title="The pipeline"
        subtitle="A scheduled batch pipeline into one PostgreSQL database. Raw responses are kept, so every table downstream can be rebuilt from them."
        action={build && <span className="text-muted-foreground">build for the {dateText(build.as_of_session)} close</span>}
      >
        <Flow
          stages={[
            {
              title: "Sources",
              subtitle: "fetched on a schedule",
              lines: [
                <>CoinGecko <span className="text-muted-foreground">{n("raw.responses/coingecko")}</span></>,
                <>SEC EDGAR <span className="text-muted-foreground">{n("raw.responses/sec")}</span></>,
                <>Yahoo Finance <span className="text-muted-foreground">{n("raw.responses/yfinance")}</span></>,
                <>DefiLlama <span className="text-muted-foreground">{n("raw.responses/defillama")}</span></>,
                <>Solana RPC <span className="text-muted-foreground">{n("raw.responses/solana_rpc")}</span></>,
              ],
            },
            {
              title: "raw",
              subtitle: "each distinct response, as JSON",
              lines: [<><strong className="font-semibold">{n("raw.responses")}</strong> payloads</>, <span key="r" className="text-muted-foreground">identical responses are stored once; every request is logged</span>],
            },
            {
              title: "core",
              subtitle: "normalized, with the time the market could know each value",
              lines: [
                <>{n("core.coin_prices")} SOL and BTC prices</>,
                <>{n("core.onchain_ohlcv")} DEX candles</>,
                <>{n("core.equity_prices_daily")} share prices</>,
                <>{n("core.treasury_transactions")} treasury transactions</>,
                <>{n("core.balance_sheet")} balance sheets, {n("core.crypto_asset_facts")} crypto facts</>,
              ],
            },
            {
              title: "mart",
              subtitle: "SQL metrics, rebuilt in one transaction behind a quality gate",
              tone: "accent",
              lines: [
                <><strong className="font-semibold">{n("mart.features_daily")}</strong> company-sessions</>,
                <>{n("mart.score_validation")} validation rows</>,
                <>
                  {build?.checks.length ?? 0} checks: {passed} ok, {toCheck} to check, {notes} note{notes === 1 ? "" : "s"}
                </>,
              ],
            },
            {
              title: "ml",
              subtitle: "forecasts and scores, append-only",
              lines: [
                <>{n("ml.dat_forecasts")} scenario forecasts</>,
                <>{n("ml.backtest_metrics")} backtest rows</>,
                <>{n("ml.experiments")} experiment runs</>,
                <>{n("ml.conditional_scores")} live scores</>,
              ],
            },
            {
              title: "Dashboard",
              subtitle: "read-only role, cached 5 minutes",
              lines: [<>as of {build ? dateText(build.as_of_session) : "–"}</>, <span key="p" className="text-muted-foreground">published {build?.finished_at.slice(0, 16)} UTC</span>],
            },
          ]}
        />
        <div className="mt-4 grid gap-x-8 gap-y-2 text-xs leading-relaxed text-muted-foreground md:grid-cols-2">
          <p>
            <strong className="font-medium text-foreground">Schedule.</strong> DEX candles hourly; treasuries, SOL and stake pools twice a day; after
            each US close the equity session, SEC filings, the full build and the forecasts; the backtest weekly. A build that fails a fatal check
            is not published, so the dashboard keeps the previous one.
          </p>
          <p>
            <strong className="font-medium text-foreground">Point in time.</strong> A purchase counts from the session after its announcement; a
            filing from the session after it was filed; a quarter-end balance from the filing that reports it, not from the quarter end; a balance
            sheet as first filed. Each session&apos;s metrics use only what was public by its close, so history is not rewritten.
          </p>
        </div>
      </Card>

      <Card id="metrics" title="Metrics">
        <div className="-mx-4 overflow-x-auto sm:mx-0">
          <table className="w-full min-w-[44rem] text-sm">
            <tbody>
              {METRICS.map(([name, formula, note]) => (
                <tr key={name} className="border-b border-border/60 align-top last:border-0">
                  <td className="py-2 pl-4 pr-3 font-medium whitespace-nowrap sm:pl-0">{name}</td>
                  <td className="py-2 pr-4 font-mono text-xs leading-relaxed">{formula}</td>
                  <td className="py-2 pr-4 text-muted-foreground sm:pr-0">{note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card
        id="validation"
        title="Which measures anticipated drawdowns?"
        subtitle={`Spearman correlation of each measure with the stock's maximum drawdown over the next 20 and 60 sessions, pooled over the core companies; the bar is a moving-block bootstrap 95% interval (blocks of 20 sessions) and the open dots are the single companies. A useful risk measure sits left of zero. Windows overlap and the four companies share one SOL cycle: about ${nEff ? Math.round(nEff) : "?"} independent 20-session windows, not the row count.`}
      >
        <p className="mb-4 max-w-4xl text-sm leading-relaxed">
          Rule, fixed before testing: {adoption?.rule ?? "–"}.{" "}
          {adoption?.adopted ? <strong>Adopted: {adoption.adopted}.</strong> : <strong>No composite score passed, so the dashboard shows none.</strong>}{" "}
          {evidence.map((e) => (
            <span key={e.measure}>
              {e.measure}: {e.passes20 ? "passed" : "did not pass"} at 20 sessions ({e.agree20[0]} of {e.agree20[1]} companies) and{" "}
              {e.passes60 ? "passed" : "did not pass"} at 60 ({e.agree60[0]} of {e.agree60[1]}).{" "}
            </span>
          ))}
          The EV version adds net debt ÷ SOL value to the market-cap version, and that leverage term moved the other way in this sample (the
          solvency band): debt weighs more after SOL has already fallen. That is not evidence that debt is safe. No company in the sample
          defaulted, so the cover price is shown as a structural measure.
        </p>
        <div className="grid gap-6 xl:grid-cols-2">
          <div>
            <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Next 20 sessions</h3>
            <ForestPlot rows={forestRows(validation, "maxdd_20")} domain={[-0.8, 0.9]} axisLabel="anticipates drawdowns" width={620} labelWidth={186} textWidth={136} />
          </div>
          <div>
            <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Next 60 sessions</h3>
            <ForestPlot rows={forestRows(validation, "maxdd_60")} domain={[-0.8, 0.9]} axisLabel="anticipates drawdowns" width={620} labelWidth={186} textWidth={136} />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
          <span>
            <span className="text-sol">●</span> passes the rule
          </span>
          <span>
            <span className="text-high">●</span> significantly the wrong way
          </span>
          <span>● neither</span>
          <span>○ one company</span>
        </div>
        <details className="mt-4">
          <summary className="cursor-pointer text-xs font-medium text-sol">Numbers, including the 20-session return in excess of β × SOL</summary>
          <div className="-mx-4 mt-2 overflow-x-auto sm:mx-0">
            <table className="w-full min-w-[52rem] text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="py-2 pl-4 pr-2 text-left font-medium sm:pl-0">Measure</th>
                  <th className="px-2 text-right font-medium">Max drawdown, 20</th>
                  <th className="px-2 text-right font-medium">Companies ρ &lt; 0</th>
                  <th className="px-2 text-right font-medium">Max drawdown, 60</th>
                  <th className="px-2 text-right font-medium">Excess return, 20</th>
                  <th className="px-2 pr-4 text-right font-medium sm:pr-0">Rows</th>
                </tr>
              </thead>
              <tbody>
                {ORDER.map((name) => {
                  const g = (t: string) => validation.find((r) => r.measure === name && r.target === t);
                  const a = g("maxdd_20");
                  const signs = Object.values(a?.per_company ?? {}).filter((v): v is number => v != null);
                  return (
                    <tr key={name} className={`border-b border-border/60 last:border-0 ${a?.passes ? "font-medium" : ""}`}>
                      <td className="py-1.5 pl-4 pr-2 sm:pl-0">{MEASURE_LABEL[name] ?? name}</td>
                      <td className="px-2 text-right">{rhoText(a?.rho, a?.ci_lo, a?.ci_hi)}</td>
                      <td className="px-2 text-right text-muted-foreground">{signs.length ? `${signs.filter((v) => v < 0).length} / ${signs.length}` : "–"}</td>
                      <td className="px-2 text-right text-muted-foreground">{rhoText(g("maxdd_60")?.rho, g("maxdd_60")?.ci_lo, g("maxdd_60")?.ci_hi)}</td>
                      <td className="px-2 text-right text-muted-foreground">{rhoText(g("excess_20")?.rho, g("excess_20")?.ci_lo, g("excess_20")?.ci_hi)}</td>
                      <td className="px-2 pr-4 text-right text-muted-foreground sm:pr-0">{a?.n ?? "–"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ul className="mt-3 grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
            <li>v1: SOL vs cost 30, β 25, |ln mNAV| 15, SOL per share 15, forecast downside 15</li>
            <li>v2a: solvency 35 (cover price distance), premium 30 (ln mNAV above 1), SOL per share 20, shrunk β 15</li>
            <li>v2b: v2a plus SOL vs cost 20, counted only when the company has net debt</li>
            <li>Solvency band: net cash 0; SOL 50% above the cover price 0; at it 70; 50% below it 100</li>
          </ul>
        </details>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        {bands.length > 0 && (
          <Card
            id="drawdowns"
            title={`What followed each level of ${lead?.measure ?? "mNAV (market cap)"}`}
            subtitle="Maximum drawdown over the next 20 sessions by the mNAV on the day, pooled over the core companies. Dot: median; bar: middle half. On the right, that median and the median 20-session return in excess of β × SOL. The bands are fixed round numbers, not fitted."
          >
            <ForestPlot
              rows={bands
                .filter((b) => b.maxdd_20.p50 != null)
                .map((b) => ({
                  label: bandLabel(b),
                  note: `${b.maxdd_20.n} sessions · ${Object.keys(b.maxdd_20.by_company).join(", ")}`,
                  est: b.maxdd_20.p50,
                  lo: b.maxdd_20.p25,
                  hi: b.maxdd_20.p75,
                  tone: "pass" as const,
                  text: `${pct(b.maxdd_20.p50)} · vs β×SOL ${pct(b.excess_20_p50)}`,
                }))}
              domain={[-0.8, 0]}
              format={(v) => `${Math.round(v * 100)}%`}
              axisLabel="deeper drawdown"
              width={600}
              labelWidth={150}
              textWidth={176}
            />
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              Below about 0.75× the later drawdowns were similar; above it they deepened step by step, and the stock fell behind what its β to
              SOL implies, so this is more than SOL falling. The validation above gives the sign of the relation; this gives its size. The sample is one SOL decline, in which even the lowest band lost a fifth within 20 sessions at the
              median, and each band holds only a handful of non-overlapping windows (sessions ÷ 20).
            </p>
          </Card>
        )}
        {cover && curve && (
          <Card
            id="cover-risk"
            title="How often has SOL covered the distance to a cover price?"
            subtitle={`Share of all 84-day windows since ${cover.history?.from.slice(0, 4)} in which SOL moved at least d of its own volatility units, d = |ln(SOL ÷ cover)| ÷ (σ₃₀ √84). Today σ₃₀ = ${pct(cover.sigma_daily ?? null, 1, false)} a day.`}
          >
            <XYChart
              series={[
                { name: "SOL fell at least this far", color: "--high", points: curve.d.map((d, i) => [d, curve.down[i]]) },
                { name: "SOL rose at least this far", color: "--low", points: curve.d.map((d, i) => [d, curve.up[i]]) },
                { name: "Gaussian random walk: 2Φ(−d)", color: "--muted-foreground", points: curve.d.map((d, i) => [d, curve.gaussian[i]]), dashed: true },
              ]}
              marks={cover.companies
                .filter((c) => c.cover["84"].p != null && c.cover["84"].d <= 4)
                .map((c) => ({ x: c.cover["84"].d, y: c.cover["84"].p as number, label: `${c.ticker} ${pct(c.cover["84"].p, 0, false)}`, color: c.cover.direction === "recover" ? "--low" : "--high" }))}
              xLabel="distance d, in units of σ₃₀ √84"
              yMax={1}
              width={600}
              height={250}
            />
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              A company above its cover price sits on the red curve (SOL falling to it), one below on the green curve (SOL climbing back). Far from
              the price SOL has moved several times more often than a Gaussian walk would: fat tails and volatility that clusters.
              {cal84?.brier_empirical != null && cal28?.brier_empirical != null && (
                <>
                  {" "}
                  Checked out of sample (each week since {(cover.history?.from ? Number(cover.history.from.slice(0, 4)) + 2 : "") || "2022"}, barriers 10–50% below, using
                  only windows already finished): Brier score {cal28.brier_empirical.toFixed(3)} at 28 days and {cal84.brier_empirical.toFixed(3)} at 84,
                  against {cal28.brier_base_rate?.toFixed(3)} and {cal84.brier_base_rate?.toFixed(3)} for the base rate.
                </>
              )}
            </p>
            {cal28?.bins && (
              <details className="mt-2">
                <summary className="cursor-pointer text-xs font-medium text-sol">Reliability table</summary>
                <table className="mt-2 w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="py-1.5 text-left font-medium">Predicted (28 days)</th>
                      <th className="text-right font-medium">Cases</th>
                      <th className="text-right font-medium">Mean predicted</th>
                      <th className="text-right font-medium">Happened</th>
                      <th className="text-right font-medium">Gaussian said</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cal28.bins.map((b) => (
                      <tr key={b.lo} className="border-b border-border/60 last:border-0">
                        <td className="py-1">
                          {pct(b.lo, 0, false)}–{pct(b.hi, 0, false)}
                        </td>
                        <td className="text-right text-muted-foreground">{b.n}</td>
                        <td className="text-right">{pct(b.predicted, 0, false)}</td>
                        <td className="text-right font-medium">{pct(b.realized, 0, false)}</td>
                        <td className="text-right text-muted-foreground">{pct(b.gaussian, 0, false)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-1 text-xs text-muted-foreground">
                  {cal28.n} barrier-days, about {Math.round(cal28.n_eff ?? 0)} non-overlapping windows. The rarest bucket is still under-predicted;
                  only the downward direction is checked.
                </p>
              </details>
            )}
          </Card>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {betas && (
          <Card title="Which β to trust" subtitle={`Mean absolute error against the β realized over the next ${betas.horizon} sessions (overlapping windows).`}>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="py-2 text-left font-medium">Estimator</th>
                  <th className="text-right font-medium">All</th>
                  {Object.keys(betas.per_company).map((t) => (
                    <th key={t} className="text-right font-medium">
                      {t}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["beta_60", "β60 as measured"],
                    ["beta_60_shrunk", "β60 shrunk toward 1"],
                    ["one", "β = 1"],
                  ] as const
                ).map(([k, label]) => (
                  <tr key={k} className="border-b border-border/60 last:border-0">
                    <td className="py-1.5">{label}</td>
                    <td className="text-right font-medium">{betas.mae[k]?.toFixed(3) ?? "–"}</td>
                    {Object.values(betas.per_company).map((pc, i) => (
                      <td key={i} className="text-right text-muted-foreground">
                        {pc[k]?.toFixed(3) ?? "–"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {betas.mae.one < betas.mae.beta_60
                ? "A constant β of 1 predicts next quarter's β better than the measured one: day-to-day β is mostly noise."
                : "The measured β predicts next quarter's β better than a constant 1."}{" "}
              The company pages show β with its interval for that reason, and the β line in the forecasts uses the shrunk β.
            </p>
          </Card>
        )}
        {costs.length > 0 && (
          <Card title="Cost basis from filings" subtitle="Quarter ends where a filing reports the cost of a counted number of SOL, against the weighted average of priced purchases up to that date.">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="py-2 text-left font-medium">Company</th>
                  <th className="text-left font-medium">Quarter end</th>
                  <th className="text-right font-medium">Filing</th>
                  <th className="text-right font-medium">Purchases</th>
                  <th className="text-right font-medium">Priced share</th>
                </tr>
              </thead>
              <tbody>
                {costs.map((c) => (
                  <tr key={`${c.ticker}-${c.period_end}`} className="border-b border-border/60 last:border-0">
                    <td className="py-1.5">{c.ticker}</td>
                    <td>{c.period_end}</td>
                    <td className="text-right">
                      {usd(c.filing_cost_per_sol, 2)}
                      {c.source === "manual" && <span className="ml-1 text-xs text-muted-foreground">text</span>}
                    </td>
                    <td className="text-right text-muted-foreground">{c.tx_cost_per_sol == null ? "–" : usd(c.tx_cost_per_sol, 2)}</td>
                    <td className="text-right text-muted-foreground">{c.tx_coverage == null ? "–" : `${Math.round(c.tx_coverage * 100)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              FWDI and DFDV do not count their SOL in every filing, and their reported fair value has covered as little as 40–60% of the SOL
              CoinGecko counts (the rest is likely held as LSTs), so their cost stays transaction-based.
            </p>
          </Card>
        )}
      </div>

      {backtest && (
        <Card
          id="backtest"
          title="How accurate are the share-price forecasts?"
          subtitle={`${(backtest.config.origins as string[] | undefined)?.length ?? "?"} weekly forecast origins for the four core companies, each seeing only data up to its own close. Loss is the mean pinball loss over 7 quantiles of the log price at 20 sessions (lower is better); run ${backtest.created_at.slice(0, 10)}.`}
        >
          {gain != null && (
            <p className="mb-4 max-w-4xl text-sm leading-relaxed">
              Given how SOL moved, the forecast is <strong>{(gain * 100).toFixed(0)}% more accurate</strong> than a random walk at 20 sessions.
              {blind.length > 0 && rw20 && (
                <> Without knowing SOL it is no better ({blind.every((v) => v >= rw20) ? "every such variant is behind the random walk" : "see the bars"}), </>
              )}
              which is why the dashboard shows forecasts per SOL scenario and never a single price target.
              {row("grid", 20) && row("blend", 20) && (
                <>
                  {" "}
                  The first bar is what the Stress page publishes: straight SOL paths, read at the move that happened. It scores{" "}
                  {(row("grid", 20) as { wql: number }).wql.toFixed(4)} against {(row("blend", 20) as { wql: number }).wql.toFixed(4)} when the model is
                  given SOL&apos;s actual day-by-day path, so drawing the path as a straight line costs nothing measurable.
                </>
              )}
            </p>
          )}
          <BarRows
            rows={variants20.map((r) => ({
              label: VARIANT_LABEL[r.variant] ?? r.variant,
              value: r.wql,
              text: r.wql.toFixed(4),
              note: `80% range held ${Math.round(r.coverage_80 * 100)}%${KNOWS_SOL.has(r.variant) ? "" : " · SOL unknown"}`,
              strong: r.variant === published,
              tone: r.variant === published ? "accent" : "muted",
            }))}
            reference={rw20 ? { value: rw20, label: "random walk" } : undefined}
            labelWidth={356}
            width={900}
          />
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            {pit && backtest.metrics?.pit_expected && (
              <div>
                <h3 className="text-sm font-semibold">Are the ranges the right width?</h3>
                <p className="mt-1 mb-2 text-xs leading-relaxed text-muted-foreground">
                  Where the {pitTotal} outcomes fell among the seven forecast quantiles of the published variant at 20 sessions. Calibrated forecasts
                  put 5, 5, 15, 25, 25, 15, 5 and 5% in the eight intervals.
                </p>
                <ShareBars
                  labels={["< 5%", "5–10", "10–25", "25–50", "50–75", "75–90", "90–95", "> 95%"]}
                  observed={pit.map((c) => c / pitTotal)}
                  expected={backtest.metrics.pit_expected}
                />
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  The 80% range held the outcome {Math.round((pub20?.coverage_80 ?? 0) * 100)}% of the time against a nominal 80%. The outcomes
                  come from overlapping windows of four stocks that move together, so differences of a few points from the expected shares are
                  within noise; the ranges are not rescaled.
                </p>
              </div>
            )}
            {tickers.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold">By company</h3>
                <p className="mt-1 mb-2 text-xs leading-relaxed text-muted-foreground">20 sessions, the published variant against a random walk.</p>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="py-2 text-left font-medium">Company</th>
                      <th className="text-right font-medium">Loss</th>
                      <th className="text-right font-medium">Random walk</th>
                      <th className="text-right font-medium">Change</th>
                      <th className="text-right font-medium">80% range held</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tickers.map((t) => {
                      const a = tk(t, published);
                      const b = tk(t, "random_walk");
                      return (
                        <tr key={t} className="border-b border-border/60 last:border-0">
                          <td className="py-1.5">
                            <Link href={`/company/${t}#scenarios`} className="font-medium hover:underline">
                              {t}
                            </Link>
                          </td>
                          <td className="text-right font-medium">{a?.wql.toFixed(4) ?? "–"}</td>
                          <td className="text-right text-muted-foreground">{b?.wql.toFixed(4) ?? "–"}</td>
                          <td className="text-right">{a && b ? pct(a.wql / b.wql - 1) : "–"}</td>
                          <td className="text-right">{a ? `${Math.round(a.coverage_80 * 100)}%` : "–"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {backtest.metrics?.grid_outside && (
                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                    The stress grid spans ±40% at 20 sessions and proportionally less before. SOL moved beyond it in{" "}
                    {Object.entries(backtest.metrics.grid_outside)
                      .map(([h, v]) => `${Math.round(v * 100)}% of cases at ${h} sessions`)
                      .join(", ")}
                    ; those are read by extending the outer pair of scenarios.
                  </p>
                )}
              </div>
            )}
          </div>
          <details className="mt-4">
            <summary className="cursor-pointer text-xs font-medium text-sol">Every variant at 5, 10 and 20 sessions</summary>
            <div className="-mx-4 mt-2 overflow-x-auto sm:mx-0">
              <table className="w-full min-w-[44rem] text-sm">
                <thead>
                  <tr className="border-b border-border text-xs text-muted-foreground">
                    <th className="py-2 pl-4 pr-2 text-left font-medium sm:pl-0">Variant</th>
                    {horizons.map((h) => (
                      <th key={h} className="px-2 text-right font-medium">
                        {h} sessions
                        <div className="font-normal">loss · 80% held</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {variants20.map(({ variant }) => (
                    <tr key={variant} className={`border-b border-border/60 last:border-0 ${variant === published ? "font-medium" : ""}`}>
                      <td className="py-1.5 pl-4 pr-2 sm:pl-0">{VARIANT_LABEL[variant] ?? variant}</td>
                      {horizons.map((h) => {
                        const r = row(variant, h);
                        return (
                          <td key={h} className="px-2 text-right">
                            {r ? (
                              <>
                                {r.wql.toFixed(4)} <span className="text-muted-foreground">· {Math.round(r.coverage_80 * 100)}%</span>
                              </>
                            ) : (
                              "–"
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </Card>
      )}

      {benchmark && (
        <Card
          id="sol-benchmark"
          title="The SOL benchmark: what “if SOL keeps going as it has” means"
          subtitle={`An AR(1) of the daily SOL log return on the previous day's, r = c + φ·r₋₁, fitted by OLS on the last ${benchmark.metrics.window} daily returns and iterated 20 sessions (${benchmark.metrics.horizon_days} days) ahead. Origin ${benchmark.origin}; stored as ${benchmark.model_ver}.`}
        >
          <div className="grid gap-6 lg:grid-cols-[minmax(0,34rem)_1fr]">
            <table className="w-full self-start text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="py-2 text-left font-medium">Fitted on</th>
                  <th className="text-right font-medium">Returns</th>
                  <th className="text-right font-medium">φ (95%)</th>
                  <th className="text-right font-medium">Daily drift c</th>
                  <th className="text-right font-medium">SOL in 20 sessions</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(benchmark.metrics.windows).map(([w, f]) => (
                  <tr key={w} className={`border-b border-border/60 last:border-0 ${Number(w) === benchmark.metrics.window ? "font-medium" : ""}`}>
                    <td className="py-1.5">
                      {w === "all" ? "since 2020" : w === "365" ? "last year (published)" : `last ${Number(w) / 365} years`}
                      <div className="text-xs font-normal text-muted-foreground">from {dateText(f.from)}</div>
                    </td>
                    <td className="text-right tabular-nums">{num(f.n)}</td>
                    <td className="text-right tabular-nums">
                      {f.phi >= 0 ? "+" : "−"}
                      {Math.abs(f.phi).toFixed(3)} <span className="text-xs text-muted-foreground">±{(1.96 * f.phi_se).toFixed(3)}</span>
                    </td>
                    <td className="text-right tabular-nums">{pct(f.c, 2)}</td>
                    <td className="text-right tabular-nums">{pct(f.move, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="space-y-2 text-sm leading-relaxed text-muted-foreground">
              <p>
                φ is close to zero in every window: yesterday&apos;s move says almost nothing about today&apos;s, so the benchmark is in effect the
                window&apos;s average drift carried forward. The window alone can flip its sign, which is why the dashboard names it a benchmark, draws
                SOL ±20% beside it, and never calls it a forecast of SOL.
              </p>
              <p>
                It is kept because it states an assumption the reader can check, and because the step that follows it is the one the tests support:
                given SOL&apos;s path, the β line had the lowest 20-session error in the backtest. The backtest scores the benchmark itself as the
                &ldquo;{VARIANT_LABEL.benchmark}&rdquo; variant, and every published benchmark path is scored once its target session closes.
              </p>
            </div>
          </div>
        </Card>
      )}

      {solModel && (
        <Card
          id="sol-model"
          title="Why the SOL scenarios are not a forecast"
          subtitle={`LightGBM quantile models of SOL (market features, with and without Solana network activity) are cross-validated against a random walk on ${String(sm.folds ?? "?")} expanding windows; each quantile uses whichever wins. Origin ${solModel.origin}.`}
        >
          <div className="grid gap-6 lg:grid-cols-[minmax(0,32rem)_1fr]">
            <table className="w-full self-start text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="py-2 text-left font-medium">Quantile</th>
                  <th className="text-right font-medium">LightGBM</th>
                  <th className="text-right font-medium">+ activity</th>
                  <th className="text-right font-medium">Random walk</th>
                  <th className="text-right font-medium">Used</th>
                </tr>
              </thead>
              <tbody>
                {["0.1", "0.5", "0.9"].map((a) => (
                  <tr key={a} className="border-b border-border/60 last:border-0">
                    <td className="py-1.5">q{Number(a) * 100}</td>
                    <td className="text-right">{Number(sm[`lgbm_${a}`]).toFixed(4)}</td>
                    <td className="text-right">{sm[`lgbm_onchain_${a}`] == null ? "–" : Number(sm[`lgbm_onchain_${a}`]).toFixed(4)}</td>
                    <td className="text-right">{Number(sm[`rw_${a}`]).toFixed(4)}</td>
                    <td className="text-right font-medium">
                      {choice[a] ? (MODEL_LABEL[choice[a]] ?? choice[a]) : (sm.use_lgbm as Record<string, boolean> | undefined)?.[a] ? "LightGBM" : "random walk"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Pinball loss of the SOL log return, lower is better. {Object.values(choice).every((c) => c === "rw") ? "The random walk won every quantile, so" : "Where the random walk won,"}{" "}
              these paths are simply ±1.28 σ₃₀ √days around today&apos;s price, and the dashboard draws the stated benchmark path above instead. Network
              activity (DEX volume momentum, 30-day changes of stablecoin supply and of TVL in SOL, from the previous complete UTC day) narrows the
              gap without closing it.
            </p>
          </div>
        </Card>
      )}

      {(experiments.sol || experiments.dat) && (
        <Card
          id="experiments"
          title="Experiments: which covariates, in which form, which target"
          subtitle="Each variant is scored the same way as production. Nothing changes in production unless a variant wins by more than the noise."
        >
          {experiments.dat && (
            <div className="mb-6">
              <h3 className="text-sm font-semibold">Share-price model against the published average, 20 sessions</h3>
              <p className="mt-1 mb-2 text-xs leading-relaxed text-muted-foreground">
                Difference in loss from the published average of Chronos-2 and the β line (left of zero is better), with a block-bootstrap 95%
                interval over forecast origins. Colored only where the interval excludes zero.
              </p>
              <ForestPlot
                rows={experiments.dat.arms
                  .filter((a) => a.horizon === 20 && !a.arm.endsWith("(production)") && a.vs_production != null)
                  .sort((a, b) => (a.vs_production as number) - (b.vs_production as number))
                  .filter((a, i, all) => i < 6 || i >= all.length - 4 || ["price", "β line", "random walk (SOL unknown)"].includes(a.arm))
                  .map((a) => ({
                    label: a.arm === "price" ? "Chronos-2 alone" : a.arm.replace(/^[a-z]/, (c) => c.toUpperCase()),
                    est: a.vs_production,
                    lo: a.ci_lo,
                    hi: a.ci_hi,
                    tone: a.ci_hi != null && a.ci_hi < 0 ? ("pass" as const) : a.ci_lo != null && a.ci_lo > 0 ? ("fail" as const) : ("neutral" as const),
                    text: `${a.wql.toFixed(4)}`,
                  }))}
                format={(v) => (v === 0 ? "0" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(3)}`)}
                axisLabel="better than published"
                width={900}
                labelWidth={300}
                textWidth={70}
              />
              <p className="mt-1 text-xs text-muted-foreground">The six best, the four worst and the reference models; right-hand figure is the loss. All of them are in the table below.</p>
            </div>
          )}
          <ExperimentTables experiments={experiments} />
        </Card>
      )}

      <Card
        id="track-record"
        title="Live track record"
        subtitle="Forecasts are stored before the outcome and never edited. Once a target session closes, the published stress grid is read at the SOL move that actually happened (linear in the log move between the two nearest scenarios) and scored against the close."
      >
        {conditional.length > 0 ? (
          <LiveScores rows={conditional} />
        ) : (
          <p className="text-sm">
            {data.forecastCount} forecast origin{data.forecastCount === 1 ? "" : "s"} published. None scored yet: the first targets are still in the
            future.
          </p>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          {data.forecastCount} forecast origin{data.forecastCount === 1 ? "" : "s"} published so far. ● the 80% range held the outcome · ▲ it did not · ◆ SOL
          moved beyond the scenarios at that horizon.
        </p>
      </Card>

      {build && (
        <Card
          id="data-quality"
          title="Data quality"
          subtitle={`Checks run inside every build, for the ${dateText(build.as_of_session)} session. A failed fatal check stops the build from being published; the rest are shown here with what they found.`}
        >
          <DataQuality build={build} />
        </Card>
      )}
    </div>
  );
}
