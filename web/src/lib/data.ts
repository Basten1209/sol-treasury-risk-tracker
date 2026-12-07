import "server-only";
import { cacheLife } from "next/cache";
import { hasDatabase, query } from "./db";

// Every reader is cached ("use cache") because mart tables change only when a
// pipeline build is published. Numbers are cast to float8 and dates to text in
// SQL so the cached values are plain JSON.

export type Flags = Record<string, unknown>;

export type Build = {
  as_of_session: string;
  finished_at: string;
  checks: { name: string; severity: string; ok: boolean; detail: unknown }[];
  freshness: Record<string, string | null>;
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
  downside_beta_60: number | null;
  sps_change_63: number | null;
  sol: number | null;
  flags: Flags;
  risk_score: number | null;
  score_cushion: number | null;
  score_leverage: number | null;
  score_mnav: number | null;
  score_dilution: number | null;
  score_forecast: number | null;
};

export type HolderRow = {
  cg_symbol: string;
  name: string;
  country: string | null;
  total_holdings: number;
  total_current_value_usd: number | null;
  total_entry_value_usd: number | null;
};

export type Overview = {
  build: Build | null;
  companies: CompanyRow[];
  sparklines: Record<string, [string, number | null][]>;
  holders: HolderRow[];
  holdersFetchedAt: string | null;
};

const COMPANY_COLUMNS = `
  c.ticker, c.name, c.cohort, c.cg_symbol, f.session_date::text AS session_date,
  f.close::float8 AS close, f.holdings::float8 AS holdings, f.nav::float8 AS nav,
  f.market_cap::float8 AS market_cap, f.ev::float8 AS ev, f.mnav::float8 AS mnav,
  f.mnav_mcap::float8 AS mnav_mcap, f.avg_cost::float8 AS avg_cost, f.cost_source,
  f.cost_cushion::float8 AS cost_cushion, f.unrealized_pct::float8 AS unrealized_pct,
  f.beta_60, f.downside_beta_60, f.sps_change_63,
  f.sol_usclose::float8 AS sol, f.flags,
  r.risk_score, r.score_cushion, r.score_leverage, r.score_mnav, r.score_dilution, r.score_forecast`;

async function latestBuild(): Promise<Build | null> {
  const rows = await query<Build>(
    `SELECT as_of_session::text AS as_of_session, finished_at::text AS finished_at, checks, freshness
     FROM ops.builds WHERE status = 'published' ORDER BY finished_at DESC LIMIT 1`,
  );
  return rows[0] ?? null;
}

