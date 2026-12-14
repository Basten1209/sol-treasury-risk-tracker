import "server-only";
import { cacheLife } from "next/cache";
import { hasDatabase, query } from "./db";
import type { BenchmarkFit, CompanyOutlook, Outlook, OutlookPoint, Scenario } from "./outlook";

// Every reader is cached ("use cache") because mart tables change only when a
// pipeline build is published. Numbers are cast to float8 and dates to text in
// SQL so the cached values are plain JSON.

export type Flags = Record<string, unknown>;

export type Build = {
  as_of_session: string;
  finished_at: string;
  checks: { name: string; severity: string; ok: boolean; detail: unknown }[];
  freshness: Record<string, string | null>;
  /** rows per table at this build (raw, core, mart, ml), and raw responses per source */
  row_counts: Record<string, number> | null;
  /** composite risk score adopted by validation; null = none passed, show components only */
  risk_version: string | null;
};

export type CompanyRow = {
  ticker: string;
  cg_symbol: string;
  name: string;
  cohort: "core" | "case" | "display" | "optional";
  session_date: string;
  close: number | null;
  holdings: number | null;
  nav: number | null;
  market_cap: number | null;
  ev: number | null;
  mnav: number | null;
  mnav_mcap: number | null;
  avg_cost: number | null;
  cost_source: string | null;
  cost_cushion: number | null;
  unrealized_pct: number | null;
  beta_60: number | null;
  beta_60_se: number | null;
  beta_60_shrunk: number | null;
  downside_beta_60: number | null;
  /** correlation of daily returns with SOL over 60 sessions; its square is the share of variance SOL explains */
  corr_60: number | null;
  sps_change_63: number | null;
  sol: number | null;
  net_claims: number | null;
  ltv: number | null;
  cover_px: number | null;
  cover_margin: number | null;
  cover_px_liquid: number | null;
  locked_share: number | null;
  equity_elasticity: number | null;
  holdings_source: string | null;
  holdings_as_of: string | null;
  cost_as_of: string | null;
  bs_as_of: string | null;
  shares_as_of: string | null;
  flags: Flags;
  /** adopted composite score (ops.builds.risk_version), null when none passed validation */
  risk_score: number | null;
  score_solvency: number | null;
  score_premium: number | null;
  score_dilution: number | null;
  score_sensitivity: number | null;
};

export type HolderRow = {
  cg_symbol: string;
  name: string;
  country: string | null;
  total_holdings: number;
  total_current_value_usd: number | null;
  total_entry_value_usd: number | null;
};

/** One price level SOL may reach: the distance in volatility units and how often SOL has covered it. */
export type CoverLevel = {
  price: number;
  /** fall = SOL is above the level; recover = SOL is already below it */
  direction: "fall" | "recover";
  log_distance: number;
} & Record<"28" | "84", { d: number; p: number | null; p_gaussian: number | null }>;

export type ReliabilityBin = { lo: number; hi: number; n: number; predicted: number; gaussian: number; realized: number };

export type CoverRisk = {
  as_of?: string;
  sigma_daily?: number;
  vol_window: number;
  horizons: number[];
  history?: { from: string; to: string; windows: Record<string, number> };
  companies: { ticker: string; sol: number; cover: CoverLevel; cover_liquid?: CoverLevel }[];
  curves: Record<string, { d: number[]; down: number[]; up: number[]; gaussian: number[] }>;
  /** how often SOL ended a window of `horizon_days` at least as far from its start as each stress scenario */
  scenarios?: { horizon_days: number; moves: { move: number; p_beyond: number }[] };
  calibration?: Record<
    string,
    { n: number; n_days?: number; n_eff?: number; base_rate?: number; brier_empirical?: number; brier_gaussian?: number; brier_base_rate?: number; bins?: ReliabilityBin[] }
  >;
};

export type BandStats = { n: number; n_eff: number; p25: number | null; p50: number | null; p75: number | null; by_company: Record<string, number> };
export type DrawdownBand = { lo: number; hi: number | null; maxdd_20: BandStats; maxdd_60: BandStats; excess_20_p50: number | null };
export type MnavDrawdowns = { levels: number[]; measures: Record<string, DrawdownBand[]> };

/** Analyses stored by `datrisk build` that are not per company and session. */
export type AnalysisStats = {
  cover_risk?: CoverRisk;
  mnav_drawdowns?: MnavDrawdowns;
  [name: string]: unknown;
};

export type Overview = {
  stats: AnalysisStats;
  build: Build | null;
  companies: CompanyRow[];
  closes: [string, number][];
  sparklines: Record<string, [string, number | null][]>;
  holders: HolderRow[];
  holdersFetchedAt: string | null;
  validation: ValidationRow[];
};

