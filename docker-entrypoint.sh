#!/bin/sh
# Allied Links container entrypoint:
# 1. Loads persistent /data/umbrel.env (creating a template on first start if missing).
# 2. If GITHUB_REPO="owner/repo" is set to a real repository, pulls the latest GitHub Release
#    (or branch) tarball into /app/src and /app/public before starting the server.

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
ROOT_EMAIL=root@umbrel.local
ROOT_NAME=root
BASE_URL=http://umbrel.local:3080
DOMAIN=umbrel.local
MAX_UPLOAD_MB=4
TURN_SECRET=${RAND_SECRET}

# Russian SMTP preset (yandex | mailru | rambler | beget)
SMTP_PRESET=
SMTP_USER=
SMTP_PASS=
MAIL_FROM=

# Automatic code updates from GitHub on container start:
# Set GITHUB_REPO=owner/repo (e.g. myuser/allied-links)
# GITHUB_UPDATE_MODE=release (pulls latest GitHub Release) or branch (pulls GITHUB_BRANCH)
GITHUB_REPO=${GITHUB_REPO:-}
GITHUB_UPDATE_MODE=release
GITHUB_BRANCH=main
GITHUB_TOKEN=
EOF
    chmod 600 "$ENV_FILE" 2>/dev/null || true
    echo "[init] Created default configuration at $ENV_FILE"
  fi

  # Export non-empty settings from /data/umbrel.env
  while IFS= read -r line || [ -n "$line" ]; do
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

# Optional auto-update from GitHub Release or branch tarball
if [ -n "${GITHUB_REPO:-}" ] && [ "${GITHUB_REPO}" != "owner/repo" ] && [ "${GITHUB_REPO}" != "allied-links/allied-links" ]; then
  echo "[auto-update] Checking GitHub (${GITHUB_REPO}, mode=${GITHUB_UPDATE_MODE:-release})..."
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

    (async () => {
      let tarUrl = `https://codeload.github.com/${repo}/tar.gz/refs/heads/${branch}`;
      let label = `branch:${branch}`;

      if (mode === "release") {
        const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
        if (res.ok) {
          const data = await res.json();
          if (data.tarball_url) {
            tarUrl = data.tarball_url;
            label = `release:${data.tag_name || "latest"}`;
          }
        } else {
          console.log(`[auto-update] No published release found (HTTP ${res.status}), falling back to ${label}`);
        }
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
