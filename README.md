# NAVRIFT · SOL Treasury Risk Tracker

**If SOL falls 20%, which public companies could still cover their net debt with SOL?** NAVRIFT lets an analyst test that question before the next US market open, trace the balances to filings and share the result.

[Open NAVRIFT](https://navrift.vercel.app/) · [Follow the 2:49 demo](docs/long-tail/demo.md) · [Run without a key](#try-the-demo-locally) · [Read the methodology](https://navrift.vercel.app/methodology)

![Overview at the December 11 US close with SOL history, debt thresholds and the response of four stocks to a 20% fall](docs/screenshots/overview.png)

## A 45-second walkthrough

1. Open **Overview**. Move the SOL slider from flat to **−20%**. A dotted line marks the SOL price where a company's holdings equal its net debt. The table estimates the stock response over 20 trading sessions.
2. Select **Share brief**, then **Exclude disclosed locks**. Compare the dollar shortfalls. The switch changes how much SOL counts toward debt coverage. The assumed market move and stock price model stay fixed.
3. Save the chart as a PNG or copy a link. The link carries the US close, SOL move and lock assumption. Its social preview shows the same inputs. Expand **Check the inputs and filings** for the SOL counts and net claims. Select **UPXI** to see the disclosures.
4. Open [Onchain](https://navrift.vercel.app/onchain) to see what traded on Solana while Nasdaq was closed. Gaps mark missing candles. Select either staking token to inspect its pool account.

On **December 11, 2026**, SOL was **$56.03** at the US close. A 20% shock puts it at **$44.83** using the unrounded quote. DeFi Development (DFDV) then falls **$11.6M** short. Upexi (UPXI) falls **$109.0M** short with all reported SOL and **$141.0M** short after removing disclosed locks. The [September filing](https://www.sec.gov/Archives/edgar/data/1775194/000147793226006820/upxi_10q.htm) reported 714,833 locked SOL out of 2,348,519. This is a balance-sheet comparison. Other assets, repayment dates and changes in holdings matter for solvency.

| Stress brief with disclosed locks excluded | Solana pool candles and staking rates |
|---|---|
| ![Shareable brief comparing debt shortfalls, cover prices, conditional prices and returns](docs/screenshots/brief.png) | ![DFDVx versus Nasdaq, sparse hourly candles, the SOL pool and two stake pool accounts](docs/screenshots/onchain.png) |

## Try the demo locally

Use Node.js 22.18 or later in the 22.x series. A clean checkout needs no API key, PostgreSQL or wallet for this walkthrough. Leave the root `.env` absent.

```bash
cd web
npm ci
npm run dev
```

Open [the recorded US close](http://localhost:3000/brief?date=2026-12-11&move=-20). This page computes every slider position and the lock adjustment locally from [one recorded scenario grid](web/src/app/brief/2026-12-11.json). It labels the example and rejects other dates. Live quotes and the other pages require the [full setup](#setup). From `web/`, run `npm test`, `npm run lint` and `npm run build` to check the frontend.

## Long Tail build

Prepared for [Superteam Earn × CoinGecko · Analytics, Data & Media](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data). The [first commit](https://github.com/Basten1209/sol-treasury-risk-tracker/commit/62bf67c36ebc862bf21626a92c496ba0baeb7734) dates to December 7 in Seoul, within the December 1–15 build window. This project includes the ingestion pipeline, disclosure timing, coverage model, onchain comparisons, validation and dashboard built during this period. The new **SOL stress brief** adds an interactive lock adjustment, date-specific links, social previews, PNG exports and a reproducible first run.

## How CoinGecko API is used

[CoinGecko API](https://www.coingecko.com/en/api) supplies the public SOL holder universe, each company's transaction history, the SOL series aligned with US closes, intraday quotes and Solana pool candles. These data drive the coverage chart, scenario inputs and after-hours comparison.

The [ingestor](pipeline/datrisk/ingest.py) stores batch responses in PostgreSQL. The [parser](pipeline/datrisk/etl.py) normalizes them and reconciles reported holdings with SEC filings. NAVRIFT shows disagreements and applies a filing only after its disclosure. The [live quote endpoint](web/src/app/api/live/route.ts) keeps the key on the server and caches quotes for 60 seconds. See the [measured response formats](docs/coingecko-api-catalog.md).

<details>
<summary>API endpoints and storage</summary>

| Endpoint | Stored as | Used for |
|---|---|---|
| `/companies/public_treasury/solana` | `core.treasury_company_snapshots` | Public SOL holders tracked by CoinGecko |
| `/public_treasury/{entity_id}` | `core.treasury_snapshots` | Holdings, cost basis, CoinGecko's own mNAV (reference only) |
| `/public_treasury/{entity_id}/transaction_history` | `core.treasury_transactions` | Dated transactions used to reconstruct holdings and acquisition cost |
| `/coins/{id}/market_chart/range`, `/coins/{id}/market_chart` | `core.coin_prices` | SOL hourly (US close alignment), SOL/BTC daily since 2020 (SOL model), 5-minute SOL |
| `/coins/{id}/ohlc/range` | `core.coin_ohlc_daily` | Parkinson volatility features |
| `/simple/price` | `core.coin_prices` (spot), `/api/live` | Live SOL and DFDVx on the dashboard; optional 60-second collector |
| `/global` | `core.market_snapshots` | Market regime features |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | `core.onchain_ohlcv` | SOL/USDC and DFDVx/SOL candles, second to day |

</details>

## How Solana is used

- **Tokenized stock.** CoinGecko onchain OHLCV from the [DFDVx/SOL Orca pool](https://www.geckoterminal.com/solana/pools/BtTEuKWDnujPVUmYe9uhcp7sH9fq1H4enYnDbWdompX6) lets us compare DFDVx with DFDV on Nasdaq. In 32 closures, DFDVx added no clear opening-price signal after accounting for SOL. We show the test and the sparse trades.
- **Staking.** Solana RPC `getMultipleAccounts` returns the [dfdvSOL](https://solscan.io/account/pyZMBjpWsVjKANAYK5mpNbKiws2krjRPZ2N2UYCSnbP) and [fwdSOL](https://solscan.io/account/2iZHumJq19hyCYkD3xFoZ6dbiFbJ5nqbwALMdJBYQsJa) stake pools. The parser decodes the SPL Stake Pool layout and divides total lamports by pool token supply to calculate SOL per token. This still works when secondary trading is thin.
- **Network activity.** Orca SOL/USDC candles give minute-level prices. We also tested Solana DEX volume, fees, stablecoin supply and TVL in the SOL model. [Model results and limitations](https://navrift.vercel.app/methodology#experiments) show how they compared with a random walk.

## How to read the comparison

![Upexi stock scenarios and the SOL moves behind them, alongside coverage, cost and reported holdings](docs/screenshots/company.png)

| Measure | Interpretation |
|---|---|
| Coverage gap | Stressed SOL price × eligible SOL − (debt + preferred stock − cash). A negative value is a shortfall. |
| Cover price | Net claims divided by eligible SOL. Net cash has no positive cover threshold. Only the disclosed locked fraction is removed when selected. |
| Stock response | Conditional median at 20 sessions. The app interpolates log prices against log SOL moves between seven published scenarios from −40% to +40%. |
| mNAV | Market cap or enterprise value divided by the value of SOL held. Enterprise value adds debt and preferred stock and subtracts cash. |
| SOL vs cost | SOL relative to the average acquisition cost from disclosed purchases or filings. |
| Sensitivity and dilution | Rolling stock beta to SOL at the US close, balance-sheet sensitivity, and split-adjusted SOL per share over time. |

The live quote in the header updates separately from the common US close. Each forecast uses the balance sheet from its origin date. A shared date resolves to the latest run for that close. Incomplete grids are unavailable and later corrections can change a result. The saved PNG preserves the original numbers.

## Architecture


| Layer | Choice |
|---|---|
| Sources | CoinGecko API (public treasury holdings and transactions, SOL and BTC market data, Solana onchain pools), Solana RPC (LST stake pools), SEC EDGAR XBRL (balance sheets, crypto-asset cost and SOL counts) and filings, Yahoo Finance equity prices and share counts, DefiLlama (Solana network activity) |
| Batch pipeline | Python (`datrisk` CLI) on a GitHub Actions schedule ([`pipeline.yml`](.github/workflows/pipeline.yml)): ingest → ETL → SQL metrics, validation and a quality gate → SOL benchmark (AR(1)) and LightGBM → β line per SOL path → publish |
| Intraday prices | Scheduled jobs store 5-minute SOL prices (last 24 hours, twice a day) and 1-minute OHLCV for the SOL/USDC and DFDVx/SOL pools (hourly). An optional local collector samples the SOL spot price every minute |
| Storage | One PostgreSQL database: raw API payloads as JSONB (`raw`), run logs (`ops`), normalized data (`core`), metrics (`mart`), forecasts and scores (`ml`) |
| Dashboard | Next.js 16 ([`web/`](web/)) reads PostgreSQL through a read-only role with a five-minute cache. A server-side CoinGecko proxy supplies live quotes. The UI uses IBM Carbon, IBM Plex, Base UI, shadcn/ui, Tailwind CSS and D3. [Design licenses and notices](web/public/design-licenses.txt) |

Each session uses information available by its close. A quarter-end balance becomes available when the company files it. The build checks for undisclosed changes, stale inputs and missing prices. [Deployment](deploy/README.md) covers the scheduled jobs and read-only dashboard. See the [implementation plan](docs/implementation-plan.md) for the design.

## Evidence and limitations

None of three composite risk scores passed the validation rule. Market-cap mNAV did. The median maximum drawdown over the next 20 sessions was 22% below 0.5× mNAV and 54% at 3× or higher. Four companies in one cycle limit this result. The dashboard publishes the sample counts and confidence intervals and leaves failed scores out of the ranking.

<details>
<summary>Historical validation, forecasts and data corrections from December 7–8, 2026</summary>

### What anticipates drawdowns?

Every build tests each risk measure against what happened next: the Spearman correlation with the stock's maximum drawdown over the next 20 and 60 sessions, pooled over the four core companies, with a moving-block bootstrap interval ([`pipeline/datrisk/analysis.py`](pipeline/datrisk/analysis.py)). A composite score is shown only if it passes a rule fixed before testing (negative correlation, interval below zero, same sign at three of four companies). On data to 2026-12-07, after the corrections listed below:

| Measure | ρ with next 20-session max drawdown (95% interval) | Companies with ρ < 0 | 20 sessions | 60 sessions |
|---|---|---|---|---|
| Risk score v1 (cost cushion, β, mNAV gap, dilution, forecast) | +0.26 [+0.16, +0.41] | 2 / 4 | no | no |
| Risk score v2a (solvency, premium, dilution, shrunk β) | +0.02 [−0.18, +0.22] | 0 / 4 | no | no |
| Risk score v2b (v2a + cost cushion when indebted) | +0.07 [−0.13, +0.26] | 0 / 4 | no | no |
| mNAV (EV) alone | −0.28 [−0.44, −0.13] | 3 / 4 | yes | no (2 / 4) |
| **mNAV (market cap) alone** | **−0.35 [−0.59, −0.17]** | **4 / 4** | **yes** | **yes (−0.43, 4 / 4)** |

So the dashboard shows no composite score. It orders companies by distance to the cover price (a structural measure: the sample has no default to validate it against) and shows both mNAVs, marked with what the test said. Which mNAV leads is read from this table at render time, not written into the pages.

Four further results turn those signs into sizes, each computed in the build and shown on the Methodology page:

- **mNAV is a dose-response, above about 0.75×.** The median next-20-session maximum drawdown was −22% when market-cap mNAV was under 0.5×, −23% at 0.5–0.75×, −32% at 0.75–1×, −36% at 1–1.5×, −44% at 1.5–3× and −54% at 3× or more. All four companies are in the two lowest bands as of this test.
- **mNAV (EV) = mNAV (market cap) + net debt ÷ SOL value.** The leverage term moves the wrong way in this sample (debt weighs more after SOL has already fallen), which is why the EV version is the weaker predictor although it is the right measure of what the whole company is valued at.
- **How much of each stock is SOL.** Over the last 60 sessions SOL explained 79% of FWDI's daily variance, 63% of HSDT's, 59% of DFDV's and 53% of UPXI's (R²), and 13% of SKYA's, which sold its SOL in October.
- **How likely SOL is to reach a cover price.** The distance is expressed in SOL's own volatility units, d = |ln(SOL ÷ cover)| ÷ (σ₃₀ √h), and the probability is the share of all h-day windows since 2020 in which SOL moved at least d. On 2026-12-07, after a 16% fall in SOL on 2026-12-04 had lifted σ₃₀ from 3.3% to 4.6% a day: DFDV's cover price ($49, SOL −17%) was reached within 12 weeks in 54% of such windows; SOL rose the 53% that UPXI needs to be back above its own in 37%. A Gaussian random walk (2Φ(−d)) is too low far from the barrier by several times; out of sample (weekly since 2022, barriers 10–50% below) the empirical frequency has a Brier score of 0.134 at 4 weeks against 0.163 for the base rate.

A constant β of 1 predicts next quarter's β better than the measured β (mean absolute error 0.23 vs 0.35), and DFDVx's weekend move anticipates the Monday gap (correlation 0.47 over 32 closures) only because it tracks SOL: out of sample it adds nothing beyond β × SOL's weekend move. The plan and full results are in [`docs/analysis-plan.md`](docs/analysis-plan.md).

### Forecasts and how far to trust them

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

### Data corrections found by QA (2026-12-08)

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

</details>

## Setup

The full dashboard requires [uv](https://docs.astral.sh/uv/), Docker, Node.js 22, an API key with access to the treasury and history endpoints, and a descriptive SEC contact. See [`.env.example`](.env.example) for the variable names. Keep real credentials out of version control. The default RPC endpoint is public Solana mainnet.

```bash
cp .env.example .env              # On first setup, enter your key and SEC contact before continuing
docker compose up -d --wait       # local PostgreSQL 17
uv sync --frozen --extra ml        # torch, Chronos-2 and LightGBM
uv run datrisk migrate            # apply db/migrations
uv run datrisk ingest --backfill  # full history from all sources
uv run datrisk build              # as-of rules, SQL metrics and risk scores, quality gate, publish
uv run --extra ml datrisk forecast           # SOL benchmark and quantile paths, then the β line along each SOL path
uv run datrisk build              # risk scores pick up the forecast
uv run --extra ml datrisk backtest           # optional: 26 weekly origins, eleven variants
uv run --extra ml datrisk experiment         # optional: covariate, transform and target ablations (about 30 minutes)
uv run datrisk grant-readonly     # dashboard role from DATABASE_URL_READONLY
cd web && npm ci && npm run dev   # http://localhost:3000
```

Run `uv run --extra ml pytest -q` for the pipeline. Set `DATRISK_TEST_DATABASE_URL` to an isolated test database to include the PostgreSQL tests. `uv run datrisk report` prints row counts and time ranges. `uv run datrisk etl` rebuilds the normalized data from stored responses.

Data probes write to the ignored `data/local/` directory.

| Command | What it checks |
|---|---|
| `python3 scripts/probe_coingecko.py` | Every CoinGecko endpoint the plan uses, with a field-level format summary |
| `python3 scripts/probe_sec.py` | SEC EDGAR CIKs, balance-sheet XBRL tags, 8-K/6-K filing dates. Needs `SEC_USER_AGENT` with a contact email |
| `uv run python scripts/probe_lst_rpc.py` | LST/SOL exchange rates from the dfdvSOL and fwdSOL stake pools |

## Attribution and disclaimer

Created by [Seungjun Oh](https://seungjun.site/). See the [Disclaimer](https://navrift.vercel.app/disclaimer) for the data sources, design credits and limits of the analysis. [CoinGecko](https://www.coingecko.com/en/api) provides market, treasury and onchain data. Nothing in this project is financial advice.
