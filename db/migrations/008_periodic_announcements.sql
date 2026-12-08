-- 008_periodic_announcements: a transaction dated at a quarter end is often not a trade but the
-- balance a 10-Q/10-K reports for that date. It is known when that report is filed, weeks after the
-- date CoinGecko gives it, so it gets its own announcement source (etl.derive_announcements).

ALTER TABLE core.treasury_transactions DROP CONSTRAINT treasury_transactions_announced_date_source_check;
ALTER TABLE core.treasury_transactions ADD CONSTRAINT treasury_transactions_announced_date_source_check
    CHECK (announced_date_source IN ('source_url', 'sec_filing', 'periodic_report', 'fixed_lag', 'manual'));