const COMPANY_COLUMNS = `
  c.ticker, c.name, c.cohort, c.cg_symbol, f.session_date::text AS session_date,
  f.close::float8 AS close, f.holdings::float8 AS holdings, f.nav::float8 AS nav,
  f.market_cap::float8 AS market_cap, f.ev::float8 AS ev, f.mnav::float8 AS mnav,
  f.mnav_mcap::float8 AS mnav_mcap, f.avg_cost::float8 AS avg_cost, f.cost_source,
  f.cost_cushion::float8 AS cost_cushion, f.unrealized_pct::float8 AS unrealized_pct,
  f.beta_60, f.beta_60_se, f.beta_60_shrunk, f.downside_beta_60, f.corr_60, f.sps_change_63,
  f.sol_usclose::float8 AS sol, f.net_claims::float8 AS net_claims, f.ltv, f.cover_px::float8 AS cover_px,
  f.cover_margin, f.cover_px_liquid::float8 AS cover_px_liquid, f.locked_share, f.equity_elasticity,
  f.holdings_source, f.holdings_as_of::text AS holdings_as_of, f.cost_as_of::text AS cost_as_of,
  f.bs_as_of::text AS bs_as_of, f.shares_as_of::text AS shares_as_of, f.flags,
  ra.risk_score, r.score_solvency, r.score_premium, r.score_dilution, r.score_sensitivity`;

// Components always come from weights v2a; the composite only from the version validation adopted.
const COMPANY_FROM = `
  FROM mart.features_daily f JOIN core.companies c USING (entity_id)
  LEFT JOIN mart.risk_daily r
    ON r.entity_id = f.entity_id AND r.session_date = f.session_date AND r.weights_version = 'v2a'
  LEFT JOIN mart.risk_daily ra
    ON ra.entity_id = f.entity_id AND ra.session_date = f.session_date
   AND ra.weights_version = (SELECT risk_version FROM ops.builds WHERE status = 'published'
                             ORDER BY finished_at DESC LIMIT 1)`;

async function latestBuild(): Promise<Build | null> {
  const rows = await query<Build>(
    `SELECT as_of_session::text AS as_of_session, finished_at::text AS finished_at, checks, freshness, row_counts,
            risk_version
     FROM ops.builds WHERE status = 'published' ORDER BY finished_at DESC LIMIT 1`,
  );
  return rows[0] ?? null;
}

export type ValidationRow = {
  measure: string;
  kind: "score" | "component" | "baseline";
  target: string;
  n: number;
  n_eff: number | null;
  rho: number | null;
  ci_lo: number | null;
  ci_hi: number | null;
  per_company: Record<string, number | null>;
  loco: Record<string, number>;
  passes: boolean;
};

async function validationRows(): Promise<ValidationRow[]> {
  return query<ValidationRow>(
    `SELECT measure, kind, target, n, n_eff, rho, ci_lo, ci_hi, per_company, loco, passes
     FROM mart.score_validation ORDER BY kind DESC, measure, target`,
  );
}

async function analysisStats(): Promise<AnalysisStats> {
  const rows = await query<{ name: string; stats: unknown }>("SELECT name, stats FROM mart.analysis_stats");
  return Object.fromEntries(rows.map((r) => [r.name, r.stats]));
}

export async function getOverview(): Promise<Overview | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [stats, build, companies, spark, holders, validation, closes] = await Promise.all([
    analysisStats(),
    latestBuild(),
    query<CompanyRow>(
      `SELECT ${COMPANY_COLUMNS} ${COMPANY_FROM}
       WHERE f.session_date = (SELECT max(session_date) FROM mart.features_daily)
       ORDER BY f.nav DESC NULLS LAST, c.ticker`,
    ),
    query<{ ticker: string; points: [string, number | null][] }>(
      `SELECT c.ticker,
              json_agg(json_build_array(f.session_date::text, round(f.mnav_mcap, 3)::float8)
                       ORDER BY f.session_date) AS points
       FROM mart.features_daily f JOIN core.companies c USING (entity_id)
       WHERE f.session_date > (SELECT max(session_date) FROM mart.features_daily) - 182
       GROUP BY c.ticker`,
    ),
    query<HolderRow & { fetched_at: string }>(
      `SELECT cg_symbol, name, country, total_holdings::float8 AS total_holdings,
              total_current_value_usd::float8 AS total_current_value_usd,
              total_entry_value_usd::float8 AS total_entry_value_usd, fetched_at::text AS fetched_at
       FROM core.treasury_company_snapshots
       WHERE coin_id = 'solana'
         AND fetched_at = (SELECT max(fetched_at) FROM core.treasury_company_snapshots WHERE coin_id = 'solana')
       ORDER BY total_holdings DESC`,
    ),
    validationRows(),
    // The market chart is available even before the first forecast is published.
    query<{ t: string; sol: number }>(
      `SELECT session_date::text AS t, max(sol_usclose)::float8 AS sol
       FROM mart.features_daily WHERE sol_usclose IS NOT NULL
       GROUP BY session_date ORDER BY session_date DESC LIMIT 253`,
    ),
  ]);
  return {
    closes: closes.reverse().map(({ t, sol }) => [t, sol]),
    stats,
    build,
    companies,
    sparklines: Object.fromEntries(spark.map((s) => [s.ticker, s.points])),
    holders,
    holdersFetchedAt: holders[0]?.fetched_at ?? null,
    validation,
  };
}