export async function getOverview(): Promise<Overview | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [build, companies, spark, holders] = await Promise.all([
    latestBuild(),
    query<CompanyRow>(
      `SELECT ${COMPANY_COLUMNS}
       FROM mart.features_daily f JOIN core.companies c USING (entity_id)
       LEFT JOIN mart.risk_daily r USING (entity_id, session_date)
       WHERE f.session_date = (SELECT max(session_date) FROM mart.features_daily)
       ORDER BY f.nav DESC NULLS LAST, c.ticker`,
    ),
    query<{ ticker: string; points: [string, number | null][] }>(
      `SELECT c.ticker,
              json_agg(json_build_array(f.session_date::text, round(coalesce(f.mnav, f.mnav_mcap), 3)::float8)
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
  ]);
  return {
    build,
    companies,
    sparklines: Object.fromEntries(spark.map((s) => [s.ticker, s.points])),
    holders,
    holdersFetchedAt: holders[0]?.fetched_at ?? null,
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
  downside_beta_60: number | null;
  risk_score: number | null;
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
    shares_as_of: string | null;
    debt: number | null;
    preferred: number | null;
    cash: number | null;
    bs_as_of: string | null;
    holdings_as_of: string | null;
    cost_as_of: string | null;
  };
  series: SeriesPoint[];
  transactions: Transaction[];
  build: Build | null;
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
  const [latestRows, series, transactions, build] = await Promise.all([
    query<CompanyDetail["latest"]>(
      `SELECT ${COMPANY_COLUMNS}, f.shares::float8 AS shares, f.shares_source, f.shares_as_of::text AS shares_as_of,
              f.debt::float8 AS debt, f.preferred::float8 AS preferred, f.cash::float8 AS cash,
              f.bs_as_of::text AS bs_as_of, f.holdings_as_of::text AS holdings_as_of, f.cost_as_of::text AS cost_as_of
       FROM mart.features_daily f JOIN core.companies c USING (entity_id)
       LEFT JOIN mart.risk_daily r USING (entity_id, session_date)
       WHERE c.ticker = $1 ORDER BY f.session_date DESC LIMIT 1`,
      [ticker],
    ),
    query<SeriesPoint>(
      `SELECT f.session_date::text AS t, f.close::float8 AS close,
              -- per-share values only where the share count is trusted (market cap present)
              CASE WHEN f.market_cap IS NOT NULL THEN (f.nav / NULLIF(f.shares, 0))::float8 END AS nav_ps,
              CASE WHEN f.market_cap IS NOT NULL THEN (f.ev / NULLIF(f.shares, 0))::float8 END AS ev_ps,
              f.mnav::float8 AS mnav, f.mnav_mcap::float8 AS mnav_mcap, f.holdings::float8 AS holdings,
              f.sol_usclose::float8 AS sol, f.avg_cost::float8 AS avg_cost, f.beta_60, f.downside_beta_60,
              r.risk_score
       FROM mart.features_daily f JOIN core.companies c USING (entity_id)
       LEFT JOIN mart.risk_daily r USING (entity_id, session_date)
       WHERE c.ticker = $1 ORDER BY f.session_date`,
      [ticker],
    ),
    query<Transaction>(
      `SELECT t.tx_date::text AS tx_date, t.type, t.holding_net_change::float8 AS holding_net_change,
              t.holding_balance::float8 AS holding_balance, t.value_usd::float8 AS value_usd,
              t.avg_entry_usd::float8 AS avg_entry_usd, t.source_url, t.announced_date::text AS announced_date,
              t.announced_date_source, t.unattributed_change::float8 AS unattributed_change
       FROM core.treasury_transactions t JOIN core.companies c USING (entity_id)
       WHERE c.ticker = $1 ORDER BY t.tx_date DESC, t.holding_balance DESC`,
      [ticker],
    ),
    latestBuild(),
  ]);
  return { info, latest: latestRows[0], series, transactions, build };
}

// ------------------------------------------------------------------ forecasts

export type ForecastRow = {
  scenario: string;
  horizon: number;
  target_date: string;
  sol_price: number;
  px_q05: number;
  px_q10: number;
  px_q25: number;
  px_q50: number;
  px_q75: number;
  px_q90: number;
  px_q95: number;
  mnav_q10: number | null;
  mnav_q50: number | null;
  mnav_q90: number | null;
  mnav_basis: string | null;
};

export type CompanyForecast = {
  origin: string;
  model_ver: string;
  close: number;
  sol: number;
  rows: ForecastRow[];
  history: [string, number | null][];
};

export async function getCompanyForecast(ticker: string): Promise<CompanyForecast | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [head] = await query<{ origin: string; model_ver: string }>(
    `SELECT origin::text AS origin, model_ver FROM ml.dat_forecasts WHERE ticker = $1
     ORDER BY origin DESC, model_ver DESC LIMIT 1`,
    [ticker],
  );
  if (!head) return null;
  const [rows, hist] = await Promise.all([
    query<ForecastRow>(
      `SELECT scenario, horizon, target_date::text AS target_date, sol_price, px_q05, px_q10, px_q25, px_q50, px_q75,
              px_q90, px_q95, mnav_q10, mnav_q50, mnav_q90, mnav_basis
       FROM ml.dat_forecasts WHERE ticker = $1 AND origin = $2 AND model_ver = $3 ORDER BY scenario, horizon`,
      [ticker, head.origin, head.model_ver],
    ),
    query<{ t: string; close: number | null; sol: number | null }>(
      `SELECT f.session_date::text AS t, f.close::float8 AS close, f.sol_usclose::float8 AS sol
       FROM mart.features_daily f WHERE f.ticker = $1 AND f.session_date <= $2
       ORDER BY f.session_date DESC LIMIT 90`,
      [ticker, head.origin],
    ),
  ]);
  const last = hist[0];
  return {
    origin: head.origin,
    model_ver: head.model_ver,
    close: last?.close ?? NaN,
    sol: last?.sol ?? NaN,
    rows,
    history: hist.reverse().map((h) => [h.t, h.close]),
  };
}

export type StressCell = {
  ticker: string;
  scenario: string;
  close: number;
  sol_origin: number;
  sol_price: number;
  px_q10: number;
  px_q50: number;
  px_q90: number;
  mnav_now: number | null;
  mnav_q50: number | null;
};

export type Stress = {
  origin: string;
  model_ver: string;
  cells: StressCell[];
  solMethod: string | null;
};

export async function getStress(): Promise<Stress | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [head] = await query<{ origin: string; model_ver: string }>(
    `SELECT origin::text AS origin, model_ver FROM ml.dat_forecasts ORDER BY origin DESC, model_ver DESC LIMIT 1`,
  );
  if (!head) return null;
  const [cells, method] = await Promise.all([
    query<StressCell>(
      `SELECT d.ticker, d.scenario, f.close::float8 AS close, f.sol_usclose::float8 AS sol_origin, d.sol_price,
              d.px_q10, d.px_q50, d.px_q90, f.mnav::float8 AS mnav_now, d.mnav_q50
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
  ]);
  return { ...head, cells, solMethod: method[0]?.method ?? null };
}

