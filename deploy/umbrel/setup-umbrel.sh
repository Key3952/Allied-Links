#!/usr/bin/env bash
# Allied Links — Umbrel Server (umbrelOS) Deployment Helper
# Run on your Umbrel Server:
#   sudo bash deploy/umbrel/setup-umbrel.sh

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Error: please run with sudo (sudo bash deploy/umbrel/setup-umbrel.sh)" >&2
  exit 1
fi

# Detect Umbrel installation directory
if [[ -n "${UMBREL_ROOT:-}" ]]; then
  UMBREL_DIR="${UMBREL_ROOT}"
elif [[ -d "/home/umbrel/umbrel" ]]; then
  UMBREL_DIR="/home/umbrel/umbrel"
elif [[ -d "/var/lib/umbrel" ]]; then
  UMBREL_DIR="/var/lib/umbrel"
else
  UMBREL_DIR="/home/umbrel/umbrel"
fi

APP_DATA_DIR="${UMBREL_DIR}/app-data/allied-links"
echo "==> [1/5] Preparing Umbrel app directory at ${APP_DATA_DIR}..."
mkdir -p "${APP_DATA_DIR}/data"
chown -R 1000:1000 "${APP_DATA_DIR}/data"

cp "${REPO_DIR}/deploy/umbrel/umbrel-app.yml" "${APP_DATA_DIR}/umbrel-app.yml"
cp "${REPO_DIR}/deploy/umbrel/docker-compose.yml" "${APP_DATA_DIR}/docker-compose.yml"
cp "${REPO_DIR}/deploy/umbrel/exports.sh" "${APP_DATA_DIR}/exports.sh"
chmod +x "${APP_DATA_DIR}/exports.sh"

echo "==> [2/5] Configuring ${APP_DATA_DIR}/.env..."
if [[ ! -f "${APP_DATA_DIR}/.env" ]]; then
  if [[ -f "${REPO_DIR}/.env" ]]; then
    cp "${REPO_DIR}/.env" "${APP_DATA_DIR}/.env"
  else
    cp "${REPO_DIR}/.env.example" "${APP_DATA_DIR}/.env"
  fi
  chmod 600 "${APP_DATA_DIR}/.env"
fi

# Ensure defaults for Umbrel in .env
if ! grep -qE '^TURN_SECRET=[^[:space:]]+' "${APP_DATA_DIR}/.env"; then
  SECRET="$(openssl rand -hex 32)"
  sed -i "s|^TURN_SECRET=.*|TURN_SECRET=${SECRET}|" "${APP_DATA_DIR}/.env"
  echo "Generated random TURN_SECRET in ${APP_DATA_DIR}/.env"
fi

if ! grep -q '^BASE_URL=' "${APP_DATA_DIR}/.env"; then
  echo "BASE_URL=http://umbrel.local:3080" >> "${APP_DATA_DIR}/.env"
fi

if grep -q '^DOMAIN=board\.example\.com' "${APP_DATA_DIR}/.env"; then
  sed -i 's|^DOMAIN=board\.example\.com|DOMAIN=umbrel.local|' "${APP_DATA_DIR}/.env"
fi

if grep -q '^ROOT_EMAIL=admin@example\.com' "${APP_DATA_DIR}/.env"; then
  sed -i 's|^ROOT_EMAIL=admin@example\.com|ROOT_EMAIL=root@umbrel.local|' "${APP_DATA_DIR}/.env"
fi

echo "==> [3/5] Tuning kernel UDP buffers for WebRTC voice rooms..."
cat >/etc/sysctl.d/99-allied-links.conf <<'EOF'
net.core.rmem_max = 7500000
net.core.wmem_max = 7500000
EOF
sysctl --system >/dev/null || true

echo "==> [4/5] Building Allied Links Docker image (allied-links:local)..."
cd "${REPO_DIR}"
docker build -t allied-links:local .

echo "==> [5/5] Starting Allied Links on Umbrel Server..."
export APP_DATA_DIR="${APP_DATA_DIR}"
set -a
# shellcheck disable=SC1090
source "${APP_DATA_DIR}/.env"
set +a

cd "${APP_DATA_DIR}"
docker compose -p allied-links up -d --remove-orphans
docker compose -p allied-links ps

echo ""
echo "=================================================================="
echo "Allied Links is running on your Umbrel Server!"
echo "Local URL:     ${BASE_URL:-http://umbrel.local:3080}"
echo "App Data Dir:  ${APP_DATA_DIR}/data"
echo "Config File:   ${APP_DATA_DIR}/.env"
echo "View logs & login codes:"
echo "  docker compose -p allied-links -f ${APP_DATA_DIR}/docker-compose.yml logs -f web"
echo "=================================================================="
