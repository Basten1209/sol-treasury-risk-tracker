-- 010_first_seen: when the pipeline first saw each treasury transaction in CoinGecko's history.
--
-- A transaction whose source URL carries no date and that no 8-K matches gets a fixed lag of ten
-- weekdays (etl.announcement), which hides a purchase CoinGecko already lists for two weeks. Once
-- CoinGecko lists it, it is public, so the first time a fetch returned it bounds when the market
-- could know: available_at = least(session after the announcement date, first_seen_at). Rows
-- loaded by the first backfill were all seen at once, long after their announcements, so the
-- bound never moves history earlier; it only matters for transactions that appear from now on.

ALTER TABLE core.treasury_transactions ADD COLUMN first_seen_at timestamptz;