export async function getTickers(): Promise<string[]> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return [];
  const rows = await query<{ ticker: string }>("SELECT ticker FROM core.companies ORDER BY ticker");
  return rows.map((r) => r.ticker);
}

export type SeriesPoint = {
  t: string;
  close: number | null;
  nav_ps: number | null;
  ev_ps: number | null;
  mnav: number | null;
  mnav_mcap: number | null;
  holdings: number | null;
  sol: number | null;
  avg_cost: number | null;
  beta_60: number | null;
  beta_lo: number | null;
  beta_hi: number | null;
  equity_elasticity: number | null;
  cover_px: number | null;
};

export type Transaction = {
  tx_date: string;
  type: "buy" | "sell";
  holding_net_change: number;
  holding_balance: number;
  value_usd: number | null;
  avg_entry_usd: number | null;
  source_url: string | null;
  announced_date: string | null;
  announced_date_source: string | null;
  /** UTC date the pipeline first saw the transaction in CoinGecko's history (null before migration 010) */
  first_seen: string | null;
  unattributed_change: number | null;
};

export type CompanyDetail = {
  info: {
    ticker: string;
    name: string;
    cohort: CompanyRow["cohort"];
    cik: string | null;
    exchange: string | null;
    country: string | null;
    pivot_date: string;
    xstock_symbol: string | null;
    lst_symbol: string | null;
  };
  latest: CompanyRow & {
    shares: number | null;
    shares_source: string | null;
    debt: number | null;
    preferred: number | null;
    cash: number | null;
  };
  series: SeriesPoint[];
  transactions: Transaction[];
  build: Build | null;
  validation: ValidationRow[];
  filings: CryptoQuarter[];
  stats: AnalysisStats;
};

export type CryptoQuarter = {
  period_end: string;
  filed_at: string;
  source_url: string | null;
  cost_per_sol: number | null;
  cost_usable: boolean;
  cost_source: string | null;
  sol_units: number | null;
  units_source: string;
  cg_holdings: number | null;
  locked_share: number | null;
};

export async function getCompany(ticker: string): Promise<CompanyDetail | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [info] = await query<CompanyDetail["info"]>(
    `SELECT ticker, name, cohort, cik, exchange, country, pivot_date::text AS pivot_date,
            config->'xstock'->>'symbol' AS xstock_symbol, config->'lst'->>'symbol' AS lst_symbol
     FROM core.companies WHERE ticker = $1`,
    [ticker],
  );
  if (!info) return null;
  const [latestRows, series, transactions, build, validation, filings, stats] = await Promise.all([
    query<CompanyDetail["latest"]>(
      `SELECT ${COMPANY_COLUMNS}, f.shares::float8 AS shares, f.shares_source,
              f.debt::float8 AS debt, f.preferred::float8 AS preferred, f.cash::float8 AS cash
       ${COMPANY_FROM}
       WHERE c.ticker = $1 ORDER BY f.session_date DESC LIMIT 1`,
      [ticker],
    ),
    query<SeriesPoint>(
      `SELECT f.session_date::text AS t, f.close::float8 AS close,
              -- per-share values only where the share count is trusted (market cap present)
              CASE WHEN f.market_cap IS NOT NULL THEN (f.nav / NULLIF(f.shares, 0))::float8 END AS nav_ps,
              -- a negative EV (cash above market cap plus debt) has no per-share reading
              CASE WHEN f.market_cap IS NOT NULL AND f.ev > 0 THEN (f.ev / NULLIF(f.shares, 0))::float8 END AS ev_ps,
              -- same 0.05-20 range as mNAV (EV): the first weeks after a tiny initial purchase are off the scale
              f.mnav::float8 AS mnav, CASE WHEN f.mnav_mcap BETWEEN 0.05 AND 20 THEN f.mnav_mcap::float8 END AS mnav_mcap,
              f.holdings::float8 AS holdings, f.sol_usclose::float8 AS sol, f.avg_cost::float8 AS avg_cost, f.beta_60,
              f.beta_60 - 1.96 * f.beta_60_se AS beta_lo, f.beta_60 + 1.96 * f.beta_60_se AS beta_hi,
              f.equity_elasticity,
              CASE WHEN f.cover_px > 0 THEN f.cover_px::float8 END AS cover_px
       FROM mart.features_daily f JOIN core.companies c USING (entity_id)
       WHERE c.ticker = $1 ORDER BY f.session_date`,
      [ticker],
    ),
    query<Transaction>(
      `SELECT t.tx_date::text AS tx_date, t.type, t.holding_net_change::float8 AS holding_net_change,
              t.holding_balance::float8 AS holding_balance, t.value_usd::float8 AS value_usd,
              t.avg_entry_usd::float8 AS avg_entry_usd, t.source_url, t.announced_date::text AS announced_date,
              t.announced_date_source, t.unattributed_change::float8 AS unattributed_change,
              (to_jsonb(t)->>'first_seen_at')::timestamptz::date::text AS first_seen
       FROM core.treasury_transactions t JOIN core.companies c USING (entity_id)
       WHERE c.ticker = $1 ORDER BY t.tx_date DESC, t.holding_balance DESC`,
      [ticker],
    ),
    latestBuild(),
    validationRows(),
    query<CryptoQuarter>(
      `SELECT period_end::text AS period_end, filed_at::text AS filed_at, source_url, cost_per_sol::float8 AS cost_per_sol,
              cost_usable, cost_source, sol_units::float8 AS sol_units, units_source, cg_holdings::float8 AS cg_holdings,
              locked_share
       FROM mart.crypto_quarters WHERE ticker = $1 AND (cost_per_sol IS NOT NULL OR units_source = 'xbrl'
                                                       OR locked_share IS NOT NULL)
       ORDER BY period_end DESC`,
      [ticker],
    ),
    analysisStats(),
  ]);
  return { info, latest: latestRows[0], series, transactions, build, validation, filings, stats };
}

