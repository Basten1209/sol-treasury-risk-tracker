# Deployment

| Piece | Where | Cost |
|---|---|---|
| Database | Neon Free (Postgres 17, AWS us-east-1) | Free: 1 GB storage, 100 CU-hours a month, scale to zero after 5 idle minutes |
| Scheduled pipeline | GitHub Actions, [`.github/workflows/pipeline.yml`](../.github/workflows/pipeline.yml) | Free for a public repository |
| Dashboard | Vercel (Next.js in `web/`) | Free (Hobby) |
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

1. Create a project at <https://console.neon.tech> (Postgres 17, AWS US East 1).
2. Copy the **direct** connection string (Dashboard → Connect, pooling off).
3. Add it to `.env` yourself: `NEON_DATABASE_URL="postgresql://…?sslmode=require"`.
4. `deploy/neon/bootstrap.sh` creates the schema, backfills all sources and prints the report.

## 2. GitHub Actions

Repository secrets (Settings → Secrets and variables → Actions), set by the repository owner:

| Secret | Value |
|---|---|
| `DATABASE_URL` | the Neon direct connection string |
| `COINGECKO_API_KEY` | the CoinGecko key |
| `SEC_USER_AGENT` | name and contact email, e.g. `Jane Doe jane@example.com` |

Schedules start once the workflow is on the default branch. `workflow_dispatch`
runs a job by hand (`daily-close`, `crypto-refresh`, `pool-minute`, `weekly`, `backfill`).

## 3. Vercel (dashboard)

1. Import the GitHub repository in Vercel and set **Root Directory** to `web`.
2. Environment variables (Production): `DATABASE_URL_READONLY` (the Neon string with the `dashboard_ro` user and its password) and `COINGECKO_API_KEY` (server only; never `NEXT_PUBLIC_`).
3. Create the role once against Neon: `DATABASE_URL="$NEON_DATABASE_URL" DATABASE_URL_READONLY=<that string> uv run datrisk grant-readonly`.
4. Deploy. Pages are prerendered at build time and revalidated every 5 minutes, so the build needs the database to be reachable.

## 4. Optional: GCP VM for the 60-second collector

```bash
gcloud auth login                                  # once, in your own terminal
GCP_PROJECT=<project-id> deploy/gcp/provision.sh  # e2-micro, us-east1-b, 30 GB pd-standard
GCP_PROJECT=<project-id> deploy/gcp/deploy.sh     # ships HEAD + secrets, starts the service
```

The service polls every 60 seconds and writes to Neon once an hour from a spool
file, so the database can still scale to zero between writes.
