# Deployment

| Piece | Where | Cost |
|---|---|---|
| Database | Neon Free (Postgres 17, AWS us-east-1) | Free: 1 GB storage, 100 CU-hours a month, scale to zero after 5 idle minutes |
| SOL spot collector | GCP e2-micro VM (us-east1), systemd service | VM and 30 GB pd-standard disk free; external IPv4 about USD 3.65 a month |
| Batch jobs | GitHub Actions (public repo) | Free |
| Dashboard | Vercel | Free (Hobby) |

The collector polls every 60 seconds but writes to Neon once an hour, so the
Neon compute sleeps most of the time (an always-awake compute would use about
180 CU-hours a month, over the free 100). Polls wait in a spool file on the VM
until the next successful write.

## 1. Neon

1. Create a project at <https://console.neon.tech> (Postgres 17, AWS US East 1).
2. Copy the **direct** connection string (Dashboard → Connect, pooling off).
3. Add it to `.env` yourself: `NEON_DATABASE_URL="postgresql://…?sslmode=require"`.
4. `deploy/neon/bootstrap.sh` creates the schema, backfills all sources and prints the report.

## 2. GCP VM

```bash
gcloud auth login                                  # once, in your own terminal
GCP_PROJECT=<project-id> deploy/gcp/provision.sh  # creates datrisk-collector (e2-micro, us-east1-b)
GCP_PROJECT=<project-id> deploy/gcp/deploy.sh     # ships HEAD + secrets, starts the service
```

The project needs billing enabled (the free tier still requires a billing
account). `deploy.sh` is safe to re-run after every commit.

Check on it:

```bash
gcloud compute ssh datrisk-collector --zone us-east1-b --command 'systemctl status datrisk-collector --no-pager; journalctl -u datrisk-collector -n 20 --no-pager'
```

Stop it: `gcloud compute instances stop datrisk-collector --zone us-east1-b` (a stopped VM keeps the disk but does not bill the IPv4 address).