// ------------------------------------------------------------------ forecasts

export type StressCell = {
  ticker: string;
  scenario: string;
  close: number;
  sol_origin: number;
  cover_px: number | null;
  sol_price: number;
  px_q10: number;
  px_q50: number;
  px_q90: number;
  mnav_now: number | null;
  mnav_q50: number | null;
  beta_60: number | null;
  equity_elasticity: number | null;
};

export type Stress = {
  origin: string;
  model_ver: string;
  cells: StressCell[];
  solMethod: string | null;
  /** historical frequency of each scenario's SOL move, from the cover-risk analysis */
  frequency: CoverRisk["scenarios"] | null;
};

export async function getStress(): Promise<Stress | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [head] = await query<{ origin: string; model_ver: string }>(
    `SELECT d.origin::text AS origin, d.model_ver FROM ml.dat_forecasts d JOIN ml.model_runs r USING (model_run_id)
     ORDER BY d.origin DESC, r.created_at DESC LIMIT 1`,
  );
  if (!head) return null;
  const [cells, method, stats] = await Promise.all([
    query<StressCell>(
      `SELECT d.ticker, d.scenario, f.close::float8 AS close, f.sol_usclose::float8 AS sol_origin,
              CASE WHEN f.cover_px > 0 THEN f.cover_px::float8 END AS cover_px, d.sol_price,
              d.px_q10, d.px_q50, d.px_q90, f.mnav::float8 AS mnav_now, d.mnav_q50,
              f.beta_60, f.equity_elasticity
       FROM ml.dat_forecasts d
       JOIN mart.features_daily f ON f.ticker = d.ticker AND f.session_date = d.origin
       WHERE d.origin = $1 AND d.model_ver = $2 AND d.horizon = 20
       ORDER BY f.nav DESC, d.scenario`,
      [head.origin, head.model_ver],
    ),
    query<{ method: string }>(
      `SELECT method FROM ml.cov_forecasts WHERE origin = $1 ORDER BY model_ver DESC LIMIT 1`,
      [head.origin],
    ),
    analysisStats(),
  ]);
  return { ...head, cells, solMethod: method[0]?.method ?? null, frequency: stats.cover_risk?.scenarios ?? null };
}

// ---------------------------------------------------------------- methodology

export type BacktestRow = { variant: string; horizon: number; wql: number; mase: number; coverage_80: number; n: number };

/** One arm of `datrisk experiment --kind sol` (LightGBM SOL model, expanding-window CV). */
export type SolArm = {
  arm: string;
  target: string;
  added: string[];
  loss: Record<string, number>;
  mean_loss: number;
  vs_market_pct: number;
  folds_better_than_market: number;
  holdout_vs_market_pct: number;
  vs_rw_pct: Record<string, number>;
};

/** One arm and horizon of `datrisk experiment --kind dat` (Chronos-2, SOL path known). */
export type DatArm = {
  arm: string;
  target: string;
  past: string[];
  known: string[];
  horizon: number;
  wql: number;
  mae: number;
  coverage_80: number;
  n: number;
  vs_production: number | null;
  ci_lo: number | null;
  ci_hi: number | null;
  /** vs Chronos-2 alone (production until 2026-12-07); absent in earlier runs */
  vs_chronos?: number | null;
  ci2_lo?: number | null;
  ci2_hi?: number | null;
};

export type Experiments = {
  sol: { created_at: string; origin: string; folds: { start: string }[]; selected: string[]; selection_folds: number; arms: SolArm[] } | null;
  dat: {
    created_at: string;
    origin: string;
    origins: number;
    arms: DatArm[];
    /** arm -> ticker -> 20-session loss */
    byTicker: Record<string, Record<string, number>>;
  } | null;
};

