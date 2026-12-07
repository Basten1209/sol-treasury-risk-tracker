#!/usr/bin/env bash
# Ship the committed code and the collector secrets to the VM, then (re)start
# the collector. Safe to re-run after every change.
#
#   GCP_PROJECT=<project-id> deploy/gcp/deploy.sh
#
# Reads COINGECKO_API_KEY, COINGECKO_PLAN and NEON_DATABASE_URL from .env. The
# values travel over SSH stdin into /etc/datrisk/collector.env (root only, 0600)
# and are never printed or put on a command line. Only committed files (HEAD)
# are deployed; nothing is pushed to GitHub.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

PROJECT="${GCP_PROJECT:?set GCP_PROJECT to the project id}"
ZONE="${GCP_ZONE:-us-east1-b}"
VM="${GCP_VM:-datrisk-collector}"

ssh_vm() { gcloud compute ssh "$VM" --project "$PROJECT" --zone "$ZONE" --quiet --command "$1"; }
env_value() { sed -n "s/^$1=//p" .env | tail -n 1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

for key in COINGECKO_API_KEY NEON_DATABASE_URL; do
  [ -n "$(env_value "$key")" ] || { echo "$key is empty in .env" >&2; exit 1; }
done
git diff --quiet HEAD -- pipeline config db deploy pyproject.toml uv.lock \
  || echo "note: uncommitted changes are not deployed (HEAD is)" >&2

echo "==> secrets"
{
  printf 'COINGECKO_API_KEY=%s\n' "$(env_value COINGECKO_API_KEY)"
  printf 'COINGECKO_PLAN=%s\n' "$(env_value COINGECKO_PLAN | grep . || echo pro)"
  printf 'DATABASE_URL=%s\n' "$(env_value NEON_DATABASE_URL)"
} | ssh_vm 'sudo install -d -m 700 /etc/datrisk && sudo tee /etc/datrisk/collector.env >/dev/null && sudo chmod 600 /etc/datrisk/collector.env'

echo "==> code ($(git rev-parse --short HEAD))"
git archive --format=tar HEAD pipeline config db deploy pyproject.toml uv.lock .python-version README.md \
  | ssh_vm 'sudo rm -rf /opt/datrisk/app.new && sudo mkdir -p /opt/datrisk/app.new && sudo tar -x -C /opt/datrisk/app.new'

echo "==> setup"
ssh_vm 'sudo bash /opt/datrisk/app.new/deploy/gcp/setup.sh'
