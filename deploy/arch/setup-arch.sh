#!/usr/bin/env bash
# Allied Links — Arch Linux server deployment helper
# Usage:
#   sudo bash deploy/arch/setup-arch.sh --docker   # Docker Compose stack (app + caddy + coturn)
#   sudo bash deploy/arch/setup-arch.sh --native   # Native Arch packages (nodejs + caddy + coturn + systemd)

set -euo pipefail

MODE="${1:---docker}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Error: please run as root (sudo bash deploy/arch/setup-arch.sh [--docker|--native])" >&2
  exit 1
fi

if [[ "${MODE}" != "--docker" && "${MODE}" != "--native" ]]; then
  echo "Usage: sudo bash deploy/arch/setup-arch.sh [--docker|--native]" >&2
  exit 1
fi

echo "==> [1/5] Configuring kernel UDP buffers (for Caddy HTTP/3 & WebRTC TURN)..."
cat >/etc/sysctl.d/99-allied-links.conf <<'EOF'
net.core.rmem_max = 7500000
net.core.wmem_max = 7500000
EOF
sysctl --system >/dev/null

echo "==> [2/5] Preparing .env configuration..."
if [[ ! -f "${APP_DIR}/.env" ]]; then
  cp "${APP_DIR}/.env.example" "${APP_DIR}/.env"
  chmod 600 "${APP_DIR}/.env"
  echo "Created ${APP_DIR}/.env from .env.example."
fi

# Generate TURN_SECRET automatically if empty
if ! grep -qE '^TURN_SECRET=[^[:space:]]+' "${APP_DIR}/.env"; then
  SECRET="$(openssl rand -hex 32)"
  sed -i "s|^TURN_SECRET=.*|TURN_SECRET=${SECRET}|" "${APP_DIR}/.env"
  echo "Generated random TURN_SECRET in ${APP_DIR}/.env"
fi

# Load DOMAIN and TURN_SECRET from .env
set -a
# shellcheck disable=SC1090
source "${APP_DIR}/.env"
set +a

if [[ -z "${DOMAIN:-}" || "${DOMAIN}" == "board.example.com" ]]; then
  echo "WARNING: DOMAIN in ${APP_DIR}/.env is still '${DOMAIN:-empty}'."
  echo "Please edit ${APP_DIR}/.env and set DOMAIN and ROOT_EMAIL before going live."
fi

echo "==> [3/5] Installing Arch Linux packages and configuring firewall..."
pacman -Sy --needed --noconfirm ufw openssl

# Configure UFW ports (SSH + HTTP/HTTPS + HTTP/3 + TURN UDP/TCP)
ufw allow 22/tcp comment 'SSH' >/dev/null || true
ufw allow 80/tcp comment 'Caddy HTTP' >/dev/null || true
ufw allow 443/tcp comment 'Caddy HTTPS' >/dev/null || true
ufw allow 443/udp comment 'Caddy HTTP/3 QUIC' >/dev/null || true
ufw allow 3478/tcp comment 'Coturn TURN TCP' >/dev/null || true
ufw allow 3478/udp comment 'Coturn TURN UDP' >/dev/null || true
ufw allow 49160:49200/udp comment 'Coturn WebRTC media relay' >/dev/null || true

if [[ "${MODE}" == "--docker" ]]; then
  echo "==> [4/5] Installing Docker & Docker Compose on Arch Linux..."
  pacman -S --needed --noconfirm docker docker-compose
  systemctl enable --now docker.service

  echo "==> [5/5] Building and starting Docker Compose stack..."
  cd "${APP_DIR}"
  docker compose up -d --build
  docker compose ps
  echo ""
  echo "Done! Docker stack is running."
  echo "View logs: cd ${APP_DIR} && docker compose logs -f app"
else
  echo "==> [4/5] Installing native Arch packages (nodejs, npm, caddy, coturn)..."
  pacman -S --needed --noconfirm nodejs npm caddy coturn

  if ! id -u allied >/dev/null 2>&1; then
    useradd --system --home-dir /var/lib/allied-links --create-home --shell /usr/bin/nologin allied
  fi
  mkdir -p /var/lib/allied-links
  chown -R allied:allied /var/lib/allied-links

  if [[ "${APP_DIR}" != "/opt/allied_links" ]]; then
    mkdir -p /opt/allied_links
    cp -a "${APP_DIR}/." /opt/allied_links/
    APP_DIR="/opt/allied_links"
  fi

  cd "${APP_DIR}"
  npm ci --omit=dev
  chown -R root:allied "${APP_DIR}"
  chmod 640 "${APP_DIR}/.env"

  # Ensure BASE_URL and TURN_REALM are present in .env for native systemd run
  if ! grep -q '^BASE_URL=' "${APP_DIR}/.env"; then
    echo "BASE_URL=https://${DOMAIN}" >> "${APP_DIR}/.env"
  fi
  if ! grep -q '^TURN_REALM=' "${APP_DIR}/.env"; then
    echo "TURN_REALM=${DOMAIN}" >> "${APP_DIR}/.env"
  fi

  # Configure Caddy
  cat >/etc/caddy/Caddyfile <<EOF
${DOMAIN} {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3000
}
EOF

  # Configure Coturn
  mkdir -p /etc/turnserver
  sed -e "s|<DOMAIN>|${DOMAIN}|g" \
      -e "s|<TURN_SECRET>|${TURN_SECRET}|g" \
      "${APP_DIR}/deploy/arch/turnserver.conf" >/etc/turnserver/turnserver.conf
  chmod 640 /etc/turnserver/turnserver.conf
  chown root:turnserver /etc/turnserver/turnserver.conf 2>/dev/null || true

  # Install and start systemd units
  cp "${APP_DIR}/deploy/arch/allied-links.service" /etc/systemd/system/allied-links.service
  systemctl daemon-reload
  systemctl enable --now turnserver.service caddy.service allied-links.service

  echo "==> [5/5] Native Arch services started:"
  systemctl --no-pager status allied-links.service caddy.service turnserver.service || true
  echo ""
  echo "Done! View logs with: journalctl -u allied-links -f"
fi