/** A published scenario grid read at the SOL move that happened, scored once its target session closed. */
export type ConditionalScore = {
  origin: string;
  ticker: string;
  horizon: number;
  target_date: string;
  actual_px: number;
  sol_move: number;
  extrapolated: boolean;
  px_q10: number;
  px_q50: number;
  px_q90: number;
  wql: number;
  covered_80: boolean;
  wql_random_walk: number | null;
};

export type BacktestMetrics = {
  pit_expected?: number[];
  /** variant -> horizon -> counts of outcomes per interval between the seven quantiles */
  pit?: Record<string, Record<string, number[]>>;
  /** horizon -> share of grid readings beyond the outermost scenarios */
  grid_outside?: Record<string, number>;
};

export type Methodology = {
  experiments: Experiments;
  build: Build | null;
  solModel: { origin: string; metrics: Record<string, unknown>; config: Record<string, unknown> } | null;
  /** the latest SOL benchmark fit (AR(1)), with the same projection from other windows */
  benchmark: { origin: string; model_ver: string; metrics: BenchmarkFit } | null;
  backtest: {
    created_at: string;
    config: Record<string, unknown>;
    metrics: BacktestMetrics | null;
    rows: BacktestRow[];
    /** 20-session scores per company for the variants that matter */
    byTicker: (BacktestRow & { ticker: string })[];
  } | null;
  live: { n: number; wql: number | null; coverage_80: number | null; first_origin: string | null };
  conditional: ConditionalScore[];
  forecastCount: number;
  validation: ValidationRow[];
  stats: AnalysisStats;
};

export async function getMethodology(): Promise<Methodology | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [build, sol, bt, live, fc, validation, stats, exps, conditional, bench] = await Promise.all([
    latestBuild(),
    query<{ origin: string; metrics: Record<string, unknown>; config: Record<string, unknown> }>(
      `SELECT origin::text AS origin, metrics, config FROM ml.model_runs WHERE stage = 'sol_quantiles'
       ORDER BY origin DESC, created_at DESC LIMIT 1`,
    ),
    query<{ model_run_id: string; created_at: string; config: Record<string, unknown>; metrics: BacktestMetrics | null }>(
      `SELECT model_run_id::text AS model_run_id, created_at::text AS created_at, config, metrics FROM ml.model_runs
       WHERE stage = 'backtest' ORDER BY created_at DESC LIMIT 1`,
    ),
    query<{ n: number; wql: number | null; coverage_80: number | null; first_origin: string | null }>(
      `SELECT count(*)::int AS n, avg(wql) AS wql, avg(covered_80::int)::float8 AS coverage_80,
              min(origin)::text AS first_origin FROM ml.forecast_scores`,
    ),
    query<{ n: number }>(`SELECT count(DISTINCT origin)::int AS n FROM ml.dat_forecasts`),
    validationRows(),
    analysisStats(),
    query<{ kind: "sol" | "dat"; created_at: string; origin: string; config: Record<string, unknown>; results: Record<string, unknown> }>(
      `SELECT DISTINCT ON (kind) kind, created_at::text AS created_at, origin::text AS origin, config, results
       FROM ml.experiments ORDER BY kind, created_at DESC`,
    ).catch(() => []),  // before migration 007
    query<ConditionalScore>(
      `SELECT origin::text AS origin, ticker, horizon, target_date::text AS target_date, actual_px, sol_move, extrapolated,
              px_q10, px_q50, px_q90, wql, covered_80, wql_random_walk
       FROM ml.conditional_scores ORDER BY target_date DESC, origin DESC, ticker, horizon`,
    ).catch(() => []),  // before migration 009
    query<{ origin: string; model_ver: string; metrics: BenchmarkFit }>(
      `SELECT origin::text AS origin, model_ver, metrics FROM ml.model_runs WHERE stage = 'sol_benchmark'
       ORDER BY origin DESC, created_at DESC LIMIT 1`,
    ),
  ]);
  const solExp = exps.find((e) => e.kind === "sol");
  const datExp = exps.find((e) => e.kind === "dat");
  const experiments: Experiments = {
    sol: solExp
      ? {
          created_at: solExp.created_at,
          origin: solExp.origin,
          folds: (solExp.results.folds as { start: string }[]) ?? [],
          selected: (solExp.results.selected as string[]) ?? [],
          selection_folds: Number(solExp.results.selection_folds ?? 0),
          arms: (solExp.results.summary as SolArm[]) ?? [],
        }
      : null,
    dat: datExp
      ? {
          created_at: datExp.created_at,
          origin: datExp.origin,
          origins: ((datExp.config.origins as string[]) ?? []).length,
          arms: (datExp.results.summary as DatArm[]) ?? [],
          byTicker: (datExp.results.by_ticker_h20 as Record<string, Record<string, number>>) ?? {},
        }
      : null,
  };
  let backtest: Methodology["backtest"] = null;
  if (bt[0]) {
    const rows = await query<BacktestRow>(
      `SELECT variant, horizon, wql, mase, coverage_80, n FROM ml.backtest_metrics
       WHERE eval_id = $1 AND ticker = 'ALL' ORDER BY horizon, variant`,
      [bt[0].model_run_id],
    );
    const byTicker = await query<BacktestRow & { ticker: string }>(
      `SELECT variant, ticker, horizon, wql, mase, coverage_80, n FROM ml.backtest_metrics
       WHERE eval_id = $1 AND ticker <> 'ALL' AND horizon = 20 ORDER BY ticker, variant`,
      [bt[0].model_run_id],
    );
    backtest = { created_at: bt[0].created_at, config: bt[0].config, metrics: bt[0].metrics, rows, byTicker };
  }
  return {
    experiments,
    build,
    solModel: sol[0] ?? null,
    benchmark: bench[0] ?? null,
    backtest,
    live: live[0],
    conditional,
    forecastCount: fc[0]?.n ?? 0,
    validation,
    stats,
  };
}

