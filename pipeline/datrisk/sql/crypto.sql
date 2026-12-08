-- mart.crypto_quarters: each company's crypto position at quarter ends from SEC XBRL facts
-- and manual 10-Q entries (docs/analysis-plan.md B). A manual fact replaces the XBRL fact
-- with the same tag and period. A filing cost basis is usable only when the same filing also
-- counts the SOL it covers (crypto_xbrl.units_are_sol) and fair value / (units x SOL price) is
-- near 1, or when it was entered by hand from the filing text. FWDI and DFDV report only part
-- of their SOL under these tags (the ratio falls to 0.4-0.6 as SOL moves into LSTs), so dividing
-- their cost by CoinGecko's balance would understate the cost per SOL; they stay transaction-based.
INSERT INTO mart.crypto_quarters (
    ticker, period_end, available_at, filed_at, source_url, cost_usd, cost_source, sol_units,
    units_source, cg_holdings, fair_value_usd, sol_price, fv_ratio, cost_per_sol, cost_usable,
    locked_units, locked_share
)
WITH f AS (
    SELECT x.*,
           row_number() OVER (PARTITION BY x.ticker, x.period_end, x.tag, x.unit
                              ORDER BY (x.source = 'manual') DESC, x.filed_at) AS rn,
           -- the document that first reported this quarter end, filing or hand entry: a later
           -- filing that tags one more fact for the same date (a prior-period comparative) must
           -- not hold the quarter back
           min(x.filed_at) OVER (PARTITION BY x.ticker, x.period_end) AS first_filed
    FROM core.crypto_asset_facts x
    WHERE x.available_at IS NOT NULL
),
cfg AS (
    SELECT c.ticker, c.entity_id,
           coalesce((c.config -> 'crypto_xbrl' ->> 'units_are_sol')::boolean, false) AS units_are_sol,
           coalesce(ARRAY(SELECT jsonb_array_elements_text(c.config -> 'crypto_xbrl' -> 'locked_tags')),
                    '{}'::text[]) AS locked_tags
    FROM core.companies c
),
p AS (
    SELECT f.ticker, f.period_end,
           max(f.value) FILTER (WHERE f.tag = 'CryptoAssetCost' AND f.unit = 'USD') AS cost_usd,
           max(f.source) FILTER (WHERE f.tag = 'CryptoAssetCost' AND f.unit = 'USD') AS cost_source,
           -- token counts: any unit that is not a currency or a stablecoin
           max(f.value) FILTER (WHERE f.tag = 'CryptoAssetNumberOfUnits' AND f.unit !~* '(usd|usdc|usdt)')
               AS units,
           max(f.value) FILTER (WHERE f.tag = 'CryptoAssetFairValue' AND f.unit = 'USD') AS fair_value,
           max(f.value) FILTER (WHERE f.tag = 'CryptoAssetNumberOfRestrictedUnits'
                                  AND f.unit !~* '(usd|usdc|usdt)') AS locked_units,
           max(f.value) FILTER (WHERE f.unit = 'USD' AND f.tag = ANY (cfg.locked_tags)) AS locked_fv,
           max(f.available_at) AS available_at,
           max(f.filed_at) AS filed_at,
           (array_agg(f.source_url ORDER BY f.filed_at DESC))[1] AS source_url
    FROM f JOIN cfg USING (ticker)
    WHERE f.rn = 1 AND (f.source = 'manual' OR f.filed_at = f.first_filed)
    GROUP BY f.ticker, f.period_end
),
q AS (
    SELECT p.*, cfg.units_are_sol,
           (SELECT t.holding_balance FROM core.treasury_transactions t
            WHERE t.entity_id = cfg.entity_id AND t.coin_id = 'solana' AND t.tx_date <= p.period_end
            ORDER BY t.tx_date DESC, t.holding_balance DESC LIMIT 1) AS cg_holdings,
           (SELECT d.price_usd FROM core.coin_prices d
            WHERE d.coin_id = 'solana' AND d.series = 'daily'
              AND d.source_ts <= (p.period_end + 1)::timestamp AT TIME ZONE 'UTC'
            ORDER BY d.source_ts DESC LIMIT 1) AS sol_price
    FROM p JOIN cfg USING (ticker)
),
u AS (
    SELECT q.*,
           CASE WHEN q.units_are_sol AND q.units > 0 THEN q.units ELSE q.cg_holdings END AS sol_units,
           CASE WHEN q.units_are_sol AND q.units > 0 THEN 'xbrl' ELSE 'coingecko' END AS units_source
    FROM q
)
SELECT ticker, period_end, available_at, filed_at, source_url, cost_usd, cost_source, sol_units,
       units_source, cg_holdings, fair_value, sol_price,
       (fair_value / NULLIF(sol_units * sol_price, 0))::float8,
       cost_usd / NULLIF(sol_units, 0),
       coalesce(cost_usd / NULLIF(sol_units, 0) BETWEEN 5 AND 1000
                AND (cost_source = 'manual'
                     OR (units_source = 'xbrl'
                         AND fair_value / NULLIF(sol_units * sol_price, 0) BETWEEN 0.8 AND 1.25)), false),
       coalesce(locked_units, locked_fv / NULLIF(sol_price, 0)),
       coalesce(locked_units / NULLIF(sol_units, 0), locked_fv / NULLIF(fair_value, 0))::float8
FROM u;
