-- 006_chain_activity: Solana network activity from DefiLlama (no key), used as forecast
-- covariates (docs/analysis-plan.md, I). One value per UTC day; a day is complete, and
-- usable, from 00:00 UTC of the next day. DefiLlama revises recent days, so the latest
-- payload wins (no point-in-time vintages).

ALTER TABLE raw.responses DROP CONSTRAINT responses_source_check;
ALTER TABLE raw.responses ADD CONSTRAINT responses_source_check
    CHECK (source IN ('coingecko', 'sec', 'yfinance', 'solana_rpc', 'defillama'));

CREATE TABLE core.chain_metrics_daily (
    chain        text NOT NULL,         -- solana
    metric       text NOT NULL,         -- dex_volume_usd | chain_fees_usd | stablecoins_usd | tvl_usd
    day          date NOT NULL,         -- UTC day the value covers
    value        numeric NOT NULL,
    available_at timestamptz NOT NULL,  -- start of the next UTC day
    raw_id       text REFERENCES raw.responses,
    PRIMARY KEY (chain, metric, day)
);