// --------------------------------------------------------------------- onchain

export type WeekendRow = {
  last_session: string;
  next_session: string | null;
  next_open_utc: string | null;
  beta: number;
  sol_move: number;
  dfdvx_move: number;
  dfdvx_ts: string | null;
  dfdvx_volume: number | null;
  last_close: number;
  pred_gap: number | null;
  pred_lo: number | null;
  pred_hi: number | null;
  implied_open: number | null;
  actual_gap: number | null;
  open_to_close: number | null;
  n_train: number;
};

export type WeekendStats = {
  closures: number;
  sign_hit?: number;
  corr_dfdvx_gap?: number;
  corr_dfdvx_open_to_close?: number;
  median_volume_usd?: number;
  full_sample?: {
    coef: { intercept: number; beta_x_sol: number; dfdvx_beyond_sol: number };
    ci95: { beta_x_sol: [number, number]; dfdvx_beyond_sol: [number, number] };
    resid_sd: number;
  };
  out_of_sample?: { n: number; mae_model: number; mae_beta_x_sol: number; mae_zero: number; sign_hit: number; coverage_90: number };
};

export type LstYield = {
  ticker: string;
  lst_mint: string;
  epochs: number;
  days: number;
  first_epoch: number;
  last_epoch: number;
  apy: number | null;
};

export type ActivityEvidence = {
  sol_cv: Record<string, unknown> | null;
  backtest: Record<string, number>;
  production: { onchain_covariates?: boolean } | null;
};

export type Onchain = {
  pool: string | null;
  activity: Record<string, [string, number | null][]>;
  evidence: ActivityEvidence;
  xstock: { daily: [string, number | null][]; equity: [string, number | null][]; hourly: [string, number | null][]; lastTs: string | null };
  lst: { symbol: string; mint: string; stake_pool: string; rate: number; epoch: number; observed_at: string; ticker: string }[];
  solMinute: [string, number | null][];
  solMinuteVolume: number;
  weekend: WeekendRow[];
  weekendStats: WeekendStats | null;
  lstYield: LstYield[];
};

