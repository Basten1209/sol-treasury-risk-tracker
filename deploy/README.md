# Deployment

| Piece | Where | Cost |
|---|---|---|
| Database | Neon Free via Vercel Storage (Postgres 18, AWS us-east-1); CI tests on Postgres 18, local docker uses 17 | Free: 1 GB storage, 100 CU-hours a month, scale to zero after 5 idle minutes |
| Scheduled pipeline | GitHub Actions, [`.github/workflows/pipeline.yml`](../.github/workflows/pipeline.yml) | Free for a public repository |
| Dashboard | Vercel (Next.js in `web/`), https://navrift.vercel.app (region iad1, next to Neon) | Free (Hobby) |
| SOL spot every 60 s | Optional, local only: `docker compose --profile collector up -d --build` | - |

No always-on server is used (decided 2026-12-07). Minute-level SOL prices come
from the SOL/USDC pool's 1-minute candles (hourly job) and CoinGecko's 5-minute
series (twice a day, last 24 hours), both of which can be fetched after the fact.
The GCP VM scripts in `gcp/` stay for the case where a 60-second CoinGecko spot
series is needed around the clock (an e2-micro is free, its IPv4 address about
USD 3.65 a month).

Neon budget: each scheduled run wakes the compute for about 5 minutes. With the
hourly pool job, two crypto refreshes and one daily close that is roughly
20 CU-hours a month.

## 1. Neon

1. If your Neon organization is managed by Vercel (its name starts with "Vercel:"), create the database in
   Vercel: Storage → Create Database → Neon, region Washington, D.C. (US East), Free plan. Otherwise create
   a project at <https://console.neon.tech> in US East.
2. Copy the **direct** connection string (`DATABASE_URL_UNPOOLED` in Vercel, or Connect with pooling off in Neon).
3. Add it to `.env` yourself: `NEON_DATABASE_URL="postgresql://…?sslmode=require"`.
4. `deploy/neon/bootstrap.sh` creates the schema, backfills all sources and prints the report. Then, with
   `DATABASE_URL` set to the same string: `datrisk build`, `datrisk forecast`, `datrisk build`, `datrisk backtest`.
5. Create the dashboard role with its own password (keep it in `.env` as `NEON_DATABASE_URL_READONLY`, pooled
   host) and run `DATABASE_URL=… DATABASE_URL_READONLY=… uv run datrisk grant-readonly`.

## 2. GitHub Actions

Repository secrets (Settings → Secrets and variables → Actions), set by the repository owner:

| Secret | Value |
|---|---|
| `DATABASE_URL` | the Neon direct connection string |
| `COINGECKO_API_KEY` | the CoinGecko key |
| `SEC_USER_AGENT` | name and contact email, e.g. `Jane Doe jane@example.com` |

Schedules start once the workflow is on the default branch. `workflow_dispatch`
runs a job by hand (`daily-close`, `crypto-refresh`, `pool-minute`, `weekly`, `backfill`).

**If the schedule does not fire.** On 2026-12-07 GitHub created no scheduled run for this
repository for over six hours (from the first push at 04:07 UTC), although the workflow was
active, the cron syntax valid, manual runs succeeded and GitHub reported no incident;
disabling and re-enabling the workflow did not help. As a fallback, a launchd agent on a Mac
dispatches the same jobs through the `gh` CLI's existing login:

```bash
python3 scripts/dispatch_fallback.py --dry-run     # each job's state and what the next tick would send
python3 scripts/dispatch_fallback.py --install     # every 5 minutes; catches up after sleep
python3 scripts/dispatch_fallback.py --uninstall
tail ~/Library/Logs/datrisk-dispatch.log
```

It mirrors the cron table and decides job by job. Every run is named after its job (`run-name` in the
workflow), so a job counts as done when a run with its name exists since it was due, whether GitHub's schedule
or the fallback started it. GitHub's schedule gets a 15-minute head start. One job is sent per tick, and none
while a run is queued or in progress: the workflow's concurrency group keeps a single pending run and cancels
the others. A dispatched run that was cancelled anyway is sent again, up to three times per due time. It needs
the Mac to be awake; after sleep the missed jobs are sent one per tick, the daily close first.

GitHub's schedule has stayed unreliable: on the night of 2026-12-07 it delivered one hourly job 37 minutes
late and a crypto refresh 101 minutes late, and dropped five hourly jobs in a row. A late scheduled run can
therefore repeat a job the fallback already ran. That is harmless (every job is idempotent) and costs a few
minutes of runner time.

**After a change to a parser, to `config/companies.yaml` or to the SQL.** Nothing has to be re-fetched:
`uv run datrisk load-companies && uv run datrisk etl && uv run datrisk build` rebuilds every `core` row from the
stored raw responses and then the metrics (about a minute). The next `daily-close` does the same for the sources
it fetches, SEC filings included, so a deployed fix reaches production by itself within a day; run the three
commands against `DATABASE_URL` to apply it at once, and `datrisk backtest` if the forecasting code changed.

## 3. Vercel (dashboard)

1. Import the GitHub repository in Vercel and set **Root Directory** to `web`.
2. Environment variables (Production): `DATABASE_URL_READONLY` = the value of `NEON_DATABASE_URL_READONLY` in `.env` (role `dashboard_ro`, pooled host) and `COINGECKO_API_KEY` (server only; never `NEXT_PUBLIC_`). Connecting the Neon database to the project also injects an owner `DATABASE_URL`; the dashboard does not use it.
3. The role already exists if you followed step 1.5; re-running `grant-readonly` only refreshes its grants.
4. Deploy. Pages are prerendered at build time and revalidated every 5 minutes, so the build needs the database to be reachable.

The production domain is [navrift.vercel.app](https://navrift.vercel.app/). Vercel redirects the original `sol-treasury-risk-tracker.vercel.app` domain to it with HTTP 308, preserving paths and query strings. The Vercel project name remains `sol-treasury-risk-tracker`.

## 4. Optional: GCP VM for the 60-second collector

```bash
gcloud auth login                                  # once, in your own terminal
GCP_PROJECT=<project-id> deploy/gcp/provision.sh  # e2-micro, us-east1-b, 30 GB pd-standard
GCP_PROJECT=<project-id> deploy/gcp/deploy.sh     # ships HEAD + secrets, starts the service
```

The service polls every 60 seconds and writes to Neon once an hour from a spool
file, so the database can still scale to zero between writes.
