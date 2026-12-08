-- available_at: when the market could know each value (plan 5.6). Idempotent.

-- Holdings and cost from transactions: the session after the announcement date, or the moment
-- CoinGecko first listed the transaction if that came sooner (an estimated announcement date
-- must not hide what is already public).
UPDATE core.treasury_transactions
SET available_at = least(mart.next_open_after(announced_date), first_seen_at)
WHERE announced_date IS NOT NULL
  AND available_at IS DISTINCT FROM least(mart.next_open_after(announced_date), first_seen_at);

-- SEC filings: the session after the filing date.
UPDATE core.shares_outstanding
SET available_at = mart.next_open_after(filed_at)
WHERE source = 'sec' AND filed_at IS NOT NULL
  AND available_at IS DISTINCT FROM mart.next_open_after(filed_at);

UPDATE core.balance_sheet
SET available_at = mart.next_open_after(filed_at)
WHERE source = 'sec' AND filed_at IS NOT NULL
  AND available_at IS DISTINCT FROM mart.next_open_after(filed_at);

UPDATE core.crypto_asset_facts
SET available_at = mart.next_open_after(filed_at)
WHERE available_at IS DISTINCT FROM mart.next_open_after(filed_at);

-- yfinance share history: dated counts, usable from the next session after that date.
UPDATE core.shares_outstanding s
SET available_at = mart.next_open_after(s.as_of)
FROM raw.responses r
WHERE s.source = 'yfinance' AND r.raw_id = s.raw_id AND r.endpoint = 'shares_history'
  AND s.available_at IS DISTINCT FROM mart.next_open_after(s.as_of);

-- Snapshots (yfinance info): when we first saw that content.
UPDATE core.shares_outstanding s
SET available_at = r.first_fetched_at
FROM raw.responses r
WHERE s.source IN ('yfinance', 'coingecko') AND r.raw_id = s.raw_id AND r.endpoint <> 'shares_history'
  AND s.available_at IS DISTINCT FROM r.first_fetched_at;

UPDATE core.balance_sheet b
SET available_at = r.first_fetched_at
FROM raw.responses r
WHERE b.source = 'yfinance' AND r.raw_id = b.raw_id
  AND b.available_at IS DISTINCT FROM r.first_fetched_at;

-- Manual inputs: the session after the document date.
UPDATE core.manual_balance_sheet
SET available_at = mart.next_open_after(coalesce(filed_at, as_of))
WHERE available_at IS DISTINCT FROM mart.next_open_after(coalesce(filed_at, as_of));

UPDATE core.manual_shares
SET available_at = mart.next_open_after(coalesce(filed_at, as_of))
WHERE available_at IS DISTINCT FROM mart.next_open_after(coalesce(filed_at, as_of));

UPDATE core.manual_cost_basis
SET available_at = mart.next_open_after(coalesce(filed_at, as_of))
WHERE available_at IS DISTINCT FROM mart.next_open_after(coalesce(filed_at, as_of));

-- Equity prices: the session close (early closes included).
UPDATE core.equity_prices_daily e
SET available_at = s.close_utc
FROM mart.sessions s
WHERE s.session_date = e.session_date
  AND e.available_at IS DISTINCT FROM s.close_utc;
