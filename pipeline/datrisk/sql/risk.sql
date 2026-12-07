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
    SELECT entity_id, session_date,
           -- below cost is risky: +50% cushion scores 0, 75% under cost scores 100
           mart.band_score(cost_cushion::float8, 0.5, -0.75) AS sc,
           -- beta (or downside beta) of 1 scores 0, 3 or more scores 100
           mart.band_score(greatest(beta_60, downside_beta_60), 1, 3) AS sl,
           -- distance from mNAV 1 in either direction: 3x premium or 1/3 discount scores 100
           mart.band_score(abs(ln(mnav))::float8, 0, ln(3)) AS sm,
           -- SOL per share over 63 sessions: +10% scores 0, -20% scores 100
           mart.band_score(sps_change_63, 0.10, -0.20) AS sd,
           NULL::float8 AS sf
    FROM mart.features_daily
    WHERE holdings > 0  -- no SOL, no treasury risk to score (e.g. SKYA after its 2026-10 sale)
) s;
