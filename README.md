# SOL Treasury Risk Tracker

A dashboard that tracks the risk of public companies holding SOL (digital asset treasury companies, "DATs").
For each company it builds daily time series of:

- **mNAV**: enterprise value (market cap + debt + preferred − cash) relative to the value of its SOL holdings, next to the market-cap version.
- **Cover price**: the SOL price at which the SOL held is worth exactly the company's net debt, with and without locked SOL. Below it, selling every SOL would not repay what the company owes (UPXI today).
- **SOL vs cost**: how far SOL is above or below the average purchase price, from disclosed purchases or the cost basis in 10-Q/10-K filings.
- **Sensitivity**: rolling β of the stock against SOL at the US close, with its 95% interval, next to the β the balance sheet implies (EV ÷ market cap).
- **Dilution vs. accumulation**: SOL per share over time.

It also shows how each company's share price and mNAV may move under SOL price scenarios (Chronos-2, conditioned on ten SOL paths), whether the DFDVx price on Solana anticipates DFDV's Monday open, and publishes the tests that say how far to trust each of these.

> **Live: https://sol-treasury-risk-tracker.vercel.app** · Status (2026-12-07): running in production. GitHub Actions ingests on a schedule into Neon PostgreSQL (hourly DEX candles, crypto twice a day, the full close-of-day build with forecasts on weekdays, SEC filings, backtest and a backup on Sundays), and the dashboard on Vercel reads it with a read-only role. Setup is in [`deploy/README.md`](deploy/README.md).
> The implementation plan (in Korean) is at [`docs/implementation-plan.md`](docs/implementation-plan.md); measured API formats are in [`docs/coingecko-api-catalog.md`](docs/coingecko-api-catalog.md).

| Overview | Company: cover price and filings |
|---|---|
| ![Overview risk table](docs/screenshots/overview.png) | ![UPXI company page with its SOL cover price](docs/screenshots/company.png) |
| **Stress test** | **Onchain (Solana)** |
| ![Stress test matrix](docs/screenshots/stress.png) | ![Onchain page](docs/screenshots/onchain.png) |

## Hackathon

**Superteam Earn × CoinGecko, Long Tail: Analytics, Data & Media track.** This repository was created on 2026-12-07, during the hackathon build window (from 2026-12-01). All content here was built during the hackathon.

## Architecture

| Layer | Choice |
|---|---|
| Sources | CoinGecko API (public treasury holdings and transactions, SOL and BTC market data, Solana onchain pools), Solana RPC (LST stake pools), SEC EDGAR XBRL (balance sheets, crypto-asset cost and SOL counts) and filings, Yahoo Finance equity prices and share counts, DefiLlama (Solana network activity) |
| Batch pipeline | Python (`datrisk` CLI) on a GitHub Actions schedule ([`pipeline.yml`](.github/workflows/pipeline.yml)): ingest → ETL → SQL metrics and risk → LightGBM → Chronos-2 → publish |
| Intraday prices | Scheduled jobs store 5-minute SOL prices (last 24 hours, twice a day) and 1-minute OHLCV for the SOL/USDC and DFDVx/SOL pools (hourly). An optional local collector samples the SOL spot price every minute |
| Storage | One PostgreSQL database: raw API payloads as JSONB (`raw`), run logs (`ops`), normalized data (`core`), metrics (`mart`), forecasts and scores (`ml`) |
| Dashboard | Next.js 16 ([`web/`](web/)). Server components read PostgreSQL with a read-only role and cache for 5 minutes; live prices come through a server-side CoinGecko proxy |

Point-in-time correctness: every input carries the time the market could know it (the session after an announcement or filing), and metrics for a session use only inputs available by that session's close.

## How CoinGecko API is used

