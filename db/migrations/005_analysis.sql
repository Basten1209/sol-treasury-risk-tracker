-- 005_analysis: balance-sheet leverage, SEC XBRL crypto-asset facts, beta intervals,
-- versioned risk scores with their validation, and the DFDVx weekend signal.
-- Definitions: docs/analysis-plan.md.

-- Crypto-asset facts per quarter end: SEC XBRL (companyfacts, instant facts only) and
-- manual entries from 10-Q text where the XBRL tag is missing or mislabeled.
CREATE TABLE core.crypto_asset_facts (
    ticker       text NOT NULL,
    source       text NOT NULL CHECK (source IN ('sec', 'manual')),
    tag          text NOT NULL,          -- us-gaap tag name, e.g. CryptoAssetCost
    unit         text NOT NULL,          -- USD, or the token unit as filed
    period_end   date NOT NULL,
    value        numeric NOT NULL,
    form         text,
    filed_at     date NOT NULL,
    available_at timestamptz,
    source_url   text NOT NULL,
    note         text,
    raw_id       text REFERENCES raw.responses,
    PRIMARY KEY (ticker, source, tag, unit, period_end)
);

-- Quarter-end crypto position per company, derived from the facts above (rebuilt by `datrisk build`).
CREATE TABLE mart.crypto_quarters (
    ticker          text NOT NULL,
    period_end      date NOT NULL,
    available_at    timestamptz NOT NULL,
    filed_at        date NOT NULL,
    source_url      text,
    cost_usd        numeric,
    cost_source     text,             -- sec | manual
    sol_units       numeric,          -- XBRL unit count when it counts SOL, else CoinGecko holdings
    units_source    text,             -- xbrl | coingecko
    cg_holdings     numeric,          -- CoinGecko balance on the period end
    fair_value_usd  numeric,
    sol_price       numeric,          -- SOL daily close on the period end
    fv_ratio        double precision, -- fair value / (units x SOL): ~1 when the crypto is SOL
    cost_per_sol    numeric,
    cost_usable     boolean NOT NULL DEFAULT false,
    locked_units    numeric,          -- restricted or locked SOL
    locked_share    double precision,
    PRIMARY KEY (ticker, period_end)
);

ALTER TABLE mart.features_daily
    ADD COLUMN holdings_source   text,              -- coingecko | xbrl
    ADD COLUMN net_claims        numeric,           -- debt + preferred - cash
    ADD COLUMN ltv               double precision,  -- net_claims / nav
    ADD COLUMN cover_px          numeric,           -- SOL price at which the SOL held equals net claims
    ADD COLUMN cover_margin      double precision,  -- 1 - cover_px / SOL
    ADD COLUMN locked_share      double precision,  -- locked or restricted SOL, latest quarter
    ADD COLUMN cover_px_liquid   numeric,           -- cover price using unlocked SOL only
    ADD COLUMN equity_elasticity double precision,  -- EV / market cap: equity's elasticity to SOL at constant EV-mNAV
    ADD COLUMN beta_60_se        double precision,  -- OLS standard error of beta_60
    ADD COLUMN beta_60_shrunk    double precision;  -- beta_60 shrunk toward 1 (prior sd 0.5)

-- Several score versions side by side; ops.builds.risk_version names the one adopted.
ALTER TABLE mart.risk_daily DROP CONSTRAINT risk_daily_pkey;
ALTER TABLE mart.risk_daily ADD PRIMARY KEY (entity_id, session_date, weights_version);
ALTER TABLE mart.risk_daily
    ADD COLUMN score_solvency    double precision,
    ADD COLUMN score_premium     double precision,
    ADD COLUMN score_sensitivity double precision;

-- Does a measure anticipate drawdowns? One row per measure and target (rebuilt each build).
CREATE TABLE mart.score_validation (
    measure     text NOT NULL,     -- risk score version, a component, or a baseline
    kind        text NOT NULL CHECK (kind IN ('score', 'component', 'baseline')),
    target      text NOT NULL,     -- maxdd_20 | maxdd_60 | excess_20
    n           integer NOT NULL,
    n_eff       double precision,  -- non-overlapping windows across companies
    rho         double precision,  -- Spearman, pooled core companies
    ci_lo       double precision,  -- moving-block bootstrap, 95%
    ci_hi       double precision,
    per_company jsonb,
    loco        jsonb,             -- pooled rho leaving one company out
    passes      boolean,           -- adoption rule (docs/analysis-plan.md, C)
    PRIMARY KEY (measure, target)
);

-- Summaries that are not per company and session (regressions, estimator comparisons).
CREATE TABLE mart.analysis_stats (
    name  text PRIMARY KEY,
    stats jsonb NOT NULL
);

-- DFDVx (Solana) weekend move vs the DFDV Monday open, one row per market closure.
CREATE TABLE mart.weekend_signal (
    last_session    date PRIMARY KEY,  -- session before the closure
    next_session    date,              -- null while the closure is under way
    beta            double precision,  -- beta_60 at the last session
    sol_move        double precision,  -- ln SOL, last close -> latest hour before the open (or now)
    dfdvx_move      double precision,  -- ln DFDVx over the same window
    dfdvx_ts        timestamptz,       -- last DFDVx candle used
    dfdvx_volume    numeric,           -- DFDVx volume (USD) during the closure
    last_close      numeric,
    pred_gap        double precision,  -- out of sample: fitted on earlier closures only
    pred_lo         double precision,
    pred_hi         double precision,
    implied_open    numeric,
    actual_gap      double precision,
    open_to_close   double precision,
    n_train         integer
);

ALTER TABLE ops.builds ADD COLUMN risk_version text;  -- adopted composite score, null = components only
