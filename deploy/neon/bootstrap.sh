#!/usr/bin/env bash
# Create the schema on Neon and load full history from the laptop.
#
#   deploy/neon/bootstrap.sh
#
# Uses NEON_DATABASE_URL from .env (the direct, non-pooled connection string:
# `datrisk migrate` holds a session advisory lock that a pooled connection drops).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

url="$(sed -n 's/^NEON_DATABASE_URL=//p' .env | tail -n 1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
[ -n "$url" ] || { echo "NEON_DATABASE_URL is empty in .env" >&2; exit 1; }
case "$url" in *-pooler.*) echo "use the direct connection string, not the -pooler one" >&2; exit 1 ;; esac
export DATABASE_URL="$url"

uv run datrisk migrate
uv run datrisk ingest --backfill
uv run datrisk report