CoinGecko is the main data source. Every response is stored as JSONB in `raw.responses` and then normalized into `core` tables ([`pipeline/datrisk/ingest.py`](pipeline/datrisk/ingest.py), [`pipeline/datrisk/etl.py`](pipeline/datrisk/etl.py)). Measured response formats and quirks (for example CoinGecko's own `m_nav` follows a different definition, and missing values arrive as 0) are in [`docs/coingecko-api-catalog.md`](docs/coingecko-api-catalog.md).

| Endpoint | Stored as | Used for |
|---|---|---|
| `/companies/public_treasury/solana` | `core.treasury_company_snapshots` | All public companies holding SOL |
| `/public_treasury/{entity_id}` | `core.treasury_snapshots` | Holdings, cost basis, CoinGecko's own mNAV (reference only) |
| `/public_treasury/{entity_id}/transaction_history` | `core.treasury_transactions` | Every purchase and sale, the source of the holdings history and cost basis |
| `/coins/{id}/market_chart/range`, `/coins/{id}/market_chart` | `core.coin_prices` | SOL hourly (US close alignment), SOL/BTC daily since 2020 (SOL model), 5-minute SOL |
| `/coins/{id}/ohlc/range` | `core.coin_ohlc_daily` | Parkinson volatility features |
| `/simple/price` | `core.coin_prices` (spot), `/api/live` | Live SOL and DFDVx on the dashboard; optional 60-second collector |
| `/global` | `core.market_snapshots` | Market regime features, fear and greed index |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | `core.onchain_ohlcv` | SOL/USDC and DFDVx/SOL candles, second to day |

## How Solana is used

- **Tokenized treasury stock.** DFDVx, a tokenized DeFi Development share, trades 24/7 on Solana DEXes. The pipeline stores the largest DFDVx/SOL pool's daily, hourly and minute candles from CoinGecko's onchain API, and the Onchain page compares them with the Nasdaq close, so the stock can be read on weekends.
- **Treasury liquid staking tokens.** dfdvSOL and fwdSOL are the LSTs of DeFi Development and Forward Industries. Their SOL value is read directly from the Sanctum stake pool accounts with `getMultipleAccounts` and decoded from the SPL Stake Pool layout (`total_lamports / pool_token_supply`), because their market prices are stale or too thinly traded to use ([`pipeline/datrisk/etl.py`](pipeline/datrisk/etl.py), `parse_stake_pools`).
- **Minute-level SOL.** The Orca SOL/USDC pool's 1-minute candles stand in for an always-on price collector.
- **Network activity as a forecast input.** Daily Solana DEX volume, chain fees, stablecoin supply and TVL (DefiLlama, no key) were tested in 16 forms (levels, 7-vs-30-day momentum, 30- and 90-day changes, year over year) with `datrisk experiment`. In the LightGBM SOL model, DEX momentum and the 30-day changes of stablecoin supply and TVL in SOL cut the loss by 10% against market features alone (in all six windows), while fee momentum and every year-over-year form made it worse; that is still not enough to beat the random walk. In the share-price forecasts no form helped by more than the noise, not even the activity that actually happened. The Onchain and Methodology pages show the tests.

## Does the risk score work?

Every build tests each risk measure against what happened next: the Spearman correlation with the stock's maximum drawdown over the next 20 and 60 sessions, pooled over the four core companies, with a moving-block bootstrap interval ([`pipeline/datrisk/analysis.py`](pipeline/datrisk/analysis.py)). A composite score is shown only if it passes a rule fixed before testing (negative correlation, interval below zero, same sign at three of four companies). On data to 2026-12-04:

| Measure | ρ with next 20-session max drawdown (95% interval) | Companies with ρ < 0 | Passes |
|---|---|---|---|
| Risk score v1 (cost cushion, β, mNAV gap, dilution, forecast) | +0.25 [+0.15, +0.40] | 2 / 4 | no |
| Risk score v2a (solvency, premium, dilution, shrunk β) | −0.04 [−0.27, +0.15] | 1 / 4 | no |
| Risk score v2b (v2a + cost cushion when indebted) | −0.01 [−0.23, +0.20] | 1 / 4 | no |
| **mNAV (EV) alone** | **−0.39 [−0.54, −0.22]** | **4 / 4** | **yes** |

So the dashboard shows no composite score: it leads with mNAV and shows the cover price as a structural measure (the sample has no default to validate it against). The same step finds that a constant β of 1 predicts next quarter's β better than the measured β (mean absolute error 0.23 vs 0.35), and that DFDVx's weekend move anticipates the Monday gap (correlation 0.48 over 31 closures) only because it tracks SOL: out of sample it adds nothing beyond β × SOL's weekend move. The plan and full results are in [`docs/analysis-plan.md`](docs/analysis-plan.md).

## Forecasts and how far to trust them

LightGBM quantile models of SOL, with and without Solana network activity, are cross-validated against a random walk per quantile and used only where they win (on 2026-12-04 the random walk won all three quantiles, and the dashboard says so). Each core company's share price is then forecast under ten SOL paths: Chronos-2's quantiles averaged with a β line (last price + shrunk β × the SOL path, with a band from the residual volatility).

The average came out of `datrisk experiment` ([`pipeline/datrisk/experiments.py`](pipeline/datrisk/experiments.py)), which scores 29 Chronos-2 setups on 26 origins with the SOL path known: dropping each covariate, adding network activity in several forms, and switching the target from the log price to the daily return or to the excess return over β × SOL. At 20 sessions none beat the plain β line, which beat Chronos-2 alone by 14% (block-bootstrap interval below zero). The line wins for DFDV and UPXI and Chronos-2 for FWDI and HSDT; their average is within noise of the line at 20 sessions, best at 10, and close to the best for every company, so the dashboard publishes the average. Knowing the actual SOL path cuts the 20-session error by about half against a random walk, while forecasting without it does not beat the random walk. The dashboard therefore presents scenario-conditional forecasts and publishes the full backtest and every experiment on the Methodology page.

## Setup

Requirements: [uv](https://docs.astral.sh/uv/), Docker, Node.js 22.

```bash
cp .env.example .env              # fill in your own keys; never commit .env or any API key
docker compose up -d --wait       # local PostgreSQL 17
uv sync --extra ml                # add the ml extra for forecasts (torch, Chronos-2, LightGBM)
uv run datrisk migrate            # apply db/migrations
uv run datrisk ingest --backfill  # full history from all sources (about 100 requests, 1 minute)
uv run datrisk build              # as-of rules, SQL metrics and risk scores, quality gate, publish
uv run datrisk forecast           # SOL quantile paths, then Chronos-2 scenarios (downloads the model once)
uv run datrisk build              # risk scores pick up the forecast
uv run datrisk backtest           # optional: 26 weekly origins, ten variants
uv run datrisk experiment         # optional: covariate, transform and target ablations (about 30 minutes)
uv run datrisk grant-readonly     # dashboard role from DATABASE_URL_READONLY
cd web && npm install && npm run dev   # http://localhost:3000
```

Tests: `uv run pytest` (set `DATRISK_TEST_DATABASE_URL` to also run the database tests). `uv run datrisk report` prints row counts and time ranges; `uv run datrisk etl` rebuilds every `core` row from the stored raw payloads.

Data probes write to the gitignored `data/local/`:

| Command | What it checks |
|---|---|
| `python3 scripts/probe_coingecko.py` | Every CoinGecko endpoint the plan uses, with a field-level format summary |
| `python3 scripts/probe_sec.py` | SEC EDGAR CIKs, balance-sheet XBRL tags, 8-K/6-K filing dates. Needs `SEC_USER_AGENT` with a contact email |
| `uv run python scripts/probe_lst_rpc.py` | LST/SOL exchange rates from the dfdvSOL and fwdSOL stake pools |

## Attribution and disclaimer

Market, treasury and onchain data are provided by [CoinGecko](https://www.coingecko.com/) and attributed on every dashboard page. Filings come from SEC EDGAR, equity prices from Yahoo Finance, Solana network activity from [DefiLlama](https://defillama.com/chain/solana). Nothing in this project is financial advice.
