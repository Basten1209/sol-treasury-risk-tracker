-- SOL benchmark (2026-12-08): an AR(1) on daily SOL log returns over the last year, published
-- next to the LightGBM paths in ml.cov_forecasts (method 'ar1') with its fit in ml.model_runs
-- (stage 'sol_benchmark'). The share-price scenarios become a beta line on each SOL path,
-- including this benchmark (scenario 'benchmark' in ml.dat_forecasts, no schema change).

ALTER TABLE ml.model_runs DROP CONSTRAINT model_runs_stage_check;
ALTER TABLE ml.model_runs ADD CONSTRAINT model_runs_stage_check
    CHECK (stage IN ('sol_quantiles', 'sol_benchmark', 'dat_scenarios', 'backtest'));

ALTER TABLE ml.cov_forecasts DROP CONSTRAINT cov_forecasts_method_check;
ALTER TABLE ml.cov_forecasts ADD CONSTRAINT cov_forecasts_method_check
    CHECK (method IN ('lgbm', 'random_walk', 'mixed', 'ar1'));
