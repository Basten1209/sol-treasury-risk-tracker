-- 009_conditional_scores: live scoring of the scenario grid at the SOL move that happened.
--
-- ml.forecast_scores scores one scenario (SOL along its median, i.e. flat) whatever SOL then did,
-- which says little about a forecast that is conditional on SOL. Here each published grid of
-- stress scenarios is read at the realized SOL move (linear in the log move between the two
-- nearest scenarios, forecast.read_grid) and that reading is scored against the realized price.
-- Append-only: one row per forecast and horizon, written once the target session has closed.

CREATE TABLE ml.conditional_scores (
    origin          date NOT NULL,
    ticker          text NOT NULL,
    horizon         integer NOT NULL,
    model_ver       text NOT NULL,
    target_date     date NOT NULL,
    actual_px       double precision NOT NULL,  -- close on the target session
    sol_move        double precision NOT NULL,  -- ln(SOL at the target close / SOL at the origin close)
    extrapolated    boolean NOT NULL,           -- the move fell outside the published scenarios
    px_q10          double precision NOT NULL,  -- the grid read at that move
    px_q50          double precision NOT NULL,
    px_q90          double precision NOT NULL,
    wql             double precision NOT NULL,  -- mean pinball loss over the 7 quantiles, on log price
    covered_80      boolean NOT NULL,
    wql_random_walk double precision,           -- same loss for the last price with 60-session volatility
    scored_at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (origin, ticker, horizon, model_ver)
);
