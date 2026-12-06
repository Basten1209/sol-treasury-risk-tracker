-- 001_init: schemas and the ingest tables (raw, ops, core).
--
-- Table design follows docs/implementation-plan.md section 6. mart (metrics)
-- and ml (forecasts) get their tables in later migrations. Conventions:
--   * Money and token amounts are numeric. CoinGecko 0 or null for missing
--     values is stored as NULL (catalog F3).
--   * fetched_at = when we called the source. available_at = when the market
--     could know the value (plan 5.6). The as-of step sets available_at where
--     it is NULL here.
--   * raw_id links a row to the stored API payload in raw.responses.

CREATE SCHEMA IF NOT EXISTS raw;
CREATE SCHEMA IF NOT EXISTS ops;
CREATE SCHEMA IF NOT EXISTS core;
CREATE SCHEMA IF NOT EXISTS mart;
CREATE SCHEMA IF NOT EXISTS ml;

-- ---------------------------------------------------------------- ops / raw

CREATE TABLE ops.runs (
    run_id      uuid PRIMARY KEY,
    job         text NOT NULL,
    as_of       date,
    git_sha     text,
    started_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    status      text NOT NULL DEFAULT 'running'
                CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
    error       text
);

-- One row per distinct response body. raw_id = sha256 of source, endpoint,
-- normalized params and payload, so identical responses are stored once.
CREATE TABLE raw.responses (
    raw_id           text PRIMARY KEY,
    source           text NOT NULL
                     CHECK (source IN ('coingecko', 'sec', 'yfinance', 'solana_rpc')),
    endpoint         text NOT NULL,
    params           jsonb NOT NULL DEFAULT '{}'::jsonb,  -- never holds credentials
    http_status      integer NOT NULL,
    schema_ver       integer NOT NULL DEFAULT 1,
    payload          jsonb NOT NULL,
    first_fetched_at timestamptz NOT NULL,
    last_fetched_at  timestamptz NOT NULL,
    CHECK (last_fetched_at >= first_fetched_at)
);
CREATE INDEX responses_source_endpoint_idx ON raw.responses (source, endpoint, last_fetched_at DESC);

CREATE TABLE ops.requests (
    run_id      uuid NOT NULL REFERENCES ops.runs ON DELETE CASCADE,
    request_no  integer NOT NULL,
    source      text NOT NULL,
    endpoint    text NOT NULL,
    params      jsonb NOT NULL DEFAULT '{}'::jsonb,
    http_status integer,
    fetched_at  timestamptz NOT NULL,
    elapsed_ms  integer,
    error       text,
    raw_id      text REFERENCES raw.responses,
    PRIMARY KEY (run_id, request_no)
);
CREATE INDEX requests_raw_id_idx ON ops.requests (raw_id);

-- P1: press-release and filing text used to confirm announcement dates.
CREATE TABLE raw.disclosures (
    source_url  text PRIMARY KEY,
    fetched_at  timestamptz NOT NULL,
    http_status integer,
    body_text   text,
    parsed      jsonb
);

-- --------------------------------------------------------------- companies

