-- 003_mart: trading calendar, daily metrics, risk scores and the build log.
--
-- mart tables are rebuilt by `datrisk build` inside one transaction
-- (plan 10.2), so the dashboard never sees a half-written state. Metric
-- definitions: docs/implementation-plan.md section 7.

-- NYSE sessions from exchange_calendars (XNYS), including early closes.
CREATE TABLE mart.sessions (
    session_date date PRIMARY KEY,
    open_utc     timestamptz NOT NULL,
    close_utc    timestamptz NOT NULL,
    early_close  boolean NOT NULL DEFAULT false
);

-- First session open strictly after a date: "usable from the next session" (plan 5.6).
CREATE FUNCTION mart.next_open_after(d date) RETURNS timestamptz
LANGUAGE sql STABLE AS $$
    SELECT open_utc FROM mart.sessions WHERE session_date > d ORDER BY session_date LIMIT 1
$$;

-- 0 at `good`, 100 at `bad`, linear in between and clamped (risk bands, plan 7).
CREATE FUNCTION mart.band_score(x double precision, good double precision, bad double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN x IS NULL THEN NULL
                ELSE 100 * least(1, greatest(0, (x - good) / (bad - good))) END
$$;

CREATE TABLE mart.features_daily (
    entity_id          text NOT NULL REFERENCES core.companies,
    session_date       date NOT NULL,
    ticker             text NOT NULL,
    close              numeric,          -- as traded (migration 002)
    split_ratio        numeric,
    shares             numeric,          -- as-of count, adjusted for later splits
    shares_source      text,
    shares_as_of       date,
    market_cap         numeric,
    debt               numeric,
    preferred          numeric,
    cash               numeric,
    bs_as_of           date,
    ev                 numeric,
    holdings           numeric,          -- SOL, as of the session close
    holdings_as_of     date,             -- transaction date behind `holdings`
    sol_usclose        numeric,          -- SOL/USD at the US close
    nav                numeric,
    mnav               numeric,          -- EV / NAV (plan 0)
    mnav_mcap          numeric,          -- market cap / NAV
    sol_per_share      numeric,
    avg_cost           numeric,          -- USD per SOL
    cost_source        text,
    cost_as_of         date,
    cost_cushion       numeric,          -- 1 - C / S
    unrealized_pct     numeric,          -- S / C - 1
    r_px               double precision, -- split-safe log return of the stock
    r_sol              double precision, -- log return of SOL, close to close
    beta_30            double precision,
    beta_60            double precision,
    beta_90            double precision,
    downside_beta_60   double precision,
    corr_60            double precision,
    vol_ratio_60       double precision,
    dilution_63        double precision, -- ln(N_t / N_t-63)
    accumulation_63    double precision, -- ln(H_t / H_t-63)
    sps_change_63      double precision, -- ln(SOL per share t / t-63)
    flags              jsonb NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (entity_id, session_date)
);

CREATE TABLE mart.risk_daily (
    entity_id       text NOT NULL REFERENCES core.companies,
    session_date    date NOT NULL,
    score_cushion   double precision,
    score_leverage  double precision,
    score_mnav      double precision,
    score_dilution  double precision,
    score_forecast  double precision,
    risk_score      double precision,  -- weighted mean of the available components
    weights_version text NOT NULL,
    PRIMARY KEY (entity_id, session_date)
);

CREATE TABLE ops.builds (
    build_id      uuid PRIMARY KEY,
    started_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz,
    status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'published', 'failed')),
    as_of_session date,
    checks        jsonb,   -- quality gate results (plan 10.3)
    freshness     jsonb,   -- latest timestamp per source
    row_counts    jsonb,
    error         text
);
