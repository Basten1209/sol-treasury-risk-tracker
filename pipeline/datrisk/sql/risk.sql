-- mart.risk_daily: fixed, documented bands -> 0..100 per component, weighted mean
-- of the components that are available (plan 7). Weights v1: cushion 30,
-- leverage 25, mNAV gap 15, dilution vs accumulation 15, forecast downside 15
-- (the forecast component is filled once ml forecasts exist).
INSERT INTO mart.risk_daily (
    entity_id, session_date, score_cushion, score_leverage, score_mnav, score_dilution,
    score_forecast, risk_score, weights_version
)
SELECT entity_id, session_date, sc, sl, sm, sd, sf,
       (coalesce(0.30 * sc, 0) + coalesce(0.25 * sl, 0) + coalesce(0.15 * sm, 0)
        + coalesce(0.15 * sd, 0) + coalesce(0.15 * sf, 0))
       / NULLIF((CASE WHEN sc IS NULL THEN 0 ELSE 0.30 END) + (CASE WHEN sl IS NULL THEN 0 ELSE 0.25 END)
                + (CASE WHEN sm IS NULL THEN 0 ELSE 0.15 END) + (CASE WHEN sd IS NULL THEN 0 ELSE 0.15 END)
                + (CASE WHEN sf IS NULL THEN 0 ELSE 0.15 END), 0),
       'v1'
FROM (
    SELECT f.entity_id, f.session_date,
           -- below cost is risky: +50% cushion scores 0, 75% under cost scores 100
           mart.band_score(cost_cushion::float8, 0.5, -0.75) AS sc,
           -- beta (or downside beta) of 1 scores 0, 3 or more scores 100
           mart.band_score(greatest(beta_60, downside_beta_60), 1, 3) AS sl,
           -- distance from mNAV 1 in either direction: 3x premium or 1/3 discount scores 100
           mart.band_score(abs(ln(mnav))::float8, 0, ln(3)) AS sm,
           -- SOL per share over 63 sessions: +10% scores 0, -20% scores 100
           mart.band_score(sps_change_63, 0.10, -0.20) AS sd,
           -- 20-session downside if SOL follows its own 10th-percentile path: the median share price
           -- in that scenario vs the close. The backtest shows forecasts conditioned on SOL are far
           -- better than unconditional ones, so the score asks a conditional question.
           mart.band_score(1 - fc.px_q50 / f.close::float8, 0.10, 0.40) AS sf
    FROM mart.features_daily f
    LEFT JOIN LATERAL (
        SELECT d.px_q50 FROM ml.dat_forecasts d JOIN ml.model_runs r USING (model_run_id)
        WHERE d.ticker = f.ticker AND d.origin = f.session_date AND d.scenario = 'lgbm_q10' AND d.horizon = 20
        ORDER BY r.created_at DESC LIMIT 1  -- the run the dashboard showed (the latest for the origin)
    ) fc ON true
    WHERE holdings > 0  -- no SOL, no treasury risk to score (e.g. SKYA after its 2026-10 sale)
) s;

-- Weights v2 (docs/analysis-plan.md C), fixed before validation. Two variants:
--   v2a: solvency 35, premium 30, dilution 20, market sensitivity 15
--   v2b: v2a plus the cost cushion (20), counted only when the company has net debt
-- Which version is shown is decided by datrisk.analysis.validate (ops.builds.risk_version).
INSERT INTO mart.risk_daily (
    entity_id, session_date, score_cushion, score_dilution, score_solvency, score_premium,
    score_sensitivity, risk_score, weights_version
)
WITH c AS (
    SELECT f.entity_id, f.session_date,
           -- SOL distance to the cover price: net cash 0; +50% or more 0; at the cover price 70;
           -- 50% below it (SOL worth half the net claims) 100
           CASE WHEN f.net_claims IS NULL THEN NULL
                WHEN f.net_claims <= 0 THEN 0
                WHEN f.cover_margin >= 0 THEN 70 * least(1, greatest(0, (0.5 - f.cover_margin) / 0.5))
                ELSE 70 + 30 * least(1, -f.cover_margin / 0.5) END AS sv,
           -- premium only: mNAV (EV) 1 or below 0, 3x 100. A discount is not scored as risk.
           mart.band_score(greatest(ln(f.mnav), 0)::float8, 0, ln(3)) AS sp,
           mart.band_score(f.sps_change_63, 0.10, -0.20) AS sd,
           mart.band_score(f.beta_60_shrunk, 1, 3) AS ss,
           CASE WHEN f.ltv > 0 THEN mart.band_score(f.cost_cushion::float8, 0.5, -0.75) END AS sc
    FROM mart.features_daily f
    WHERE f.holdings > 0
),
w AS (
    SELECT c.*, v.version, v.wv, v.wp, v.wd, v.ws, v.wc
    FROM c CROSS JOIN (VALUES ('v2a', 0.35, 0.30, 0.20, 0.15, 0.0),
                              ('v2b', 0.30, 0.25, 0.15, 0.10, 0.20)) v(version, wv, wp, wd, ws, wc)
)
SELECT entity_id, session_date,
       CASE WHEN wc > 0 THEN sc END, sd, sv, sp, ss,
       (coalesce(wv * sv, 0) + coalesce(wp * sp, 0) + coalesce(wd * sd, 0) + coalesce(ws * ss, 0)
        + coalesce(wc * sc, 0))
       / NULLIF((CASE WHEN sv IS NULL THEN 0 ELSE wv END) + (CASE WHEN sp IS NULL THEN 0 ELSE wp END)
                + (CASE WHEN sd IS NULL THEN 0 ELSE wd END) + (CASE WHEN ss IS NULL THEN 0 ELSE ws END)
                + (CASE WHEN sc IS NULL THEN 0 ELSE wc END), 0),
       version
FROM w;
