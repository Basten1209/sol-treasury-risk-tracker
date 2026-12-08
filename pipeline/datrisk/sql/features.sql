-- mart.features_daily: one row per company and NYSE session from its pivot date
-- to the latest equity session (plan 7). Every input is taken as of the session
-- close: only rows with available_at <= close_utc are visible.
INSERT INTO mart.features_daily (
    entity_id, session_date, ticker, close, split_ratio, shares, shares_source, shares_as_of,
    market_cap, debt, preferred, cash, bs_as_of, ev, holdings, holdings_as_of, sol_usclose, nav,
    mnav, mnav_mcap, sol_per_share, avg_cost, cost_source, cost_as_of, cost_cushion, unrealized_pct,
    r_px, r_sol, beta_30, beta_60, beta_90, downside_beta_60, corr_60, vol_ratio_60,
    dilution_63, accumulation_63, sps_change_63, flags,
    holdings_source, net_claims, ltv, cover_px, cover_margin, locked_share, cover_px_liquid,
    equity_elasticity, beta_60_se, beta_60_shrunk
)
WITH eq AS (
    -- split_index: product of all split ratios up to the session, to rescale share counts
    SELECT ticker, session_date, close, split_ratio,
           exp(sum(ln(split_ratio)) OVER (PARTITION BY ticker ORDER BY session_date)) AS split_index
    FROM core.equity_prices_daily
),
-- Share counts with the time each one is first believed. Yahoo's history has one-day errors (UPXI
-- 37.9M -> 95.5M -> 45.2M in June 2025), so a Yahoo count that jumps by more than 1.5x from the
-- one before is held for up to three days: if another observation arrives in that time it decides
-- (within 1.2x: believed from then; otherwise never), and if none does the count is believed once
-- the three days are up. The decision uses only what was known by then, so a rebuild cannot change
-- it. A real change costs at most three days; a blip in a daily series never shows. SEC
-- cover-page and manual counts are taken as filed.
share_obs AS (
    SELECT o.ticker, o.source, o.as_of, o.shares, o.available_at,
           CASE WHEN o.source <> 'yfinance' OR o.prev IS NULL OR abs(ln(o.shares / o.prev)) <= ln(1.5)
                    THEN o.available_at
                WHEN o.nxt_available_at IS NULL OR o.nxt_available_at > o.available_at + interval '3 days'
                    THEN o.available_at + interval '3 days'
                WHEN abs(ln(o.nxt / o.shares)) <= ln(1.2) THEN greatest(o.available_at, o.nxt_available_at)
           END AS usable_at
    FROM (
        SELECT so.*,
               lag(so.shares) OVER w AS prev,
               lead(so.shares) OVER w AS nxt,
               lead(so.available_at) OVER w AS nxt_available_at
        FROM core.shares_outstanding so
        WHERE so.shares > 0
        WINDOW w AS (PARTITION BY so.ticker, so.source ORDER BY so.as_of)
    ) o
    UNION ALL
    SELECT ticker, 'manual', as_of, shares, available_at, available_at FROM core.manual_shares
),
-- The session the table ends on. A bar counts only if it was fetched after its session closed (an
-- intraday price is not a close). The table ends on the latest session that has a bar for every
-- core company still reporting, i.e. with a bar in the two most recent sessions: one company's
-- bar arriving ahead of the others does not publish a session the rest cannot fill, and a company
-- whose bars stop for good holds the table back for one session, not forever.
core_bars AS (
    SELECT p.ticker, p.session_date
    FROM core.equity_prices_daily p
    JOIN core.companies pc USING (ticker)
    JOIN mart.sessions ps USING (session_date)
    WHERE pc.cohort = 'core' AND p.close IS NOT NULL AND ps.close_utc <= now() AND p.fetched_at >= ps.close_utc
),
reporting AS (
    SELECT DISTINCT ticker FROM core_bars
    WHERE session_date IN (SELECT DISTINCT session_date FROM core_bars ORDER BY session_date DESC LIMIT 2)
),
asof_cap AS (
    SELECT coalesce(
        (SELECT max(d) FROM (
             SELECT b.session_date AS d FROM core_bars b JOIN reporting USING (ticker)
             GROUP BY b.session_date
             HAVING count(*) = (SELECT count(*) FROM reporting)
         ) complete),
        -- no core company has a usable bar (a fresh database): whatever has closed
        (SELECT max(p.session_date) FROM core.equity_prices_daily p
         JOIN mart.sessions ps USING (session_date)
         WHERE ps.close_utc <= now() AND p.fetched_at >= ps.close_utc)
    ) AS session_date
),
base AS (
    SELECT c.entity_id, c.ticker, s.session_date, s.close_utc, e.close, e.split_ratio
    FROM core.companies c
    JOIN mart.sessions s
      ON s.session_date >= c.pivot_date
     AND s.session_date <= (SELECT session_date FROM asof_cap)
    LEFT JOIN eq e ON e.ticker = c.ticker AND e.session_date = s.session_date
),
asof AS (
    SELECT b.*,
           sol.price_usd AS sol_usclose,
           h.holding_balance AS holdings,
           h.as_of AS holdings_as_of,
           h.source AS holdings_source,
           lk.locked_share,
           sh.shares AS shares_reported,
           sh.source AS shares_source,
           sh.as_of AS shares_as_of,
           held.shares AS shares_held_back,
           coalesce(si_now.split_index, 1) AS split_index_now,
           coalesce(si_then.split_index, 1) AS split_index_then,
           coalesce(hs.holding_balance, 0) AS holdings_at_shares_asof,
           bs.as_of AS bs_as_of,
           bs.currency AS bs_currency,
           bs.debt_total + coalesce(mb.debt, 0) AS debt,
           bs.preferred + coalesce(mb.preferred, 0) AS preferred,
           -- cash already spent on SOL after the balance-sheet date would otherwise count twice
           -- (subtracted as cash, added again as SOL); sales add their proceeds back
           greatest(bs.cash + coalesce(mb.cash, 0) - coalesce(sp.spent, 0), 0) AS cash,
           bs.cash + coalesce(mb.cash, 0) AS cash_reported,
           coalesce(sp.spent, 0) AS spent_after_bs,
           cost.avg_cost,
           cost.source AS cost_source,
           cost.as_of AS cost_as_of,
           cost.coverage AS cost_coverage,
           bs.missing_tags AS bs_missing_tags,
           mb.manual_from,
           snap.cg_m_nav
    FROM base b
    -- SOL at the US close: the latest aggregated price at or before the close, at most 1 hour old (plan 5.5)
    LEFT JOIN LATERAL (
        SELECT price_usd FROM core.coin_prices p
        WHERE p.coin_id = 'solana' AND p.series IN ('hourly', '5m', 'spot')
          AND p.source_ts <= b.close_utc AND p.source_ts > b.close_utc - interval '1 hour'
        ORDER BY p.source_ts DESC LIMIT 1
    ) sol ON true
    -- holdings: balance after the latest transaction already announced, or the SOL count in a
    -- 10-Q/10-K filed since, for companies whose XBRL units count SOL (CoinGecko can lag a quarter)
    LEFT JOIN LATERAL (
        SELECT holding_balance, as_of, source FROM (
            SELECT t.holding_balance, t.tx_date AS as_of, 'coingecko' AS source, t.available_at, 0 AS prio
            FROM core.treasury_transactions t
            WHERE t.entity_id = b.entity_id AND t.coin_id = 'solana' AND t.available_at <= b.close_utc
            UNION ALL
            SELECT q.sol_units, q.period_end, 'xbrl', q.available_at, 1
            FROM mart.crypto_quarters q
            WHERE q.ticker = b.ticker AND q.units_source = 'xbrl' AND q.available_at <= b.close_utc
        ) x
        -- two purchases on one day: the larger balance is the later one (same rule as hs below)
        ORDER BY x.as_of DESC, x.prio, x.available_at DESC, x.holding_balance DESC LIMIT 1
    ) h ON true
    LEFT JOIN LATERAL (
        SELECT q.locked_share FROM mart.crypto_quarters q
        WHERE q.ticker = b.ticker AND q.locked_share IS NOT NULL AND q.available_at <= b.close_utc
        ORDER BY q.period_end DESC LIMIT 1
    ) lk ON true
    -- shares: the most recent count from any source; manual > SEC > yfinance on the same date
    LEFT JOIN LATERAL (
        SELECT s.shares, s.source, s.as_of FROM share_obs s
        WHERE s.ticker = b.ticker AND s.usable_at <= b.close_utc
        ORDER BY s.as_of DESC,
                 CASE s.source WHEN 'manual' THEN 0 WHEN 'sec' THEN 1 WHEN 'yfinance' THEN 2 ELSE 3 END
        LIMIT 1
    ) sh ON true
    -- a newer count that is known but still held back as an unconfirmed jump
    LEFT JOIN LATERAL (
        SELECT s.shares FROM share_obs s
        WHERE s.ticker = b.ticker AND s.available_at <= b.close_utc AND s.as_of > sh.as_of
          AND (s.usable_at IS NULL OR s.usable_at > b.close_utc)
        ORDER BY s.as_of DESC LIMIT 1
    ) held ON true
    -- holdings on the date the share count refers to: a much larger balance now means the
    -- count predates a capital raise (e.g. a PIPE that closed between filings)
    LEFT JOIN LATERAL (
        SELECT holding_balance FROM core.treasury_transactions t
        WHERE t.entity_id = b.entity_id AND t.coin_id = 'solana' AND t.tx_date <= sh.as_of
        ORDER BY t.tx_date DESC, t.holding_balance DESC LIMIT 1
    ) hs ON true
    LEFT JOIN LATERAL (
        SELECT split_index FROM eq WHERE eq.ticker = b.ticker AND eq.session_date <= b.session_date
        ORDER BY eq.session_date DESC LIMIT 1
    ) si_now ON true
    LEFT JOIN LATERAL (
        SELECT split_index FROM eq WHERE eq.ticker = b.ticker AND eq.session_date <= sh.as_of
        ORDER BY eq.session_date DESC LIMIT 1
    ) si_then ON true
    -- balance sheet: latest SEC filing, plus manual items for the same balance-sheet date
    LEFT JOIN LATERAL (
        SELECT as_of, currency, debt_total, preferred, cash,
               (SELECT jsonb_agg(key) FROM jsonb_each(xbrl_tags) WHERE value = 'null'::jsonb) AS missing_tags
        FROM core.balance_sheet
        WHERE ticker = b.ticker AND source = 'sec' AND available_at <= b.close_utc
        ORDER BY as_of DESC LIMIT 1
    ) bs ON true
    LEFT JOIN LATERAL (
        SELECT sum(coalesce(sign(t.holding_net_change) * abs(t.value_usd), t.holding_net_change * dp.price_usd)) AS spent
        FROM core.treasury_transactions t
        LEFT JOIN core.coin_prices dp
          ON dp.coin_id = 'solana' AND dp.series = 'daily' AND dp.source_ts = t.tx_date::timestamp AT TIME ZONE 'UTC'
        WHERE t.entity_id = b.entity_id AND t.coin_id = 'solana' AND t.tx_date > bs.as_of
          AND t.available_at <= b.close_utc
    ) sp ON true
    -- manual items (company-specific XBRL tags): the latest entry per label on or before the
    -- balance-sheet date. An item carries forward to later balance sheets until a newer entry
    -- replaces it (value 0 ends it); matching the date exactly would drop it from EV the day the
    -- next 10-Q arrives. manual_from marks rows that rest on a carried-forward entry.
    LEFT JOIN LATERAL (
        SELECT sum(value) FILTER (WHERE item = 'debt') AS debt,
               sum(value) FILTER (WHERE item = 'preferred') AS preferred,
               sum(value) FILTER (WHERE item = 'cash') AS cash,
               min(as_of) FILTER (WHERE value <> 0) AS manual_from
        FROM (
            SELECT DISTINCT ON (m.item, m.label) m.item, m.value, m.as_of
            FROM core.manual_balance_sheet m
            WHERE m.ticker = b.ticker AND m.as_of <= bs.as_of AND m.available_at <= b.close_utc
            ORDER BY m.item, m.label, m.as_of DESC
        ) latest
    ) mb ON true
    -- average cost per SOL: manual > latest usable 10-Q/10-K cost basis (mart.crypto_quarters)
    -- rolled forward with later priced purchases > CoinGecko entity figure > weighted average of
    -- the purchases whose value is known. CoinGecko's per-transaction average_entry_value_usd is
    -- the price of that purchase, not a running average, so it is not used directly.
    LEFT JOIN LATERAL (
        SELECT avg_cost, source, as_of, coverage FROM (
            SELECT avg_cost_usd AS avg_cost, 'manual' AS source, as_of, 1.0 AS coverage, 0 AS prio
            FROM core.manual_cost_basis WHERE ticker = b.ticker AND available_at <= b.close_utc
            UNION ALL
            SELECT (q.cost_usd + coalesce(a.v, 0)) / NULLIF(q.sol_units + coalesce(a.qp, 0), 0),
                   'sec_filing', greatest(q.period_end, a.last_tx),
                   (q.sol_units + coalesce(a.qp, 0)) / NULLIF(q.sol_units + coalesce(a.qa, 0), 0),
                   1
            FROM (SELECT * FROM mart.crypto_quarters
                  WHERE ticker = b.ticker AND cost_usable AND available_at <= b.close_utc
                  ORDER BY period_end DESC LIMIT 1) q
            LEFT JOIN LATERAL (
                SELECT sum(t.value_usd) AS v,
                       sum(t.holding_net_change) FILTER (WHERE t.value_usd IS NOT NULL) AS qp,
                       sum(t.holding_net_change) AS qa,
                       max(t.tx_date) AS last_tx
                FROM core.treasury_transactions t
                WHERE t.entity_id = b.entity_id AND t.coin_id = 'solana' AND t.type = 'buy'
                  AND t.tx_date > q.period_end AND t.available_at <= b.close_utc
            ) a ON true
            UNION ALL
            SELECT avg_entry_usd, 'coingecko_entity', fetched_at::date, 1.0, 2
            FROM core.treasury_snapshots
            WHERE entity_id = b.entity_id AND coin_id = 'solana' AND avg_entry_usd IS NOT NULL
              AND fetched_at <= b.close_utc
            UNION ALL
            SELECT sum(value_usd) / NULLIF(sum(holding_net_change) FILTER (WHERE value_usd IS NOT NULL), 0),
                   'transactions', max(tx_date),
                   sum(holding_net_change) FILTER (WHERE value_usd IS NOT NULL) / NULLIF(sum(holding_net_change), 0),
                   3
            FROM core.treasury_transactions
            WHERE entity_id = b.entity_id AND coin_id = 'solana' AND type = 'buy' AND available_at <= b.close_utc
        ) c
        WHERE c.avg_cost IS NOT NULL
        ORDER BY c.prio, c.as_of DESC
        LIMIT 1
    ) cost ON true
    LEFT JOIN LATERAL (
        SELECT cg_m_nav FROM core.treasury_snapshots
        WHERE entity_id = b.entity_id AND coin_id = 'solana' AND fetched_at <= b.close_utc
        ORDER BY fetched_at DESC LIMIT 1
    ) snap ON true
),
lvl AS (
    SELECT a.*,
           a.shares_reported * a.split_index_now / a.split_index_then AS shares,
           -- share count older than a 3x jump in holdings: market cap and everything per share is unknown
           coalesce(a.holdings, 0) > 3 * a.holdings_at_shares_asof AS shares_stale,
           CASE WHEN NOT coalesce(a.holdings, 0) > 3 * a.holdings_at_shares_asof
                THEN a.close * a.shares_reported * a.split_index_now / a.split_index_then END AS market_cap,
           a.holdings * a.sol_usclose AS nav,
           (a.bs_currency = 'USD' AND a.bs_as_of >= a.session_date - 200) AS bs_usable
    FROM asof a
),
val AS (
    SELECT l.*,
           -- a market cap under 0.15x the SOL held means the count still predates an issuance
           (l.market_cap / NULLIF(l.nav, 0) < 0.15) AS share_count_implausible,
           CASE WHEN l.market_cap / NULLIF(l.nav, 0) < 0.15 THEN NULL ELSE l.market_cap END AS mcap
    FROM lvl l
),
val2 AS (
    SELECT v.*,
           CASE WHEN v.bs_usable THEN v.mcap + v.debt + v.preferred - v.cash END AS ev,
           CASE WHEN NOT v.shares_stale AND v.mcap IS NOT NULL THEN v.holdings / NULLIF(v.shares, 0) END AS sps
    FROM val v
),
ret AS (
    SELECT v.*,
           CASE WHEN v.nav > 0 AND v.ev > 0 THEN v.ev / v.nav END AS mnav_raw,
           ln(NULLIF(v.close * v.split_ratio, 0)
              / NULLIF(lag(v.close) OVER (PARTITION BY v.entity_id ORDER BY v.session_date), 0))::float8 AS r_px,
           ln(NULLIF(v.sol_usclose, 0)
              / NULLIF(lag(v.sol_usclose) OVER (PARTITION BY v.entity_id ORDER BY v.session_date), 0))::float8 AS r_sol,
           -- 63 sessions ago, restated on today's share basis: without this a split in between
           -- would read as issuance (a 7-for-1 split as ln 7 of dilution for 63 sessions)
           lag(v.shares / v.split_index_now, 63) OVER (PARTITION BY v.entity_id ORDER BY v.session_date)
               * v.split_index_now AS shares_63,
           lag(v.holdings, 63) OVER (PARTITION BY v.entity_id ORDER BY v.session_date) AS holdings_63,
           lag(v.sps * v.split_index_now, 63) OVER (PARTITION BY v.entity_id ORDER BY v.session_date)
               / v.split_index_now AS sps_63
    FROM val2 v
),
win AS (
    SELECT r.*,
           regr_count(r_px, r_sol) OVER w30 AS n30,
           regr_slope(r_px, r_sol) OVER w30 AS b30,
           regr_count(r_px, r_sol) OVER w60 AS n60,
           regr_slope(r_px, r_sol) OVER w60 AS b60,
           regr_sxx(r_px, r_sol) OVER w60 AS sxx60,
           regr_syy(r_px, r_sol) OVER w60 AS syy60,
           regr_sxy(r_px, r_sol) OVER w60 AS sxy60,
           regr_count(r_px, r_sol) OVER w90 AS n90,
           regr_slope(r_px, r_sol) OVER w90 AS b90,
           count(*) FILTER (WHERE r_sol < 0 AND r_px IS NOT NULL) OVER w60 AS n60_down,
           regr_slope(r_px, r_sol) FILTER (WHERE r_sol < 0) OVER w60 AS b60_down,
           corr(r_px, r_sol) OVER w60 AS c60,
           stddev_samp(r_px) OVER w60 / NULLIF(stddev_samp(r_sol) OVER w60, 0) AS vr60
    FROM ret r
    WINDOW w30 AS (PARTITION BY entity_id ORDER BY session_date ROWS BETWEEN 29 PRECEDING AND CURRENT ROW),
           w60 AS (PARTITION BY entity_id ORDER BY session_date ROWS BETWEEN 59 PRECEDING AND CURRENT ROW),
           w90 AS (PARTITION BY entity_id ORDER BY session_date ROWS BETWEEN 89 PRECEDING AND CURRENT ROW)
),
fin AS (
    SELECT w.*,
           CASE WHEN n60 >= 20 THEN b60 END AS beta60,
           -- OLS standard error of the 60-session slope
           CASE WHEN n60 >= 20 AND sxx60 > 0
                THEN sqrt(greatest(syy60 - b60 * sxy60, 0) / ((n60 - 2) * sxx60)) END AS se60,
           -- debt + preferred - cash, only where the balance sheet is usable (same rule as EV)
           CASE WHEN bs_usable THEN debt + preferred - cash END AS q
    FROM win w
)
SELECT
    entity_id, session_date, ticker, close, split_ratio, shares, shares_source, shares_as_of,
    mcap, debt, preferred, cash, bs_as_of, ev, holdings, holdings_as_of, sol_usclose, nav,
    CASE WHEN mnav_raw BETWEEN 0.05 AND 20 THEN mnav_raw END,
    CASE WHEN nav > 0 THEN mcap / nav END,
    sps, avg_cost, cost_source, cost_as_of,
    -- below half coverage the cost basis is not estimated (plan 13: show N/A)
    CASE WHEN cost_coverage >= 0.5 THEN 1 - avg_cost / NULLIF(sol_usclose, 0) END,
    CASE WHEN cost_coverage >= 0.5 THEN sol_usclose / NULLIF(avg_cost, 0) - 1 END,
    r_px, r_sol,
    CASE WHEN n30 >= 15 THEN b30 END,
    beta60,
    CASE WHEN n90 >= 30 THEN b90 END,
    CASE WHEN n60_down >= 10 THEN b60_down END,
    CASE WHEN n60 >= 20 THEN c60 END,
    CASE WHEN n60 >= 20 THEN vr60 END,
    ln(NULLIF(shares, 0) / NULLIF(shares_63, 0))::float8,
    ln(NULLIF(holdings, 0) / NULLIF(holdings_63, 0))::float8,
    ln(NULLIF(sps, 0) / NULLIF(sps_63, 0))::float8,
    jsonb_strip_nulls(jsonb_build_object(
        'price_missing', CASE WHEN close IS NULL THEN true END,
        'sol_missing', CASE WHEN sol_usclose IS NULL THEN true END,
        'shares_age_days', session_date - shares_as_of,
        'bs_age_days', session_date - bs_as_of,
        'bs_currency', CASE WHEN bs_currency <> 'USD' THEN bs_currency END,
        'bs_stale', CASE WHEN bs_as_of < session_date - 200 THEN true END,
        'cost_age_days', session_date - cost_as_of,
        'holdings_age_days', session_date - holdings_as_of,
        'cost_coverage', CASE WHEN cost_coverage < 1 THEN round(cost_coverage, 2) END,
        'bs_missing_tags', bs_missing_tags,
        'manual_carried_from', CASE WHEN manual_from < bs_as_of THEN manual_from END,
        'mnav_out_of_range', CASE WHEN mnav_raw NOT BETWEEN 0.05 AND 20 THEN round(mnav_raw, 3) END,
        'ev_nonpositive', CASE WHEN bs_usable AND ev <= 0 THEN true END,
        'shares_predate_raise', CASE WHEN shares_stale THEN true END,
        'share_count_implausible', CASE WHEN share_count_implausible THEN true END,
        'cash_spent_on_sol', CASE WHEN spent_after_bs <> 0 THEN round(spent_after_bs) END,
        -- more SOL bought since the balance sheet than it had cash: paid for with shares or debt
        -- that no filing shows yet, so net debt may be understated until the next one
        'sol_bought_beyond_cash', CASE WHEN bs_currency = 'USD' AND spent_after_bs > cash_reported
                                       THEN round(spent_after_bs - cash_reported) END,
        'shares_jump_pending', round(shares_held_back),
        'cg_m_nav', cg_m_nav
    )),
    holdings_source,
    q,
    (q / NULLIF(nav, 0))::float8,
    q / NULLIF(holdings, 0),
    (1 - q / NULLIF(holdings, 0) / NULLIF(sol_usclose, 0))::float8,
    locked_share,
    q / NULLIF(holdings * (1 - coalesce(locked_share, 0)), 0),
    CASE WHEN ev > 0 AND mcap > 0 THEN (ev / mcap)::float8 END,
    se60,
    -- shrink toward 1 with a normal prior of sd 0.5: weight on the estimate = 0.25 / (0.25 + se^2)
    CASE WHEN beta60 IS NOT NULL AND se60 IS NOT NULL
         THEN (0.25 * beta60 + se60 * se60) / (0.25 + se60 * se60) END
FROM fin;
