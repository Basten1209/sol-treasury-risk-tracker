# SOL Treasury Risk Tracker

A dashboard that tracks the risk of public companies holding SOL (digital asset treasury companies, "DATs").
For each company it builds daily time series of:

- **mNAV**: what the market pays for the SOL a company holds, on market cap (the equity alone) and on enterprise value (market cap + debt + preferred − cash). The second is the first plus net debt ÷ SOL value.
- **Cover price**: the SOL price at which the SOL held is worth exactly the company's net debt, with and without locked SOL. Below it, selling every SOL would not repay what the company owes (UPXI today), and how often SOL has covered the distance to it within 4 and 12 weeks at today's volatility.
- **SOL vs cost**: how far SOL is above or below the average purchase price, from disclosed purchases or the cost basis in 10-Q/10-K filings.
- **Sensitivity**: rolling β of the stock against SOL at the US close, with its 95% interval, next to the β the balance sheet implies (EV ÷ market cap).
- **Dilution vs. accumulation**: SOL per share over time, restated across splits.

It also shows where each company's share price goes if SOL keeps its last year's drift (an AR(1) benchmark of SOL, stated as an assumption) and under fixed SOL moves, through one line: price × (SOL ratio)^β, whether the DFDVx price on Solana anticipates DFDV's Monday open, and publishes the tests that say how far to trust each of these.

> **Live: https://sol-treasury-risk-tracker.vercel.app** · Status (2026-12-07): running in production. GitHub Actions ingests on a schedule into Neon PostgreSQL (hourly DEX candles, crypto twice a day, the full close-of-day build with SEC filings and forecasts on weekdays, the backtest and a backup on Sundays), and the dashboard on Vercel reads it with a read-only role. Setup is in [`deploy/README.md`](deploy/README.md).
> The implementation plan (in Korean) is at [`docs/implementation-plan.md`](docs/implementation-plan.md); measured API formats are in [`docs/coingecko-api-catalog.md`](docs/coingecko-api-catalog.md).

