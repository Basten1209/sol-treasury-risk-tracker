-- 004_ml: model runs, forecasts, scores and backtests (plan 8).
--
-- Forecast tables are append-only: a published forecast is never updated
-- (ON CONFLICT DO NOTHING). Scores are added once the outcome is known.
-- origin = the NYSE session whose close the forecast is made after.

CREATE TABLE ml.model_runs (
    model_run_id uuid PRIMARY KEY,
    created_at   timestamptz NOT NULL DEFAULT now(),
    origin       date NOT NULL,
    stage        text NOT NULL CHECK (stage IN ('sol_quantiles', 'dat_scenarios', 'backtest')),
    model_ver    text NOT NULL,
    config       jsonb NOT NULL,
    metrics      jsonb,
    input_hash   text
);
CREATE INDEX model_runs_origin_idx ON ml.model_runs (stage, origin DESC);

-- Stage A: LightGBM quantiles of the SOL log return to each future session.
CREATE TABLE ml.cov_forecasts (
    origin       date NOT NULL,
    variable     text NOT NULL,            -- sol_log_return
    horizon      integer NOT NULL CHECK (horizon BETWEEN 1 AND 60),
    model_ver    text NOT NULL,
    target_date  date NOT NULL,
    q10          double precision NOT NULL,
    q50          double precision NOT NULL,
    q90          double precision NOT NULL,
    -- per quantile, whichever of LightGBM and a random walk had the lower CV pinball loss
    method       text NOT NULL CHECK (method IN ('lgbm', 'random_walk', 'mixed')),
    model_run_id uuid NOT NULL REFERENCES ml.model_runs,
    PRIMARY KEY (origin, variable, horizon, model_ver)
);

-- Stage B: Chronos-2 share price quantiles per SOL scenario, converted to mNAV.
CREATE TABLE ml.dat_forecasts (
    origin       date NOT NULL,
    ticker       text NOT NULL,
    horizon      integer NOT NULL CHECK (horizon BETWEEN 1 AND 60),
    scenario     text NOT NULL,            -- lgbm_q10 | lgbm_q50 | lgbm_q90 | stress_-40 ... stress_+40
    model_ver    text NOT NULL,
    target_date  date NOT NULL,
    sol_price    double precision NOT NULL,
    px_q05 double precision, px_q10 double precision, px_q25 double precision, px_q50 double precision,
    px_q75 double precision, px_q90 double precision, px_q95 double precision,
    mnav_q05 double precision, mnav_q10 double precision, mnav_q25 double precision, mnav_q50 double precision,
    mnav_q75 double precision, mnav_q90 double precision, mnav_q95 double precision,
    mnav_basis   text CHECK (mnav_basis IN ('ev', 'mcap')),
    model_run_id uuid NOT NULL REFERENCES ml.model_runs,
    PRIMARY KEY (origin, ticker, horizon, scenario, model_ver)
);

-- Live scoring of published forecasts once the target session has closed.
CREATE TABLE ml.forecast_scores (
    origin       date NOT NULL,
    ticker       text NOT NULL,
    horizon      integer NOT NULL,
    scenario     text NOT NULL,
    model_ver    text NOT NULL,
    actual_px    double precision NOT NULL,
    wql          double precision NOT NULL,   -- mean pinball loss over the 7 quantiles, on log price
    covered_80   boolean NOT NULL,            -- actual inside [q10, q90]
    scored_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (origin, ticker, horizon, scenario, model_ver),
    FOREIGN KEY (origin, ticker, horizon, scenario, model_ver) REFERENCES ml.dat_forecasts
);

-- Rolling-origin backtest results per variant (plan 8.5).
CREATE TABLE ml.backtest_metrics (
    eval_id      uuid NOT NULL,
    variant      text NOT NULL,
    ticker       text NOT NULL,
    horizon      integer NOT NULL,
    wql          double precision,
    mase         double precision,
    coverage_80  double precision,
    n            integer NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (eval_id, variant, ticker, horizon)
);
