#!/usr/bin/env bash
# Create the e2-micro VM that runs the SOL spot collector. Run once.
#
#   GCP_PROJECT=<project-id> deploy/gcp/provision.sh
#
# Free tier covers one e2-micro in us-west1, us-central1 or us-east1 with a
# pd-standard disk up to 30 GB (a balanced disk is billed). The ephemeral
# external IPv4 address is billed separately, about USD 3.65 a month; the VM
# needs it to reach CoinGecko and Neon.
set -euo pipefail

PROJECT="${GCP_PROJECT:?set GCP_PROJECT to the project id}"
ZONE="${GCP_ZONE:-us-east1-b}"
VM="${GCP_VM:-datrisk-collector}"

gcloud services enable compute.googleapis.com --project "$PROJECT"

if gcloud compute instances describe "$VM" --zone "$ZONE" --project "$PROJECT" >/dev/null 2>&1; then
  echo "$VM already exists in $ZONE"
else
  gcloud compute instances create "$VM" \
    --project "$PROJECT" --zone "$ZONE" \
    --machine-type e2-micro \
    --image-family debian-12 --image-project debian-cloud \
    --boot-disk-type pd-standard --boot-disk-size 30GB \
    --labels app=datrisk
fi
gcloud compute instances describe "$VM" --zone "$ZONE" --project "$PROJECT" \
  --format 'value(name,status,machineType.basename(),disks[0].diskSizeGb)'