// ---------------------------------------------------------------- methodology

export type BacktestRow = { variant: string; horizon: number; wql: number; mase: number; coverage_80: number; n: number };

export type Methodology = {
  build: Build | null;
  solModel: { origin: string; metrics: Record<string, unknown>; config: Record<string, unknown> } | null;
  backtest: { created_at: string; config: Record<string, unknown>; rows: BacktestRow[] } | null;
  live: { n: number; wql: number | null; coverage_80: number | null; first_origin: string | null };
  forecastCount: number;
};

export async function getMethodology(): Promise<Methodology | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [build, sol, bt, live, fc] = await Promise.all([
    latestBuild(),
    query<{ origin: string; metrics: Record<string, unknown>; config: Record<string, unknown> }>(
      `SELECT origin::text AS origin, metrics, config FROM ml.model_runs WHERE stage = 'sol_quantiles'
       ORDER BY created_at DESC LIMIT 1`,
    ),
    query<{ model_run_id: string; created_at: string; config: Record<string, unknown> }>(
      `SELECT model_run_id::text AS model_run_id, created_at::text AS created_at, config FROM ml.model_runs
       WHERE stage = 'backtest' ORDER BY created_at DESC LIMIT 1`,
    ),
    query<{ n: number; wql: number | null; coverage_80: number | null; first_origin: string | null }>(
      `SELECT count(*)::int AS n, avg(wql) AS wql, avg(covered_80::int)::float8 AS coverage_80,
              min(origin)::text AS first_origin FROM ml.forecast_scores`,
    ),
    query<{ n: number }>(`SELECT count(DISTINCT origin)::int AS n FROM ml.dat_forecasts`),
  ]);
  let backtest: Methodology["backtest"] = null;
  if (bt[0]) {
    const rows = await query<BacktestRow>(
      `SELECT variant, horizon, wql, mase, coverage_80, n FROM ml.backtest_metrics
       WHERE eval_id = $1 AND ticker = 'ALL' ORDER BY horizon, variant`,
      [bt[0].model_run_id],
    );
    backtest = { created_at: bt[0].created_at, config: bt[0].config, rows };
  }
  return { build, solModel: sol[0] ?? null, backtest, live: live[0], forecastCount: fc[0]?.n ?? 0 };
}

// --------------------------------------------------------------------- onchain

export type Onchain = {
  xstock: { daily: [string, number | null][]; equity: [string, number | null][]; hourly: [string, number | null][]; lastTs: string | null };
  lst: { symbol: string; mint: string; stake_pool: string; rate: number; epoch: number; observed_at: string; ticker: string }[];
  solMinute: [string, number | null][];
  solMinuteVolume: number;
};

export async function getOnchain(): Promise<Onchain | null> {
  "use cache";
  cacheLife("dashboard");
  if (!hasDatabase()) return null;
  const [cfg] = await query<{ pool: string | null; mint: string | null }>(
    `SELECT xstock_pool AS pool, xstock_mint AS mint FROM core.companies WHERE ticker = 'DFDV'`,
  );
  const [daily, equity, hourly, lst, minute] = await Promise.all([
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
  ]);
  return {
    xstock: {
      daily: daily.map((r) => [r.t, r.c]),
      equity: equity.map((r) => [r.t, r.c]),
      hourly: hourly.map((r) => [r.t, r.c]),
      lastTs: hourly.at(-1)?.t ?? null,
    },
    lst,
    solMinute: minute.map((r) => [r.t, r.c]),
    solMinuteVolume: minute.reduce((s, r) => s + (r.v ?? 0), 0),
  };
}