| Overview: risk board | Company: mNAV, cover price, holdings |
|---|---|
| ![Overview with the risk board: mNAV and the SOL cover price of each company on shared axes](docs/screenshots/overview.png) | ![UPXI company page: mNAV, SOL against its cover price and average cost](docs/screenshots/company.png) |
| **Share price under SOL scenarios** | **Stress test** |
| ![DFDV scenario ladder and forecast fan](docs/screenshots/scenarios.png) | ![Stress test matrix with the model's elasticity to SOL](docs/screenshots/stress.png) |
| **Methodology: what anticipated drawdowns** | **Onchain (Solana)** |
| ![Validation forest plot of every risk measure](docs/screenshots/methodology.png) | ![Onchain page: DFDVx against DFDV, treasury LSTs, network activity](docs/screenshots/onchain.png) |

## Hackathon

**Superteam Earn × CoinGecko, Long Tail: Analytics, Data & Media track.** This repository was created on 2026-12-07, during the hackathon build window (from 2026-12-01). All content here was built during the hackathon.

## Architecture

| Layer | Choice |
|---|---|
| Sources | CoinGecko API (public treasury holdings and transactions, SOL and BTC market data, Solana onchain pools), Solana RPC (LST stake pools), SEC EDGAR XBRL (balance sheets, crypto-asset cost and SOL counts) and filings, Yahoo Finance equity prices and share counts, DefiLlama (Solana network activity) |
| Batch pipeline | Python (`datrisk` CLI) on a GitHub Actions schedule ([`pipeline.yml`](.github/workflows/pipeline.yml)): ingest → ETL → SQL metrics, validation and a quality gate → SOL benchmark (AR(1)) and LightGBM → β line per SOL path → publish |
| Intraday prices | Scheduled jobs store 5-minute SOL prices (last 24 hours, twice a day) and 1-minute OHLCV for the SOL/USDC and DFDVx/SOL pools (hourly). An optional local collector samples the SOL spot price every minute |
| Storage | One PostgreSQL database: raw API payloads as JSONB (`raw`), run logs (`ops`), normalized data (`core`), metrics (`mart`), forecasts and scores (`ml`) |
| Dashboard | Next.js 16 ([`web/`](web/)) reads PostgreSQL through a read-only role with a five-minute cache. A server-side CoinGecko proxy supplies live quotes. The UI uses IBM Carbon, IBM Plex, Base UI, shadcn/ui, Tailwind CSS and D3. [Design licenses and notices](web/public/design-licenses.txt) |

Point-in-time correctness: every input carries the time the market could know it (the session after an announcement or filing; a quarter-end balance at the filing that reports it; a balance sheet as first filed), and metrics for a session use only inputs available by that session's close.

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

## What anticipates drawdowns?

Every build tests each risk measure against what happened next: the Spearman correlation with the stock's maximum drawdown over the next 20 and 60 sessions, pooled over the four core companies, with a moving-block bootstrap interval ([`pipeline/datrisk/analysis.py`](pipeline/datrisk/analysis.py)). A composite score is shown only if it passes a rule fixed before testing (negative correlation, interval below zero, same sign at three of four companies). On data to 2026-12-07, after the corrections listed below:

| Measure | ρ with next 20-session max drawdown (95% interval) | Companies with ρ < 0 | 20 sessions | 60 sessions |
|---|---|---|---|---|
| Risk score v1 (cost cushion, β, mNAV gap, dilution, forecast) | +0.26 [+0.16, +0.41] | 2 / 4 | no | no |
| Risk score v2a (solvency, premium, dilution, shrunk β) | +0.02 [−0.18, +0.22] | 0 / 4 | no | no |
| Risk score v2b (v2a + cost cushion when indebted) | +0.07 [−0.13, +0.26] | 0 / 4 | no | no |
| mNAV (EV) alone | −0.28 [−0.44, −0.13] | 3 / 4 | yes | no (2 / 4) |
| **mNAV (market cap) alone** | **−0.35 [−0.59, −0.17]** | **4 / 4** | **yes** | **yes (−0.43, 4 / 4)** |

So the dashboard shows no composite score. It orders companies by distance to the cover price (a structural measure: the sample has no default to validate it against) and shows both mNAVs, marked with what the test said. Which mNAV leads is read from this table at render time, not written into the pages.

Three further results turn those signs into sizes, each computed in the build and shown on the Methodology page:

- **mNAV is a dose-response, above about 0.75×.** The median next-20-session maximum drawdown was −22% when market-cap mNAV was under 0.5×, −23% at 0.5–0.75×, −32% at 0.75–1×, −36% at 1–1.5×, −44% at 1.5–3× and −54% at 3× or more. All four companies are in the two lowest bands today.
- **mNAV (EV) = mNAV (market cap) + net debt ÷ SOL value.** The leverage term moves the wrong way in this sample (debt weighs more after SOL has already fallen), which is why the EV version is the weaker predictor although it is the right measure of what the whole company is valued at.
- **How much of each stock is SOL.** Over the last 60 sessions SOL explained 79% of FWDI's daily variance, 63% of HSDT's, 59% of DFDV's and 53% of UPXI's (R²), and 13% of SKYA's, which sold its SOL in October.
- **How likely SOL is to reach a cover price.** The distance is expressed in SOL's own volatility units, d = |ln(SOL ÷ cover)| ÷ (σ₃₀ √h), and the probability is the share of all h-day windows since 2020 in which SOL moved at least d. On 2026-12-07, after a 16% fall in SOL on 2026-12-04 had lifted σ₃₀ from 3.3% to 4.6% a day: DFDV's cover price ($49, SOL −17%) was reached within 12 weeks in 54% of such windows; SOL rose the 53% that UPXI needs to be back above its own in 37%. A Gaussian random walk (2Φ(−d)) is too low far from the barrier by several times; out of sample (weekly since 2022, barriers 10–50% below) the empirical frequency has a Brier score of 0.134 at 4 weeks against 0.163 for the base rate.

A constant β of 1 predicts next quarter's β better than the measured β (mean absolute error 0.23 vs 0.35), and DFDVx's weekend move anticipates the Monday gap (correlation 0.47 over 32 closures) only because it tracks SOL: out of sample it adds nothing beyond β × SOL's weekend move. The plan and full results are in [`docs/analysis-plan.md`](docs/analysis-plan.md).

## Forecasts and how far to trust them

The dashboard answers "where does the price go?" in two steps, each with the evidence beside it.

1. **A stated SOL path.** An AR(1) of the daily SOL log return on the previous day's, fitted by OLS on the last 365 daily returns and iterated 20 sessions ahead (`forecast.benchmark_paths`, stored as `ar1-365d` in `ml.cov_forecasts` with its fit in `ml.model_runs`). Its lag coefficient is close to zero (+0.02 ± 0.10 on 2026-12-07), so the path is in effect the last year's drift: −5.6% over 20 sessions on 2026-12-07, against −5.2% fitted on two years and +4.6% since 2020. Because the window alone can flip its sign, the dashboard calls it a benchmark, draws SOL ±20% beside it and publishes the three windows on the Methodology page. LightGBM quantile models of SOL, with and without Solana network activity, are still cross-validated against a random walk (on 2026-12-07 the random walk won all three quantiles); they feed the composite-score validation, not the display.
2. **The share price along it.** Each core company's share price follows every SOL path (the benchmark, the LightGBM quantile paths and seven straight stress paths) through a β line: last price × (SOL ratio)^β, β being the 60-session β shrunk toward 1, with a band from the residual volatility (`forecast.run_dat_stage`, `beta-line-v1`). The dashboard draws the median only.

The line replaced Chronos-2 averaged with the line (published until 2026-12-08). That average came out of `datrisk experiment` ([`pipeline/datrisk/experiments.py`](pipeline/datrisk/experiments.py)), which scores 29 Chronos-2 setups on 26 origins with the SOL path known: dropping each covariate, adding network activity in several forms, and switching the target from the log price to the daily return or to the excess return over β × SOL. At 20 sessions none beat the plain β line, which beat Chronos-2 alone by 14% (block-bootstrap interval below zero); their average was within noise of the line at 20 sessions and best at 10. The dashboard now publishes the line alone: it is as accurate at the 20-session horizon it shows, and every input of it (the price, β and the SOL path) is on the page.

The weekly backtest ([`pipeline/datrisk/backtest.py`](pipeline/datrisk/backtest.py)) scores eleven variants on 26 origins (to 2026-12-07):

| 20 sessions, pinball loss on the log price | Loss | 80% range held |
|---|---|---|
| Random walk | 0.0711 | 74% |
| Chronos-2 without SOL (best of three) | 0.0736 | 71% |
| Chronos-2 given the SOL path that happened | 0.0379 | 83% |
| Average with the β line, same path | 0.0331 | 87% |
| β line alone, same path | 0.0318 | 88% |
| **The published stress grid, read at the SOL move that happened** | **0.0327** | **87%** |

These figures are from the backtest of 2026-12-08, when the published grid was still the average; from the next weekly run the `grid` variant is the β line on the straight paths, and a twelfth variant, `benchmark`, scores the β line along the AR(1) benchmark (SOL unknown). The last row is the display itself: seven straight SOL paths, read between the two nearest at the move that occurred. Each column of the stress table also carries how often SOL has ended four weeks that far from its start at today's volatility (on 2026-12-07, 5% of windows for −40% and 16% for +40%), so the grid is not read as seven equally likely outcomes. It is as accurate as giving the model SOL's actual day-by-day path, so the scenario grid loses nothing by drawing straight lines, and it halves the random walk's error. Without knowing SOL nothing beats the random walk, which is why the dashboard shows forecasts per scenario and never a price target. The backtest also stores where outcomes fell among the forecast quantiles (the 80% range is slightly wide; outcomes above the 75th percentile are rarer than forecast), and every published forecast is scored the same way once its target session closes (`ml.conditional_scores`).

## Data corrections found by QA (2026-12-08)

A review of the pipeline against the stored raw responses found errors in history, not in the latest figures. Each is fixed in the parser or SQL, covered by a test, and guarded by a check in the build's quality gate:

| Found | Effect | Fix |
|---|---|---|
| UPXI filed its convertible notes as `ConvertibleLongTermNotesPayable` from 2025-11 to 2026-09; the config summed only the tag of the latest 10-Q | $143–181M of debt missing for a year: mNAV (EV) shown near 0.6 instead of 1.2–1.7, cover price $23 instead of $91–99 | Tag alternatives in `config/companies.yaml`; the gate warns about any debt-like XBRL fact the config does not count |
| A balance sheet became available only when the last of its tags was first reported, which a later filing's comparative can delay | UPXI's 2026-06-30 10-K, DFDV's 2025-12-31 10-K and others were ignored for 2–10 months | Each balance sheet and crypto quarter is read from the filing that first reported it |
| Quarter-end "transactions" that are really the balance a 10-Q/10-K reports were dated by a fixed lag or an unrelated 8-K | Holdings changed 4–11 weeks before the market could know (UPXI, HSDT, SKYA, FWDI at 2025-12-31) | Dated at the filing whose XBRL count matches the balance, or the filing the source URL names |
| SOL per share and dilution over 63 sessions compared share counts across a split | DFDV's 7-for-1 split read as 195% dilution for 63 sessions | Both sides restated on the same share basis |
| A hand-entered balance-sheet item applied only to the balance sheet of its own date | FWDI's $105M related-party loan would have dropped out of EV when the next 10-K arrived | Carried forward until replaced; the gate warns when one is older than the balance sheet |
| Yahoo's share history has one-day errors (UPXI 37.9M → 95.5M → 45.2M in June 2025) | Market cap and mNAV 2.5 times too high for a session | A Yahoo count that jumps more than 1.5× is held for up to three days and dropped if the next observation contradicts it |
| A purchase with no dated source and no matching 8-K waited ten weekdays although CoinGecko already listed it | New holdings up to two weeks late | Counted from the first fetch that returned it, if that is sooner |
| The table ended at the latest session with any equity price | One early bar could publish a session the other companies lacked | Ends at the latest closed session with a close for every core company; the gate checks it is the latest closed session |

The corrections changed which measure the validation supports (mNAV on market cap rather than on EV), which is why the pages now read that from the validation table.

## Setup

Requirements: [uv](https://docs.astral.sh/uv/), Docker, Node.js 22.

```bash
cp .env.example .env              # fill in your own keys; never commit .env or any API key
docker compose up -d --wait       # local PostgreSQL 17
uv sync --extra ml                # add the ml extra for forecasts (torch, Chronos-2, LightGBM)
uv run datrisk migrate            # apply db/migrations
uv run datrisk ingest --backfill  # full history from all sources (about 100 requests, 1 minute)
uv run datrisk build              # as-of rules, SQL metrics and risk scores, quality gate, publish
uv run datrisk forecast           # SOL benchmark and quantile paths, then the β line along each SOL path
uv run datrisk build              # risk scores pick up the forecast
uv run datrisk backtest           # optional: 26 weekly origins, eleven variants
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

Created by [Seungjun Oh](https://seungjun.site/). See the [Disclaimer](https://sol-treasury-risk-tracker.vercel.app/disclaimer) for the data sources, design credits and limits of the analysis. [CoinGecko](https://www.coingecko.com/en/api) provides market, treasury and onchain data. Nothing in this project is financial advice.
