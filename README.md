# Allied Links (AL)

An invite-only, old-school imageboard with a group messenger and voice rooms. English and Russian.

- **Walls** (boards like `/b/`): anyone can read; only members can post. Every post waits for an admin's approval; posts by admins and root appear at once. Threads, replies, images, `>greentext`, `>>123` quote links, catalog view.
- **Languages**: English for everyone; Russian only after login. Members switch with "Language: EN / RU" at the bottom of every page (the first visit after login picks the browser's language). Chat notices and messages for members come in each person's language.
- **Themes**: Yotsuba and Yotsuba B (classic), and Modern (clean cards; turns dark when the device is in dark mode). Picked at the bottom of every page.
- **Login by email**: no passwords. A 6-digit code (and a link) is emailed.
- **Trust tree**: you join only with an invite code. The member who made it becomes your sponsor. Ban someone and everyone who depends only on them falls too; their sponsors get a strike. A second sponsor ("vouch") protects you and everyone below you.
- **Rules page**: a numbered list of what is not allowed, in both languages, edited by root on **admin → rules**. New members must accept it when they register. Staff can pick "rule 3" as the reason for a strike or ban.
- **Messenger**: groups only, no private messages. Root creates groups and picks the members ("everyone" groups also take in every new member). Messages can be edited and deleted by their author, reacted to (👍 ❤️ 😂 😮 😢 👎) and pinned by admins. Every group has voice rooms: when someone enters the empty room, a new empty one appears below it.
- **Chat auto-moderation** (**admin → auto-moderation**): banned words (`word*` catches endings, Latin/Cyrillic look-alikes count as the same), no links from members younger than N days, no flooding or repeating. Repeated blocked messages mute the sender in chat for a while.
- **For admins**: the full history of every chat group, including deleted messages and earlier versions of edited ones (**admin → chat history**). Root adds and removes admins on **admin → admins** or with one click on anyone's profile.

## The rules (where to change them)

All these numbers are in [config.txt](config.txt) (STRIKES_TO_BAN_MEMBER, INVITES_MEMBER, MAX_SPONSORS…): change them there and restart the site.

| | member | admin | root |
|---|---|---|---|
| invite codes | 3 per 14 days | 15 per 7 days | unlimited |
| strikes until ban | 3 | 10 | can't be banned |
| posts need approval | yes | no | no |
| can strike / time-ban / ban | – | members | members and admins |
| create walls, chat groups, make admins, unban | – | – | yes |

- A permanent ban collapses the whole branch below the person, except people who also have a second sponsor who is still active.
- When someone is banned, each of their sponsors gets a strike. Reaching the strike limit is a ban too, so it can chain upwards.
- Time bans only make the person read-only for a while. Nobody else is affected.
- Admins see a preview of exactly who would fall before confirming a ban. Root can unban, and optionally bring back the collapsed branch.

## Try it on your computer

You need Node.js 22.13 or newer (you have 24).

1. Double-click `run-local.cmd`.
2. Open http://localhost:3000
3. Log in with `root@allied.test`. No email is sent locally: the code appears in the black window.

To act as a second person at the same time, open http://127.0.0.1:3000 in another tab: the browser keeps separate logins for `localhost` and `127.0.0.1`.

Run the tests (trust rules, auto-moderation, translations) with `npm test`. Every new English phrase needs a Russian line in [src/lang/ru.js](src/lang/ru.js): the test lists any that are missing.

## Console copy in Google Docs

With `CONSOLE_MIRROR` set (see `config.txt`), the site writes a short copy of its console to a file in the Google Drive folder: one line per event, login codes, login links and email addresses hidden. A small script inside the Google Doc «Консоль сайтика» copies new lines into the doc once a minute, with nothing else running: open the doc, Extensions → Apps Script, paste [tools/console-apps-script.gs](tools/console-apps-script.gs), run `setup` once and allow access.

## Put it online

The best fit is one small Linux server (VPS) running Docker Compose with three containers:

- **app**: the site (Node.js + SQLite in one file, images on disk; everything in one Docker volume)
- **caddy**: gets free HTTPS certificates automatically. HTTPS is required: browsers allow the microphone only on secure sites.
- **turn** (coturn): relays voice for people behind strict routers or mobile networks, where direct peer-to-peer connections fail.

Why not shared hosting or "serverless": the messenger needs a permanently running server with WebSockets, and voice needs UDP ports. A VPS with Docker gives you both, and moving to another provider is just copying one volume.

### Steps

1. **Rent a VPS**: Ubuntu 24.04, 1–2 GB RAM, a public IPv4 address. A data center in Europe (Netherlands, Germany, Finland) gives good speed both for Russia and for the rest of the world.
2. **Get a domain** and add a DNS `A` record pointing to the server's IP (for example `board.example.com`).
3. **Install Docker** on the server:
   ```
   curl -fsSL https://get.docker.com | sh
   ```
4. **Copy this folder** to the server, for example to `/opt/allied_links` (WinSCP works fine from Windows). You don't need `node_modules`, `data` or `local.env`.
5. **Fill in the settings**:
   ```
   cd /opt/allied_links
   cp .env.example .env
   nano .env
   ```
   Set `DOMAIN`, `ROOT_EMAIL`, the SMTP settings and a long random `TURN_SECRET`.
6. **Open the ports** in the provider's firewall (and `ufw`, if it is on): TCP 80 and 443, UDP 443, TCP and UDP 3478, UDP 49160–49200.
7. **Start it**:
   ```
   docker compose up -d --build
   ```
8. Open `https://your-domain`, log in with `ROOT_EMAIL`, create the first wall in **admin → walls**, make invite codes in **invites**, and create chat groups in **admin → chat groups**.

If the provider puts servers behind NAT (AWS, Google Cloud, Oracle), uncomment the `--external-ip` line in `docker-compose.yml` and put the public IP there.

### Deploying on Arch Linux

Arch Linux includes `nodejs` (v24+), `caddy`, `coturn`, and `docker` in the official `extra` repository, so you can run Allied Links either in **Docker Compose** or **natively via `systemd`** (using ~50 MB RAM without container overhead):

1. Copy the repository to `/opt/allied_links`, create `.env` from `.env.example`, and fill in `DOMAIN`, `ROOT_EMAIL`, and `SMTP_*`:
   ```bash
   cd /opt/allied_links
   cp .env.example .env
   nano .env
   ```
2. Run the automated Arch setup script in either Docker or native mode:
   ```bash
   # Option A: Docker Compose (app + caddy + coturn containers)
   sudo bash deploy/arch/setup-arch.sh --docker

   # Option B: Native Arch systemd services (nodejs + caddy + coturn via pacman)
   sudo bash deploy/arch/setup-arch.sh --native
   ```
   The script configures kernel UDP buffers (`/etc/sysctl.d/99-allied-links.conf`), generates `TURN_SECRET` if blank, sets up UFW firewall rules (`80/tcp`, `443/tcp`, `443/udp`, `3478/tcp`, `3478/udp`, `49160:49200/udp`), and starts the services.
3. For native mode, data is stored in `/var/lib/allied-links` and logs are available via `journalctl -u allied-links -f`.

### Deploying on Umbrel Server (umbrelOS)

This repository is structured as a ready-to-use **Umbrel Community App Store** ([`umbrel-app-store.yml`](umbrel-app-store.yml) + [`allied-allied-links/`](allied-allied-links/)) with automatic code updates from GitHub Releases:

#### Option A: Install from the Umbrel GUI App Store (recommended)
1. Push this repository to your GitHub account (e.g. `https://github.com/yourname/allied-links`) and set your repo name once:
   ```bash
   node tools/set-github-repo.mjs yourname/allied-links
   git commit -am "Set GitHub repo for Umbrel App Store" && git push
   ```
   GitHub Actions ([`.github/workflows/release-umbrel.yml`](.github/workflows/release-umbrel.yml)) automatically runs the test suite and publishes a multi-arch (`amd64` + `arm64`) image to `ghcr.io/yourname/allied-links:latest`.
2. In your Umbrel web interface, open **App Store → `•••` (top right) → Community App Stores → Add**, paste `https://github.com/yourname/allied-links`, and click **Add**.
3. Open **Allied Links App Store** in Umbrel and click **Install** on **Allied Links**.
4. **Updating the code**:
   - **Built-in bundle & Umbrel store updates**: Pushing changes, a `v*` tag, or publishing a GitHub Release runs `.github/workflows/release-umbrel.yml`, syncing `package.json` and Umbrel manifests and repacking `allied-allied-links/app-bundle.tar.gz` into the default branch.
   - **Instant update from GitHub Releases**: When the container starts (`docker-entrypoint.sh`), in `GITHUB_UPDATE_MODE=release` it checks `https://api.github.com/repos/<owner>/<repo>/releases/latest` and only downloads newer `src/` and `public/` releases (semver comparison; no fallback/downgrade on missing releases). Set `GITHUB_UPDATE_MODE=branch` to track `GITHUB_BRANCH`, or `GITHUB_UPDATE_MODE=off` to rely strictly on the store bundle.
   - **Ports & Cloudflare**: Umbrel UI opens the app on `3080` (via `app-gateway`). The `web` container also binds `3081/tcp` (direct LAN HTTP) and `3443/tcp` (built-in HTTPS origin with auto-generated ECDSA P-256 certificate in `/data/tls/`, or drop your Cloudflare Origin CA cert/key there). For Cloudflare: proxy your domain (`A -> public IP`, `SSL/TLS: Full`) with an Origin Rule rewriting destination port to `3443`, and create a **DNS-only** (grey cloud) `A` record for `TURN_HOST` (e.g. `turn.example.com -> public IP`) forwarding `3478/tcp+udp` and `49160-49200/udp` for Coturn WebRTC voice.
   - **Persistent settings**: Edit `/home/umbrel/umbrel/app-data/allied-allied-links/data/umbrel.env` on your Umbrel server to configure `DOMAIN`, `BASE_URL`, `HTTPS_PORT`, `ROOT_EMAIL`, `TURN_HOST`, `TURN_EXTERNAL_IP`, `SMTP_*`, or `GITHUB_TOKEN` (if your GitHub repo is private). `coturn` automatically loads `TURN_SECRET`, `DOMAIN`, `TURN_PORT`, and `TURN_EXTERNAL_IP` from this same file.

#### Option B: Direct SSH Install (`deploy/umbrel/setup-umbrel.sh`)
If you prefer to build and install directly on the Umbrel Server over SSH without a public GitHub container registry:
```bash
sudo bash deploy/umbrel/setup-umbrel.sh
```

### Russian law: what the site does and what is in the settings

- **No data abroad (152-FZ art. 12):** every file is served from the site itself (no CDN, fonts, analytics or captcha; the CSP forbids anything else); login emails go through a Russian mail service (`SMTP_PRESET`, see below).
- **Consent (152-FZ):** registration requires ticking the consent box (checked on the server); the time and the policy version are stored (`users.consent_at`, `consent_version`). When the policy text changes, raise `PRIVACY_VERSION` in `src/privacy.js` and members are asked again.
- **Deleting an account:** Settings → "Delete my account". Personal data is erased at once; posts, messages and files are hidden and kept for the storage period, then wiped by the daily rotation. In ORI mode the former name, email and phone are kept hidden for the same period, so root can still answer a lawful request (admin → records finds them by the old name or email).
- **Nothing is destroyed early:** deleting or rejecting a post, deleting a wall or a chat group, rejecting a chat file only hides the content; it is wiped after the storage period (at least a year, as the user asked: 149-FZ needs a year of records and six months of content).
- **Admin → site settings → "Law and data":** ORI mode (records who sent what, when and from which IP; 149-FZ art. 10.1), the storage period (at least 365 days), voice rooms on/off, and the phone field at registration (off / optional / required).
- **Owner contact:** set it in site settings; it shows in the footer and in the privacy policy, and the admin pages warn while it is empty. Root can export everything kept about a member under admin → records.
- **Rules:** a rule ending with `[RF]` links to the list of information prohibited in Russia; the built-in auto-moderation list covers VPN and gambling ads, drug sales and suicide groups. "18+" is in the footer of every page.

### Email

Use a Russian mail service so members' emails stay in Russia (152-FZ, art. 12): set `SMTP_PRESET=yandex` (or `mailru`, `rambler`, `beget`) and put the mailbox and its "app password" in `SMTP_USER` / `SMTP_PASS`. `SMTP_HOST` / `SMTP_PORT` override the preset for your own mail server in Russia. The site prints a warning at start if the host is not a known Russian service (a preset, a .ru / .su / .рф domain, or your own server by IP address), and if SMTP_PRESET has a typo.

If neither `SMTP_PRESET` nor `SMTP_HOST` is set, the codes are printed to the log instead. That is also the emergency way in as root:
```
docker compose logs -f app
```

### Everyday commands (on the server, in /opt/allied_links)

| What | Command |
|---|---|
| status | `docker compose ps` |
| logs | `docker compose logs -f app` |
| update after copying new files | `docker compose up -d --build` |
| backup | `docker compose exec app node src/backup.js` then `docker compose cp app:/data ./backup-$(date +%F)` |
| stop | `docker compose down` (data stays in the volume) |

## Limits worth knowing

- Voice is peer-to-peer: everyone in a room sends audio to everyone else. Rooms are capped at 10 people. For bigger rooms the next step is adding a media server (for example LiveKit) in front of the voice rooms.
- One SQLite file handles thousands of members easily. Images are stored on the server's disk.
