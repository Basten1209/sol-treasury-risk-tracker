# SOL Treasury Risk Tracker

A dashboard that tracks the risk of public companies holding SOL (digital asset treasury companies, "DATs").
For each company it builds daily time series of:

- **mNAV**: enterprise value (market cap + debt + preferred − cash) relative to the value of its SOL holdings.
- **Cost-basis cushion**: how far SOL can fall before holdings drop below cost.
- **Realized leverage**: rolling β of the stock against SOL.
- **Dilution vs. accumulation**: SOL per share over time.

It also forecasts how each company's stock price and premium (mNAV) may move under SOL price scenarios, using LightGBM for SOL covariates and Chronos-2 for the stock.

> **Status (2026-12-07): ingest.** The pipeline collects CoinGecko, SEC EDGAR, yfinance and Solana RPC data into PostgreSQL (raw JSONB, then normalized `core` tables), and a collector records the SOL spot price every minute. Metrics, risk scores, models and the dashboard are not built yet.
> The implementation plan (in Korean) is at [`docs/implementation-plan.md`](docs/implementation-plan.md); measured API formats are in [`docs/coingecko-api-catalog.md`](docs/coingecko-api-catalog.md).

## Hackathon

**Superteam Earn × CoinGecko, Long Tail: Analytics, Data & Media track.** This repository was created on 2026-12-07, during the hackathon build window (from 2026-12-01). All content here was built during the hackathon.

## Planned architecture

| Layer | Choice |
|---|---|
| Sources | CoinGecko API (public treasury holdings and transactions, SOL market data, Solana onchain pools), equity end-of-day prices, SEC EDGAR XBRL |
| Batch pipeline | Python on a GitHub Actions schedule ([`pipeline.yml`](.github/workflows/pipeline.yml)): ingest → ETL → SQL metrics → LightGBM → Chronos-2 → publish |
| Intraday prices | Scheduled jobs store 5-minute SOL prices (last 24 hours, twice a day) and 1-minute OHLCV for the SOL/USDC and DFDVx/SOL pools (hourly). An optional local collector samples the SOL spot price every minute |
| Storage | One PostgreSQL database stores raw API payloads as JSONB, run manifests, normalized prices, metrics, forecasts and scores |
| Dashboard | Next.js on Vercel. Reads PostgreSQL with a read-only role. Live prices come through a server-side CoinGecko proxy |

## How CoinGecko API is used

CoinGecko is the main data source. Every response is stored as JSONB in `raw.responses` and then normalized into `core` tables ([`pipeline/datrisk/ingest.py`](pipeline/datrisk/ingest.py), [`pipeline/datrisk/etl.py`](pipeline/datrisk/etl.py)). Measured response formats and quirks are in [`docs/coingecko-api-catalog.md`](docs/coingecko-api-catalog.md).

| Endpoint | Stored as | Used for |
|---|---|---|
| `/companies/public_treasury/solana` | `core.treasury_company_snapshots` | All public companies holding SOL |
| `/public_treasury/{entity_id}` | `core.treasury_snapshots` | Holdings, cost basis, CoinGecko's own mNAV (reference only) |
| `/public_treasury/{entity_id}/transaction_history` | `core.treasury_transactions` | Every purchase and sale, the source of the holdings history |
| `/coins/{id}/market_chart/range`, `/coins/{id}/market_chart` | `core.coin_prices` | SOL hourly (US close alignment), SOL/BTC daily since 2020, 5-minute SOL |
| `/simple/price` | `core.coin_prices` (spot) | SOL every 60 seconds |
| `/coins/{id}/ohlc/range` | `core.coin_ohlc_daily` | Realized volatility |
| `/global` | `core.market_snapshots` | Market regime features, fear and greed index |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | `core.onchain_ohlcv` | SOL/USDC and DFDVx/SOL candles (second to day) |

## How Solana is used

_Planned. This section will be completed when implemented._ The dashboard will use onchain Solana data: 24/7 prices and liquidity of tokenized DAT stocks (DFDVx), and the exchange rates of liquid staking tokens issued by treasury companies (dfdvSOL, fwdSOL), read directly from their stake pool accounts over Solana RPC ([`scripts/probe_lst_rpc.py`](scripts/probe_lst_rpc.py)).

## Setup

Requirements: [uv](https://docs.astral.sh/uv/), Docker, Node.js 22.

```bash
cp .env.example .env            # fill in your own keys; never commit .env or any API key
docker compose up -d --wait     # local PostgreSQL 17
uv sync
uv run datrisk migrate          # apply db/migrations
uv run datrisk load-companies   # load config/companies.yaml
uv run datrisk ingest --backfill  # full history from all sources (about 100 requests, 1 minute)
uv run datrisk report           # row counts and time ranges of the core tables
uv run pytest                   # set DATRISK_TEST_DATABASE_URL to also run the database tests
```

`uv run datrisk ingest` without `--backfill` re-fetches recent windows; `--only treasury,market,onchain,sec,equities,lst` limits the sources. `uv run datrisk etl` rebuilds every `core` row from the stored raw payloads. The SOL spot collector runs in Docker locally (`docker compose --profile collector up -d --build`) and on a GCP VM in production; see [`deploy/README.md`](deploy/README.md) for Neon, the VM and costs.

Dashboard: `cd web && npm install && npm run dev`.

Data probes write to the gitignored `data/local/`:

| Command | What it checks |
|---|---|
| `python3 scripts/probe_coingecko.py` | Every CoinGecko endpoint the plan uses, with a field-level format summary |
| `python3 scripts/probe_sec.py` | SEC EDGAR CIKs, balance-sheet XBRL tags, 8-K/6-K filing dates. Needs `SEC_USER_AGENT` with a contact email |
| `uv run python scripts/probe_lst_rpc.py` | LST/SOL exchange rates from the dfdvSOL and fwdSOL stake pools |

## Attribution and disclaimer

Market and treasury data will be provided by [CoinGecko](https://www.coingecko.com/) and attributed wherever shown. Nothing in this project is financial advice.
