# NC Farmer Roofing CRM

One web app to track every insurance roofing lead from first contact to paid in full, with job photos and documents kept on each job. Works on phones in the field (installable from the home screen, photos upload when the signal comes back) and in desktop browsers in the office.

- **Board**: 15 pipeline stages plus Closed: no damage, Denied and Closed: lost. Drag cards or use the stage dropdown; every move is logged.
- **Contacts**: homeowners with one or more properties, each with one or more jobs. Search, filters, duplicate warning, tap-to-call/text, directions.
- **Photos**: take or upload, stamped with date, GPS, who took it and job. Albums, tags, mass select, copy to another job, share, zip download, mark up, before/after, company-wide feed.
- **Files**: agreements, scopes, supplements, permits and more, previewed in the app.
- **Sharing and reports**: public read-only gallery links you can turn off; PDF photo reports with your logo.
- **Import** from a Pipedrive people CSV.

There is no password login yet: a "Who's using this?" picker sets the current user on each device. Set `SITE_PASSWORD` so only people with the shared password can open it.

---

## Contents

1. [Run it on your computer](#1-run-it-on-your-computer)
2. [Run the tests](#2-run-the-tests)
3. [First deploy on a fresh VPS](#3-first-deploy-on-a-fresh-vps)
4. [Updating](#4-updating)
5. [Backups and restoring](#5-backups-and-restoring)
6. [Settings (.env)](#6-settings-env)
7. [How it's built](#7-how-its-built)

---

## 1. Run it on your computer

### With Docker (same as the server)

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine with the compose plugin).

```bash
git clone <your-repo-url> crm
```

```bash
cd crm
```

```bash
docker compose up --build
```

Open **http://localhost:3000**. (Caddy also serves https://localhost with a local certificate your browser will warn about; that's expected on a laptop. If ports 80/443 are already taken on your computer, run `docker compose up --build app backup` to skip Caddy.) Data lives in the `crm-data` Docker volume; stop with Ctrl+C.

### Without Docker (for development)

You need Node.js 22 or newer.

```bash
npm install
```

```bash
npm run dev
```

Open **http://localhost:5173**. The API runs on port 3000 with data in `./data` (created on first run). Front-end and server changes reload automatically.

To run the production build without Docker:

```bash
npm run build
```

```bash
DATA_DIR=./data npm start
```

On first start the app creates the database, runs migrations and adds the starting users: **Nicholas Falk** and **David McPherson** (owners) and **Paxton Merriss** (sales rep). Rename or add users in **Settings**.

---

## 2. Run the tests

```bash
npm install
```

```bash
npx playwright install --with-deps chromium
```

```bash
npm test
```

`npm test` runs, in order:

1. `npm run typecheck`: TypeScript for the server, front end and tests.
2. `npm run test:unit`: Vitest unit and API tests (duplicate matching, CSV mapping, EXIF reading, stage moves, report PDFs, sharing, every role's permissions, site password) against a throwaway database.
3. `npm run build`.
4. `npm run test:e2e`: Playwright clicks every control in the app at **390 × 844 (phone)** and **1280 × 800 (desktop)** against the real server with a fresh database and upload folder (`.test-data/`, wiped each run). Any browser console error fails a test.
5. `npm run verification`: rewrites **VERIFICATION.md** from the results.

GitHub Actions runs the same on every push (`.github/workflows/ci.yml`) and also builds the Docker image and checks it starts.

Test fixtures (photos with and without GPS, a PDF, a Pipedrive CSV with good, duplicate and broken rows) are in `tests/fixtures/`; `npm run fixtures` regenerates the images and PDF.

---

## 3. First deploy on a fresh VPS

Use a **VPS** (for example a Hostinger VPS plan with Ubuntu 24.04), not shared web hosting: the app is a long-running process and needs a permanent disk for photos. 2 GB RAM and 40 GB+ disk is plenty for 3–10 users; photos are what grows.

**HTTPS is required**: phones only allow the camera, location and offline mode on HTTPS. Caddy (included) gets a free certificate automatically.

### 3.1 Point your domain at the server

In your domain's DNS settings, add an **A record** for the name you'll use (for example `crm.yourcompany.com`) pointing to the VPS's IP address. Do this first; it can take a few minutes to take effect.

### 3.2 Install Docker on the server

Log in to the server:

```bash
ssh root@YOUR_SERVER_IP
```

Install Docker (official script; works on Ubuntu and Debian):

```bash
curl -fsSL https://get.docker.com | sh
```

Check it works:

```bash
docker compose version
```

Make sure the firewall allows web traffic (if `ufw` is on):

```bash
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable
```

### 3.3 Get the code

For a private GitHub repo, create a [deploy key or personal access token](https://docs.github.com/en/authentication) first.

```bash
git clone https://github.com/YOUR-ORG/YOUR-REPO.git /opt/crm
```

```bash
cd /opt/crm
```

### 3.4 Set your settings

```bash
cp .env.example .env
```

```bash
nano .env
```

Set at least `DOMAIN=crm.yourcompany.com` and a `SITE_PASSWORD`. Save with Ctrl+O, Enter, Ctrl+X. See [Settings](#6-settings-env) for every option.

### 3.5 Start it

```bash
docker compose up -d --build
```

The first build takes a few minutes. Then open **https://crm.yourcompany.com**: enter the site password, pick your name, and you're in. Everything restarts on its own after a reboot.

Useful commands (run in `/opt/crm`):

```bash
docker compose ps
```

```bash
docker compose logs -f app
```

```bash
docker compose restart app
```

### 3.6 Put it on phones

Open the site in Safari (iPhone) or Chrome (Android), then **Share → Add to Home Screen** (iPhone) or **⋮ → Install app** (Android). It opens full-screen like an app. Allow camera and location when asked so photos get stamped with GPS.

---

## 4. Updating

```bash
cd /opt/crm
```

```bash
git pull
```

```bash
docker compose up -d --build
```

Database migrations run automatically when the app starts. Data in the `crm-data` volume is untouched by updates.

---

## 5. Backups and restoring

### What gets backed up

The `backup` container makes a backup **every night at 2 AM** (server time zone from `TZ`): a safe SQLite snapshot (taken while the app keeps running) plus every uploaded photo and document, in one dated file:

```
/opt/crm/backups/crm-backup-2026-11-29_0200.tar.gz
```

Backups older than **14 days** are deleted automatically (`BACKUP_KEEP_DAYS`).

Make one right now:

```bash
docker compose exec backup node dist/backup.mjs --once
```

### Copy backups off the server (do this regularly)

A backup on the same server doesn't help if the server dies. From **your own computer**:

```bash
scp -r root@YOUR_SERVER_IP:/opt/crm/backups ./crm-backups
```

Or keep a folder in sync (Mac/Linux; only copies new files):

```bash
rsync -av root@YOUR_SERVER_IP:/opt/crm/backups/ ./crm-backups/
```

### Restore a backup

This replaces everything in the app with the backup's contents.

1. Stop the app:

   ```bash
   docker compose stop app
   ```

2. Restore (use the file name you want from `ls backups`):

   ```bash
   docker compose run --rm --no-deps backup node dist/backup.mjs --restore /backups/crm-backup-2026-11-29_0200.tar.gz
   ```

3. Start the app again:

   ```bash
   docker compose start app
   ```

To restore onto a **new server**: do steps 3.1–3.4, copy the backup file into `/opt/crm/backups/`, run `docker compose up -d --build`, then do the three restore steps above.

### Without Docker

```bash
DATA_DIR=./data BACKUP_DIR=./backups node dist/backup.mjs --once
```

```bash
DATA_DIR=./data BACKUP_DIR=./backups node dist/backup.mjs --restore ./backups/<file>.tar.gz
```

---

## 6. Settings (.env)

Copy `.env.example` to `.env`. All settings are optional except `DOMAIN` on a real server.

| Setting | Default | What it does |
|---|---|---|
| `DOMAIN` | `localhost` | The address Caddy serves with HTTPS (e.g. `crm.yourcompany.com`). |
| `SITE_PASSWORD` | *(empty = off)* | One shared password, asked once per device. Strongly recommended: without it anyone who finds the URL can see customer data. Public photo share links never ask for it. Changing it signs every device out. |
| `MAX_UPLOAD_MB` | `50` | Largest photo or document per upload. |
| `DATA_DIR` | `/data` | Where the database (`crm.db`) and `uploads/` live inside the container. Keep `/data` with Docker; set `./data` when running without Docker. |
| `TZ` | `America/New_York` | Server time zone (logs and backup time). |
| `BACKUP_HOUR` | `2` | Hour (0–23) the nightly backup runs. |
| `BACKUP_KEEP_DAYS` | `14` | How many days of backups to keep. |
| `APP_PORT` | `3000` | Port the app is published on at 127.0.0.1 on the server (for local access and troubleshooting). |

Company name, address and logo for photo reports are set in the app under **Settings**.

---

## 7. How it's built

- **One Node.js server** (Fastify, TypeScript) serves the web app and its API, keeps data in **SQLite** (Drizzle ORM) and files on disk. Everything worth keeping is in one folder (`/data`): `crm.db` and `uploads/`.
- **Front end**: React + Vite + Tailwind CSS, installable as a PWA. A service worker caches the app so it opens with no signal; photos are queued in IndexedDB and upload when the connection returns.
- **Photos**: originals kept untouched; `sharp` makes thumbnails and screen-size copies; `exifr` reads date and GPS from camera-roll photos.
- **PDF reports**: `pdf-lib` on the server.
- **Storage** goes through one interface (`server/storage.ts`), so S3-compatible storage can replace the local disk later without touching the rest of the code.
- **Identity**: `server/auth.ts` turns the picker's cookie into the current user; to add real login later, replace that one function.

```
app/          front end (React)            server/       API (Fastify)
shared/       constants used by both       db/migrations SQL migrations (run on start)
tests/e2e/    Playwright tests             tests/unit/   Vitest tests
tests/fixtures sample photos, PDF, CSV     scripts/      build, backup helpers, fixtures, VERIFICATION.md
data/         database + uploads (git-ignored; a Docker volume in production)
```

See **DECISIONS.md** for the choices made where the spec was silent, and **VERIFICATION.md** for the test-by-test record of every control.
