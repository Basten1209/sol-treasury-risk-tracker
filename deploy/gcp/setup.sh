#!/usr/bin/env bash
# Runs on the VM as root, called by deploy.sh. Installs uv, swaps in the code
# shipped to /opt/datrisk/app.new, syncs dependencies and restarts the service.
set -euo pipefail

UV_VERSION=0.11.19
APP=/opt/datrisk/app

id datrisk >/dev/null 2>&1 || useradd --system --home-dir /opt/datrisk --shell /usr/sbin/nologin datrisk

if ! command -v curl >/dev/null; then
  apt-get update -y && apt-get install -y --no-install-recommends curl ca-certificates
fi
if ! /usr/local/bin/uv --version 2>/dev/null | grep -q "$UV_VERSION"; then
  curl -LsSf "https://astral.sh/uv/$UV_VERSION/install.sh" \
    | env UV_INSTALL_DIR=/usr/local/bin INSTALLER_NO_MODIFY_PATH=1 sh
fi

rm -rf "$APP.old"
if [ -d "$APP" ]; then mv "$APP" "$APP.old"; fi
mv "$APP.new" "$APP"
chown -R datrisk:datrisk /opt/datrisk

cd "$APP"
runuser -u datrisk -- env HOME=/opt/datrisk UV_CACHE_DIR=/opt/datrisk/.cache/uv \
  UV_PYTHON_INSTALL_DIR=/opt/datrisk/python /usr/local/bin/uv sync --frozen --no-dev

install -m 644 deploy/gcp/datrisk-collector.service /etc/systemd/system/datrisk-collector.service
systemctl daemon-reload
systemctl enable datrisk-collector >/dev/null
systemctl restart datrisk-collector
sleep 8
systemctl --no-pager --lines 8 status datrisk-collector || true
