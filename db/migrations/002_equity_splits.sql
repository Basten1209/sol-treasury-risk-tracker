-- 002_equity_splits: store equity prices as traded, plus the split events.
--
-- The provider's close is adjusted for every later split, so a price from
-- before a reverse split is inflated (KIDZ traded near $4 in April 2025 but
-- shows as $29,400 after three reverse splits). The ETL undoes later splits so
-- open/high/low/close/volume are as traded:
--   * market cap on day t = close_t x shares reported for day t
--   * split-safe log return r_t = ln(close_t * split_ratio_t / close_{t-1})
-- Rows already stored never change when a new split happens.

ALTER TABLE core.equity_prices_daily
    -- provider split factor on that session (0.02 = 1-for-50 reverse split, 7 = 7-for-1); 1 when none
    ADD COLUMN split_ratio numeric NOT NULL DEFAULT 1 CHECK (split_ratio > 0),
    -- provider close adjusted for later splits and dividends as of the fetch; reference only
    ADD COLUMN adj_close numeric;