export async function getOnchain(): Promise<Onchain | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [cfg] = await query<{ pool: string | null; mint: string | null }>(
    `SELECT xstock_pool AS pool, xstock_mint AS mint FROM core.companies WHERE ticker = 'DFDV'`,
  );
  const [daily, equity, hourly, lst, minute, weekend, stats, activity, solCv, bt, prod] = await Promise.all([
    query<{ t: string; c: number }>(
      `SELECT (ts AT TIME ZONE 'UTC')::date::text AS t, c::float8 AS c FROM core.onchain_ohlcv
       WHERE pool_address = $1 AND token_mint = $2 AND timeframe = 'day' ORDER BY ts`,
      [cfg?.pool, cfg?.mint],
    ),
    query<{ t: string; c: number }>(
      `SELECT session_date::text AS t, close::float8 AS c FROM core.equity_prices_daily
       WHERE ticker = 'DFDV' AND session_date >= '2025-07-07' ORDER BY session_date`,
    ),
    query<{ t: string; c: number }>(
      `SELECT to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS t, c::float8 AS c FROM core.onchain_ohlcv
       WHERE pool_address = $1 AND token_mint = $2 AND timeframe = 'hour' AND ts > now() - interval '30 days'
       ORDER BY ts`,
      [cfg?.pool, cfg?.mint],
    ),
    query<Onchain["lst"][number]>(
      `SELECT DISTINCT ON (r.lst_mint) c.config->'lst'->>'symbol' AS symbol, r.lst_mint AS mint, r.stake_pool,
              r.rate::float8 AS rate, r.epoch, r.observed_at::text AS observed_at, c.ticker
       FROM core.lst_exchange_rates r JOIN core.companies c ON c.lst_mint = r.lst_mint
       ORDER BY r.lst_mint, r.slot DESC`,
    ),
    query<{ t: string; c: number; v: number | null }>(
      `SELECT to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS t, c::float8 AS c, volume_usd::float8 AS v
       FROM core.onchain_ohlcv
       WHERE pool_address = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE' AND timeframe = 'minute'
         AND ts > (SELECT max(ts) FROM core.onchain_ohlcv WHERE timeframe = 'minute'
                   AND pool_address = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE') - interval '24 hours'
       ORDER BY ts`,
    ),
    query<WeekendRow>(
      `SELECT w.last_session::text AS last_session, w.next_session::text AS next_session,
              s.open_utc::text AS next_open_utc, w.beta, w.sol_move, w.dfdvx_move, w.dfdvx_ts::text AS dfdvx_ts,
              w.dfdvx_volume::float8 AS dfdvx_volume, w.last_close::float8 AS last_close, w.pred_gap, w.pred_lo,
              w.pred_hi, w.implied_open::float8 AS implied_open, w.actual_gap, w.open_to_close, w.n_train
       FROM mart.weekend_signal w LEFT JOIN mart.sessions s ON s.session_date = w.next_session
       ORDER BY w.last_session DESC`,
    ),
    analysisStats(),
    query<{ metric: string; points: [string, number | null][] }>(
      `SELECT metric, json_agg(json_build_array(day::text, v) ORDER BY day) AS points
       FROM (SELECT metric, day,
                    avg(value) OVER (PARTITION BY metric ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)::float8 AS v
             FROM core.chain_metrics_daily WHERE chain = 'solana') x
       WHERE day > (SELECT max(day) FROM core.chain_metrics_daily) - 730
       GROUP BY metric`,
    ),
    query<{ metrics: Record<string, unknown> }>(
      `SELECT metrics FROM ml.model_runs WHERE stage = 'sol_quantiles' ORDER BY origin DESC, created_at DESC LIMIT 1`,
    ),
    query<{ variant: string; wql: number }>(
      `SELECT variant, wql FROM ml.backtest_metrics
       WHERE eval_id = (SELECT model_run_id FROM ml.model_runs WHERE stage = 'backtest' ORDER BY created_at DESC LIMIT 1)
         AND ticker = 'ALL' AND horizon = 20`,
    ),
    query<{ config: { onchain_covariates?: boolean } }>(
      `SELECT config FROM ml.model_runs WHERE stage = 'dat_scenarios' ORDER BY origin DESC, created_at DESC LIMIT 1`,
    ),
  ]);
  return {
    pool: cfg?.pool ?? null,
    activity: Object.fromEntries(activity.map((a) => [a.metric, a.points])),
    evidence: {
      sol_cv: solCv[0]?.metrics ?? null,
      backtest: Object.fromEntries(bt.map((r) => [r.variant, r.wql])),
      production: prod[0]?.config ?? null,
    },
    xstock: {
      daily: daily.map((r) => [r.t, r.c]),
      equity: equity.map((r) => [r.t, r.c]),
      hourly: hourly.map((r) => [r.t, r.c]),
      lastTs: hourly.at(-1)?.t ?? null,
    },
    lst,
    solMinute: minute.map((r) => [r.t, r.c]),
    solMinuteVolume: minute.reduce((s, r) => s + (r.v ?? 0), 0),
    weekend,
    weekendStats: (stats.weekend_signal as WeekendStats | undefined) ?? null,
    lstYield: (stats.lst_yield as LstYield[] | undefined) ?? [],
  };
}

// ------------------------------------------------------------------ outlook

const OUTLOOK_SESSIONS = 260; // about a year of sessions per company: decomposition periods up to 1Y

/**
 * What the dashboard leads with: the SOL benchmark (AR(1), ml.model_runs stage 'sol_benchmark'),
 * each core company's share price along it and along SOL -20% / +20% (the latest published
 * scenario run, a beta line), the sessions behind the decomposition and the risk map, and the
 * backtest that says how far the line can be trusted once SOL's path is known.
 */
