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
              (f.nav / NULLIF(f.shares, 0))::float8 AS nav_ps, (f.ev / NULLIF(f.shares, 0))::float8 AS ev_ps,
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