-- Modeled companies from config/companies.yaml (`datrisk load-companies`).
CREATE TABLE core.companies (
    entity_id       text PRIMARY KEY,                -- CoinGecko entity id
    ticker          text NOT NULL UNIQUE,
    cg_symbol       text NOT NULL UNIQUE,            -- e.g. FWDI.US
    name            text NOT NULL,
    cohort          text NOT NULL CHECK (cohort IN ('core', 'case', 'display', 'optional')),
    cik             char(10),
    exchange        text,
    country         char(2),
    figi            text,
    fiscal_year_end char(5),                         -- MM-DD
    pivot_date      date,                            -- first SOL transaction
    xstock_mint     text,
    xstock_pool     text,
    lst_mint        text,
    lst_stake_pool  text,
    config          jsonb NOT NULL,                  -- the full YAML entry
    updated_at      timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- treasury

-- Every company in /companies/public_treasury/{coin_id}, including the ones
-- shown without modeling, so they need no core.companies row.
CREATE TABLE core.treasury_company_snapshots (
    coin_id                 text NOT NULL,
    cg_symbol               text NOT NULL,
    fetched_at              timestamptz NOT NULL,
    name                    text NOT NULL,
    country                 text,
    total_holdings          numeric NOT NULL,
    total_entry_value_usd   numeric,
    total_current_value_usd numeric,
    pct_of_supply           numeric,
    raw_id                  text NOT NULL REFERENCES raw.responses,
    PRIMARY KEY (coin_id, cg_symbol, fetched_at)
);

-- /public_treasury/{entity_id}. cg_m_nav is kept for reference only (catalog F1).
CREATE TABLE core.treasury_snapshots (
    entity_id         text NOT NULL REFERENCES core.companies,
    coin_id           text NOT NULL,
    fetched_at        timestamptz NOT NULL,
    amount            numeric NOT NULL,
    amount_per_share  numeric,
    cg_m_nav          numeric,
    cg_nav_per_share  numeric,
    avg_entry_usd     numeric,
    current_value_usd numeric,
    unrealized_pnl    numeric,
    raw_id            text NOT NULL REFERENCES raw.responses,
    PRIMARY KEY (entity_id, coin_id, fetched_at)
);

-- Source of truth for holdings history (catalog F5). holding_balance wins over
-- holding_net_change; the difference goes to unattributed_change (F6).
CREATE TABLE core.treasury_transactions (
    entity_id             text NOT NULL REFERENCES core.companies,
    coin_id               text NOT NULL,
    tx_date               date NOT NULL,
    holding_balance       numeric NOT NULL CHECK (holding_balance >= 0),
    type                  text NOT NULL CHECK (type IN ('buy', 'sell')),
    holding_net_change    numeric NOT NULL,
    unattributed_change   numeric,
    value_usd             numeric,
    avg_entry_usd         numeric,
    source_url            text,
    announced_date        date,
    announced_date_source text CHECK (announced_date_source IN ('source_url', 'sec_filing', 'fixed_lag', 'manual')),
    available_at          timestamptz,
    raw_id                text NOT NULL REFERENCES raw.responses,
    PRIMARY KEY (entity_id, coin_id, tx_date, holding_balance)
);

-- --------------------------------------------- equities, shares, balance sheet

CREATE TABLE core.equity_prices_daily (
    ticker       text NOT NULL,
    session_date date NOT NULL,
    open         numeric,
    high         numeric,
    low          numeric,
    close        numeric NOT NULL,
    volume       numeric,
    source       text NOT NULL,
    available_at timestamptz,
    fetched_at   timestamptz NOT NULL,
    raw_id       text REFERENCES raw.responses,
    PRIMARY KEY (ticker, session_date)
);

CREATE TABLE core.shares_outstanding (
    ticker       text NOT NULL,
    as_of        date NOT NULL,
    source       text NOT NULL CHECK (source IN ('sec', 'yfinance', 'coingecko')),
    shares       numeric NOT NULL CHECK (shares > 0),
    filed_at     date,
    available_at timestamptz,
    source_url   text,
    raw_id       text REFERENCES raw.responses,
    PRIMARY KEY (ticker, as_of, source)
);

-- Carrying amounts from SEC XBRL (tags per company in companies.yaml) or a
-- yfinance snapshot for cross-checking. EV = market cap + debt + preferred - cash.
CREATE TABLE core.balance_sheet (
    ticker           text NOT NULL,
    as_of            date NOT NULL,                  -- balance sheet date
    source           text NOT NULL CHECK (source IN ('sec', 'yfinance')),
    currency         char(3) NOT NULL DEFAULT 'USD',
    debt_total       numeric,
    debt_convertible numeric,
    preferred        numeric,
    cash             numeric,
    xbrl_tags        jsonb,                          -- tag -> value behind each total
    filed_at         date,
    available_at     timestamptz,
    source_url       text,
    raw_id           text REFERENCES raw.responses,
    PRIMARY KEY (ticker, as_of, source)
);

-- Manual inputs. Every row needs the document it came from.
CREATE TABLE core.manual_cost_basis (
    ticker       text NOT NULL,
    as_of        date NOT NULL,
    avg_cost_usd numeric NOT NULL CHECK (avg_cost_usd > 0),
    filed_at     date,
    available_at timestamptz,
    source_url   text NOT NULL,
    entered_by   text NOT NULL,
    note         text,
    PRIMARY KEY (ticker, as_of)
);

CREATE TABLE core.manual_shares (
    ticker       text NOT NULL,
    as_of        date NOT NULL,
    shares       numeric NOT NULL CHECK (shares > 0),
    filed_at     date,
    available_at timestamptz,
    source_url   text NOT NULL,
    entered_by   text NOT NULL,
    note         text,
    PRIMARY KEY (ticker, as_of)
);

-- Items filed under company-specific XBRL tags (absent from SEC companyfacts)
-- and debt changes between quarterly filings.
CREATE TABLE core.manual_balance_sheet (
    ticker       text NOT NULL,
    as_of        date NOT NULL,
    item         text NOT NULL CHECK (item IN ('debt', 'preferred', 'cash')),
    label        text NOT NULL,
    value        numeric NOT NULL,
    currency     char(3) NOT NULL DEFAULT 'USD',
    filed_at     date,
    available_at timestamptz,
    source_url   text NOT NULL,
    entered_by   text NOT NULL,
    PRIMARY KEY (ticker, as_of, item, label)
);

-- ------------------------------------------------------------------ prices

-- CoinGecko aggregated prices. series: spot = 60-second /simple/price
-- snapshots keyed by the provider's last_updated_at; 5m, hourly, daily =
-- market_chart points.
CREATE TABLE core.coin_prices (
    coin_id        text NOT NULL,
    series         text NOT NULL CHECK (series IN ('spot', '5m', 'hourly', 'daily')),
    source_ts      timestamptz NOT NULL,
    price_usd      numeric NOT NULL,
    market_cap_usd numeric,
    volume_24h_usd numeric,
    fetched_at     timestamptz NOT NULL,
    raw_id         text REFERENCES raw.responses,
    PRIMARY KEY (coin_id, series, source_ts)
);

-- /coins/{id}/ohlc/range. The API timestamp is the candle close (catalog
-- F15), so day = timestamp - 1 day.
CREATE TABLE core.coin_ohlc_daily (
    coin_id text NOT NULL,
    day     date NOT NULL,
    open    numeric NOT NULL,
    high    numeric NOT NULL,
    low     numeric NOT NULL,
    close   numeric NOT NULL,
    raw_id  text REFERENCES raw.responses,
    PRIMARY KEY (coin_id, day)
);

-- GeckoTerminal pool OHLCV priced in USD for token_mint. Minutes without
-- trades have no row (catalog F12).
CREATE TABLE core.onchain_ohlcv (
    network      text NOT NULL,
    pool_address text NOT NULL,
    token_mint   text NOT NULL,
    timeframe    text NOT NULL CHECK (timeframe IN ('second', 'minute', 'hour', 'day')),
    ts           timestamptz NOT NULL,
    o            numeric NOT NULL,
    h            numeric NOT NULL,
    l            numeric NOT NULL,
    c            numeric NOT NULL,
    volume_usd   numeric,
    raw_id       text REFERENCES raw.responses,
    PRIMARY KEY (network, pool_address, token_mint, timeframe, ts)
);

-- /global snapshots (market regime features, catalog F16).
CREATE TABLE core.market_snapshots (
    fetched_at       timestamptz PRIMARY KEY,
    total_mcap_usd   numeric,
    btc_dominance    numeric,
    sol_dominance    numeric,
    fear_greed_value integer,
    fear_greed_label text,
    raw_id           text REFERENCES raw.responses
);

-- P1: LST/SOL rates read from stake pool accounts over Solana RPC.
CREATE TABLE core.lst_exchange_rates (
    lst_mint          text NOT NULL,
    slot              bigint NOT NULL,
    stake_pool        text NOT NULL,
    epoch             integer NOT NULL,
    total_lamports    numeric NOT NULL,
    pool_token_supply numeric NOT NULL CHECK (pool_token_supply > 0),
    rate              numeric GENERATED ALWAYS AS (total_lamports / pool_token_supply) STORED,
    observed_at       timestamptz NOT NULL,
    raw_id            text REFERENCES raw.responses,
    PRIMARY KEY (lst_mint, slot)
);