export async function getOutlook(): Promise<Outlook | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [benchRuns, datRuns, hist, bt] = await Promise.all([
    query<{ origin: string; model_ver: string; metrics: BenchmarkFit }>(
      `SELECT origin::text AS origin, model_ver, metrics FROM ml.model_runs
       WHERE stage = 'sol_benchmark' ORDER BY origin DESC, created_at DESC LIMIT 1`,
    ),
    query<{ model_run_id: string; origin: string; model_ver: string; config: Record<string, unknown> }>(
      `SELECT model_run_id::text AS model_run_id, origin::text AS origin, model_ver, config FROM ml.model_runs
       WHERE stage = 'dat_scenarios' ORDER BY origin DESC, created_at DESC LIMIT 1`,
    ),
    query<OutlookPoint & { ticker: string }>(
      `SELECT ticker, t, close, nav_ps, mnav_mcap, sol, split_ratio, cover_margin, net_claims FROM (
         SELECT f.ticker, f.session_date::text AS t, f.close::float8 AS close,
                CASE WHEN f.market_cap IS NOT NULL THEN (f.nav / NULLIF(f.shares, 0))::float8 END AS nav_ps,
                CASE WHEN f.mnav_mcap BETWEEN 0.05 AND 20 THEN f.mnav_mcap::float8 END AS mnav_mcap,
                f.sol_usclose::float8 AS sol, f.split_ratio::float8 AS split_ratio,
                f.cover_margin::float8 AS cover_margin, f.net_claims::float8 AS net_claims,
                row_number() OVER (PARTITION BY f.ticker ORDER BY f.session_date DESC) AS rn
         FROM mart.features_daily f JOIN core.companies c USING (entity_id)
         WHERE c.cohort = 'core') x
       WHERE rn <= ${OUTLOOK_SESSIONS} ORDER BY ticker, t`,
    ),
    query<{ variant: string; wql: number; coverage_80: number; n: number }>(
      `SELECT variant, wql, coverage_80, n FROM ml.backtest_metrics
       WHERE eval_id = (SELECT model_run_id FROM ml.model_runs WHERE stage = 'backtest' ORDER BY created_at DESC LIMIT 1)
         AND ticker = 'ALL' AND horizon = 20`,
    ),
  ]);
  const run = datRuns[0];
  if (!run) return null;
  const bench = benchRuns[0]?.origin === run.origin ? benchRuns[0] : null;
  const [rows, solRows] = await Promise.all([
    query<{ ticker: string; scenario: string; h: number; t: string; sol_price: number; px_q50: number; mnav_q50: number | null }>(
      `SELECT ticker, scenario, horizon AS h, target_date::text AS t, sol_price, px_q50, mnav_q50
       FROM ml.dat_forecasts
       WHERE model_run_id = $1::uuid
         AND (scenario IN ('benchmark', 'stress_-20', 'stress_+20') OR (scenario LIKE 'stress%' AND horizon = 20))
       ORDER BY ticker, scenario, horizon`,
      [run.model_run_id],
    ),
    bench
      ? query<{ h: number; t: string; q50: number }>(
          `SELECT horizon AS h, target_date::text AS t, q50 FROM ml.cov_forecasts
           WHERE origin = $1 AND model_ver = $2 AND variable = 'sol_log_return' ORDER BY horizon`,
          [bench.origin, bench.model_ver],
        )
      : Promise.resolve([]),
  ]);
  const history: Record<string, OutlookPoint[]> = {};
  for (const { ticker, ...p } of hist) (history[ticker] ??= []).push(p);
  const config = run.config as { beta?: Record<string, number>; combination?: { beta?: Record<string, number> } };
  const betas = config.beta ?? config.combination?.beta ?? {};
  const companies: Record<string, CompanyOutlook> = {};
  let sol0 = NaN;
  for (const [ticker, pts] of Object.entries(history)) {
    const at = pts.filter((p) => p.t <= run.origin).at(-1);
    if (!at?.close || !at.sol || betas[ticker] == null) continue;
    sol0 = at.sol;
    const mine = rows.filter((r) => r.ticker === ticker);
    const path = (s: Scenario) =>
      mine.filter((r) => r.scenario === s).map((r) => ({ h: r.h, t: r.t, sol: r.sol_price, px: r.px_q50, mnav: r.mnav_q50 }));
    const hasDebt = at.net_claims != null && at.net_claims > 0 && at.cover_margin != null;
    companies[ticker] = {
      ticker,
      beta: betas[ticker],
      close: at.close,
      sol: at.sol,
      coverPx: hasDebt ? at.sol * (1 - (at.cover_margin as number)) : null,
      netCash: at.net_claims != null && at.net_claims <= 0,
      paths: Object.fromEntries((["benchmark", "stress_-20", "stress_+20"] as Scenario[]).map((s) => [s, path(s)]).filter(([, p]) => p.length)),
      grid: mine
        .filter((r) => r.scenario.startsWith("stress") && r.h === 20)
        .map((r) => ({ move: Number(r.scenario.replace("stress_", "")) / 100, px: r.px_q50 }))
        .sort((a, b) => a.move - b.move),
    };
  }
  return {
    origin: run.origin,
    benchmarkVer: bench?.model_ver ?? null,
    modelVer: run.model_ver,
    fit: bench?.metrics ?? null,
    sol0,
    solPath: solRows.map((r) => ({ h: r.h, t: r.t, sol: sol0 * Math.exp(r.q50) })),
    companies,
    history,
    backtest: Object.fromEntries(bt.map((r) => [r.variant, { wql: r.wql, coverage_80: r.coverage_80, n: r.n }])),
  };
}
