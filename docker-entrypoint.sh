#!/bin/sh
# Allied Links container entrypoint:
# 1. Loads persistent /data/umbrel.env (creating a template on first start if missing).
# 2. Auto-populates STUN_URLS / TURN_URLS from TURN_HOST (or DOMAIN) and TURN_PORT when unset.
# 3. If GITHUB_REPO="owner/repo" is set and GITHUB_UPDATE_MODE is not off, pulls newer code
#    from GitHub Releases (semver check, no downgrade/fallback) or branch tarball into /app.

set -e

ENV_FILE="/data/umbrel.env"
if [ -d "/data" ] && [ -w "/data" ]; then
  if [ ! -f "$ENV_FILE" ]; then
    RAND_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
    cat >"$ENV_FILE" <<EOF
# Allied Links settings (persisted in /data/umbrel.env on Umbrel / Docker).
# After editing this file, restart the app in Umbrel to apply changes.

SITE_NAME=Allied Links
TZ=Europe/Moscow
ROOT_EMAIL=root@algaming.party
ROOT_NAME=root
DOMAIN=algaming.party
BASE_URL=https://algaming.party
HTTPS_PORT=3443
MAX_UPLOAD_MB=4
TURN_HOST=turn.algaming.party
TURN_PORT=3478
TURN_EXTERNAL_IP=89.112.3.246
TURN_SECRET=${RAND_SECRET}

# Russian SMTP preset (yandex | mailru | rambler | beget)
SMTP_PRESET=
SMTP_USER=
SMTP_PASS=
MAIL_FROM=

# Automatic code updates from GitHub on container start:
# GITHUB_UPDATE_MODE=release (only updates if a newer GitHub Release exists) | branch | off
GITHUB_REPO=${GITHUB_REPO:-Key3952/Allied-Links}
GITHUB_UPDATE_MODE=release
GITHUB_BRANCH=main
GITHUB_TOKEN=
EOF
    chmod 600 "$ENV_FILE" 2>/dev/null || true
    echo "[init] Created default configuration at $ENV_FILE"
  fi

  # Export non-empty settings from /data/umbrel.env
  while IFS= read -r line || [ -n "$line" ]; do
    line="$(printf '%s' "$line" | tr -d '\r')"
    case "$line" in
      ''|\#*) continue ;;
    esac
    key="$(printf '%s' "$line" | cut -d= -f1 | tr -d '[:space:]')"
    val="$(printf '%s' "$line" | cut -d= -f2-)"
    if [ -n "$key" ] && [ -n "$val" ]; then
      eval "cur=\${$key:-}"
      if [ -z "$cur" ] || [ "$cur" = "allied-links/allied-links" ] || [ "$cur" = "owner/repo" ]; then
        export "$key=$val"
      fi
    fi
  done <"$ENV_FILE"
fi

# Auto-populate WebRTC STUN/TURN URLs from TURN_HOST (or DOMAIN) and TURN_PORT if unset
if [ -z "${STUN_URLS:-}" ] || [ -z "${TURN_URLS:-}" ]; then
  TURN_TARGET="${TURN_HOST:-${DOMAIN:-}}"
  TURN_PORT_NUM="${TURN_PORT:-3478}"
  if [ -n "$TURN_TARGET" ]; then
    [ -z "${STUN_URLS:-}" ] && export STUN_URLS="stun:${TURN_TARGET}:${TURN_PORT_NUM}"
    [ -z "${TURN_URLS:-}" ] && export TURN_URLS="turn:${TURN_TARGET}:${TURN_PORT_NUM}?transport=udp,turn:${TURN_TARGET}:${TURN_PORT_NUM}?transport=tcp"
  fi
fi

# Optional auto-update from GitHub Release or branch tarball
UPDATE_MODE="$(printf '%s' "${GITHUB_UPDATE_MODE:-release}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
if [ -n "${GITHUB_REPO:-}" ] && [ "${GITHUB_REPO}" != "owner/repo" ] && [ "${GITHUB_REPO}" != "allied-links/allied-links" ] && [ "$UPDATE_MODE" != "off" ] && [ "$UPDATE_MODE" != "none" ] && [ "$UPDATE_MODE" != "false" ]; then
  echo "[auto-update] Checking GitHub (${GITHUB_REPO}, mode=${UPDATE_MODE})..."
  if node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const { execFileSync } = require("node:child_process");

    const repo = process.env.GITHUB_REPO.trim();
    const mode = (process.env.GITHUB_UPDATE_MODE || "release").trim().toLowerCase();
    const branch = (process.env.GITHUB_BRANCH || "main").trim();
    const token = (process.env.GITHUB_TOKEN || "").trim();
    const headers = { "User-Agent": "Allied-Links-Updater" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const parseVer = s => String(s || "").trim().replace(/^v/i, "").split(".").map(n => Number.parseInt(n, 10) || 0);
    const isNewer = (remote, local) => {
      const a = parseVer(remote), b = parseVer(local);
      for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
        if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
      }
      return false;
    };

    let localVer = "0.0.0";
    try { localVer = JSON.parse(fs.readFileSync("/app/package.json", "utf8")).version || "0.0.0"; } catch {}

    (async () => {
      let tarUrl = `https://codeload.github.com/${repo}/tar.gz/refs/heads/${branch}`;
      let label = `branch:${branch}`;

      if (mode === "release") {
        const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
        if (!res.ok) {
          console.log(`[auto-update] No published release accessible (HTTP ${res.status}); using built-in v${localVer}.`);
          return;
        }
        const data = await res.json();
        if (!data.tarball_url) {
          console.log(`[auto-update] Release response missing tarball_url; using built-in v${localVer}.`);
          return;
        }
        if (data.tag_name && !isNewer(data.tag_name, localVer)) {
          console.log(`[auto-update] Built-in v${localVer} is up to date (latest release: ${data.tag_name}).`);
          return;
        }
        tarUrl = data.tarball_url;
        label = `release:${data.tag_name || "latest"}`;
      }

      const dl = await fetch(tarUrl, { headers });
      if (!dl.ok) throw new Error(`HTTP ${dl.status} fetching ${tarUrl}`);
      const buf = Buffer.from(await dl.arrayBuffer());
      const tmpDir = fs.mkdtempSync("/tmp/allied-update-");
      const tarFile = path.join(tmpDir, "repo.tar.gz");
      fs.writeFileSync(tarFile, buf);
      execFileSync("tar", ["-xzf", tarFile, "-C", tmpDir, "--strip-components=1"]);

      if (fs.existsSync(path.join(tmpDir, "src")) && fs.existsSync(path.join(tmpDir, "public"))) {
        fs.cpSync(path.join(tmpDir, "src"), "/app/src", { recursive: true, force: true });
        fs.cpSync(path.join(tmpDir, "public"), "/app/public", { recursive: true, force: true });
        if (fs.existsSync(path.join(tmpDir, "package.json"))) {
          fs.copyFileSync(path.join(tmpDir, "package.json"), "/app/package.json");
        }
        console.log(`[auto-update] Updated /app/src and /app/public from ${repo} (${label})`);
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    })().catch(err => {
      console.warn(`[auto-update] Skipped (${err.message}); using built-in code.`);
    });
  '; then
    :
  fi
fi

exec "$@"
