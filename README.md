# NC Farmer Roofing CRM

One web app to track every insurance roofing lead from first contact to paid in full, with job photos and documents kept on each job. Works on phones in the field (installable from the home screen, photos upload when the signal comes back) and in desktop browsers in the office.

- **Board**: 16 pipeline stages plus Closed: no damage, Denied and Closed: lost. Drag cards or use the stage dropdown; every move is logged.
- **Contacts**: homeowners with one or more properties, each with one or more jobs. Search, filters, duplicate warning, tap-to-call/text, directions, address suggestions and a satellite view of the house (with a Google Maps key).
- **Photos**: take or upload, stamped with date, GPS, who took it and job. Albums, tags, mass select, copy to another job, share, zip download, mark up, before/after, company-wide feed.
- **Files**: agreements, scopes, supplements, permits and more, previewed in the app.
- **Sharing and reports**: public read-only gallery links you can turn off; PDF photo reports with your logo.
- **Emails from templates**: email any homeowner from a template filled in with their details; send from the CRM, open it ready to send in Outlook or Gmail, or copy it. Every email is kept on the contact.
- **Invoices**: quick invoices on every job (pick items from a list, enter costs; total, deposit and final amount worked out), as a PDF with your logo and details, sent with Outlook, Gmail or your phone's mail app.
- **Notes and @mentions**: notes on every job; @mention someone to give them a task that stays in their Reminders (the bell at the top) until they mark it complete, with phone notifications both ways.
- **Map**: every job on one map, green once built, with a tap-through to each job (with a Google Maps key).
- **Revenue**: year-to-date wheels, split into insurance and retail. Owners see every rep and the company; reps see their own.
- **Import** from a Pipedrive people CSV.

Everyone signs in with their own username (or email) and password, and stays signed in on that phone or computer until they sign out. Owners add people and reset forgotten passwords in **Settings**. Photo share links open without signing in.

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
2. `npm run test:unit`: Vitest unit and API tests (duplicate matching, CSV mapping, EXIF reading, stage moves, report PDFs, sharing, every role's permissions, sign-in, passwords and lockout) against a throwaway database.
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

Set at least `DOMAIN=crm.yourcompany.com` (and `GOOGLE_MAPS_API_KEY` for maps). Save with Ctrl+O, Enter, Ctrl+X. See [Settings](#6-settings-env) for every option.

### 3.5 Start it

```bash
docker compose up -d --build
```

The first build takes a few minutes. Everything restarts on its own after a reboot.

### 3.5a First sign-in

Nobody has a password yet the very first time, so give the first owner a temporary one from the server:

```bash
docker compose exec app node dist/admin.mjs reset-password nicholas
```

It prints a temporary password. Open **https://crm.yourcompany.com**, sign in with username `nicholas` and that password, and choose your own. From then on, add everyone else (and reset forgotten passwords) in **Settings → Users**: each new person gets a temporary password to pass on, and chooses their own the first time they sign in.

To see everyone's username:

```bash
docker compose exec app node dist/admin.mjs list
```

If every owner is ever locked out, the same `reset-password` command works for any username.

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

**Notifications** (someone @mentions you, or completes your task): after adding the app to the Home Screen, open it from there, tap the **bell** at the top, then **Turn on notifications** and allow them. On iPhone this only works from the Home Screen app (iOS 16.4 or newer); Android phones and computers can also turn them on in the browser. Each phone has to turn them on once. Signing out stops that phone's notifications.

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

The `backup` container makes a backup **every night at 2 AM** (server time zone from `TZ`) into `/opt/crm/backups`:

```
backups/
  database/crm-2026-12-02_020000.db.gz   one snapshot of the database per night (contacts, jobs,
  database/crm-2026-12-03_020000.db.gz   history, settings). Small: a few MB. The last 14 days are kept.
  uploads/                               every photo and document ever uploaded, each copied once
```

Photos and documents never change after they're uploaded, so each one is copied into the backup **once**, not again every night. That keeps the backup to about one extra copy of your photos. Photos deleted in the app stay in the backup, so any of the 14 database snapshots can be restored complete with its photos.

Database snapshots older than **14 days** are deleted automatically (`BACKUP_KEEP_DAYS`).

Make one right now:

```bash
docker compose exec backup node dist/backup.mjs --once
```

### Copy backups off the server (do this regularly)

A backup on the same server doesn't help if the server dies or its disk fails. From **your own computer** (Mac/Linux), keep a folder in sync; after the first time it only copies what's new:

```bash
rsync -av root@YOUR_SERVER_IP:/opt/crm/backups/ ./crm-backups/
```

### Restore a backup

This replaces the app's database with the chosen night's snapshot and puts back any photos it needs.

1. Stop the app:

   ```bash
   docker compose stop app
   ```

2. Pick a snapshot (`ls backups/database`) and restore it:

   ```bash
   docker compose run --rm --no-deps backup node dist/backup.mjs --restore /backups/database/crm-2026-12-02_020000.db.gz
   ```

3. Start the app again:

   ```bash
   docker compose start app
   ```

To restore onto a **new server**: do steps 3.1–3.4, copy your `crm-backups` folder to `/opt/crm/backups/`, run `docker compose up -d --build`, then do the three restore steps above.

### Without Docker

```bash
DATA_DIR=./data BACKUP_DIR=./backups node dist/backup.mjs --once
```

```bash
DATA_DIR=./data BACKUP_DIR=./backups node dist/backup.mjs --restore ./backups/database/<file>.db.gz
```

### How much it holds

- **The database** (contacts, jobs, history) is tiny. Tens of thousands of contacts and jobs fit in well under 1 GB, and SQLite itself can hold far more than a roofing company will ever need.
- **Photos are what fill the disk.** Each photo takes about **3–5 MB** (the untouched original plus a thumbnail and a screen-size copy). That's roughly **250 photos per GB**.
- **Backups on the same server take about the same again**, so plan for about **2× your photos**.

Rough example: 300 jobs a year × 40 photos each = 12,000 photos ≈ 50 GB of photos, or about **100 GB a year with backups**. Check how many photos your crews really take, compare it with your server's disk, and either upgrade the disk when it gets near full or keep backups on your own computer or an online storage service instead (see "Copy backups off the server").

Check disk use on the server at any time:

```bash
df -h /
```

```bash
docker system df -v | grep crm-data
```

### Updates keep your data

Updating the app (section 4) never touches your data. Everything lives in the `crm-data` Docker volume, and when a new version needs new fields (like Total job value), it **adds** them on start and keeps everything already there. The one command that deletes data is `docker compose down -v` (the `-v` removes the volume). Don't use `-v` unless you mean to wipe the app.

---

## 6. Settings (.env)

Copy `.env.example` to `.env`. All settings are optional except `DOMAIN` on a real server.

| Setting | Default | What it does |
|---|---|---|
| `DOMAIN` | `localhost` | The address Caddy serves with HTTPS (e.g. `crm.yourcompany.com`). |
| `MAX_UPLOAD_MB` | `50` | Largest photo or document per upload. |
| `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET` | *(empty = off)* | "Send from my Outlook": each person connects their own Microsoft 365 mailbox. See 6c. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | *(empty = off)* | The company mailbox for "Send from the CRM" (emails, and invoices with the PDF attached). See 6b. |
| `GOOGLE_MAPS_API_KEY` | *(empty = off)* | Turns on address suggestions while typing and the satellite view of each house. See 6a. |
| `DATA_DIR` | `/data` | Where the database (`crm.db`) and `uploads/` live inside the container. Keep `/data` with Docker; set `./data` when running without Docker. |
| `TZ` | `America/New_York` | Server time zone (logs and backup time). |
| `BACKUP_HOUR` | `2` | Hour (0–23) the nightly backup runs. |
| `BACKUP_KEEP_DAYS` | `14` | How many days of backups to keep. |
| `APP_PORT` | `3000` | Port the app is published on at 127.0.0.1 on the server (for local access and troubleshooting). |

Company name, address and logo for photo reports are set in the app under **Settings**.

### 6a. Google Maps key (address suggestions and satellite view)

Optional. Without a key the app works as before: addresses are typed in full and no map is shown.

1. Go to https://console.cloud.google.com and sign in with the company Google account.
2. Create a project (for example "NC Farmer Roofing CRM").
3. Open **Billing** and add a card. Google requires one, even though it gives every account a free monthly allowance for each Maps service; a small team usually stays near or within it. Check Google's current [Maps pricing](https://mapsplatform.google.com/pricing/) and set a **budget alert** (Billing → Budgets & alerts, e.g. $10) so there are no surprises.
4. Open **APIs & Services → Library** and turn on these three:
   - **Maps JavaScript API** (the satellite view)
   - **Places API (New)** (address suggestions)
   - **Geocoding API** (finding houses whose address was typed by hand or imported)
5. Open **APIs & Services → Credentials → Create credentials → API key**. Then **edit the key** to lock it down:
   - *Application restrictions*: **Websites**, and add `https://crm.yourcompany.com/*` (and `http://localhost:3000/*` to use it on your own computer).
   - *API restrictions*: **Restrict key**, and tick only the three APIs above.
6. Put the key in `.env` on the server:

   ```
   GOOGLE_MAPS_API_KEY=AIza...your key...
   ```

7. Restart the app:

   ```bash
   docker compose up -d
   ```

This key is meant to be used in the browser (Google designs it that way). The two restrictions in step 5 are what stop anyone else from using it.

---

### 6b. Sending email from the CRM (optional)

Without this, emails and invoices open ready to send in Outlook, Gmail or the phone's mail app. With it, the CRM sends them itself from your company mailbox (invoices with the PDF attached), and replies go to the person who sent them (their email in Settings → Users).

Add these to `.env` on the server, then run `docker compose up -d`:

**Microsoft 365 (Outlook) mailbox**

```
SMTP_HOST=smtp.office365.com
SMTP_PORT=587
SMTP_USER=info@ncfarmerroofing.com
SMTP_PASS=the mailbox password
SMTP_FROM=NC Farmer Roofing <info@ncfarmerroofing.com>
```

**Not recommended for Microsoft 365.** Microsoft is turning off this password-based sending ("SMTP AUTH Basic authentication") by default at the end of December 2026 and plans to remove it entirely in 2027 ([Microsoft's announcement](https://techcommunity.microsoft.com/blog/exchange/exchange-online-to-retire-basic-auth-for-client-submission-smtp-auth/4114750)). An admin can switch it back on for one mailbox for now (Microsoft 365 admin center → Users → Active users → the mailbox → Mail → Manage email apps → **Authenticated SMTP**), but it will stop working when Microsoft removes it. For Outlook, use "Open in Outlook" (works with no setup), or connect the CRM to Microsoft 365 properly (not built yet; ask for it).

**Google Workspace / Gmail mailbox**

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=info@ncfarmerroofing.com
SMTP_PASS=a 16-letter app password
SMTP_FROM=NC Farmer Roofing <info@ncfarmerroofing.com>
```

Google needs an **app password**: Google Account → Security → 2-Step Verification (must be on) → App passwords → make one for "NC Farmer Roofing CRM".

Any other email provider works the same way with its "SMTP" server name, port and password. When it's set up, Settings → Email templates says "Sending from the CRM is on", and "Send from the CRM" appears when emailing. If the mailbox refuses an email, the CRM says so and nothing is marked as sent.

### 6c. Send from my Outlook (Microsoft 365)

Each person connects their own Outlook once (their name at the top → **Connect Outlook** → sign in with Microsoft). After that, emails and invoices they send from the CRM go out **from their own mailbox** right away (invoice PDFs attached), a copy is saved in their Outlook **Sent Items**, and replies come back to their inbox. No passwords are stored in the CRM; Microsoft gives it a sign-in token that's kept encrypted.

**One-time setup** by your Microsoft 365 admin (about 15 minutes):

1. Go to **https://entra.microsoft.com** and sign in as the admin.
2. **Applications → App registrations → New registration.**
   - Name: `NC Farmer Roofing CRM`
   - Supported account types: **Accounts in this organizational directory only**
   - Redirect URI: platform **Web**, address `https://crm.yourcompany.com/api/microsoft/callback` (your real CRM address)
   - Click **Register**.
3. On the app's **Overview** page, copy the **Application (client) ID** and the **Directory (tenant) ID**.
4. **Authentication → Add URI** (under Web), add `http://localhost:3000/api/microsoft/callback` too if you want to try it on your own computer. Save.
5. **Certificates & secrets → New client secret.** Description `CRM`, expires **24 months** → Add. Copy the **Value** right away (it's shown only once). Put a reminder in your calendar to make a new one before it expires; when you replace it, everyone clicks **Connect Outlook** once more.
6. **API permissions → Add a permission → Microsoft Graph → Delegated permissions**, tick **Mail.Send**, **User.Read**, **offline_access**, **openid**, **email** and **profile** → Add permissions. Then click **Grant admin consent for (your company)** → Yes.
7. Put the three values in `.env` on the server:

   ```
   MS_TENANT_ID=the Directory (tenant) ID
   MS_CLIENT_ID=the Application (client) ID
   MS_CLIENT_SECRET=the secret Value
   ```

8. Restart: `docker compose up -d`. Everyone now sees **Connect Outlook** under their name.

The CRM can only send as the person who connected, from their own mailbox. Two people can connect the same shared mailbox (for example info@). Anyone who hasn't connected can still use **Open in Outlook**.

## 7. How it's built

- **One Node.js server** (Fastify, TypeScript) serves the web app and its API, keeps data in **SQLite** (Drizzle ORM) and files on disk. Everything worth keeping is in one folder (`/data`): `crm.db` and `uploads/`.
- **Front end**: React + Vite + Tailwind CSS, installable as a PWA. A service worker caches the app so it opens with no signal; photos are queued in IndexedDB and upload when the connection returns.
- **Photos**: originals kept untouched; `sharp` makes thumbnails and screen-size copies; `exifr` reads date and GPS from camera-roll photos.
- **PDF reports**: `pdf-lib` on the server.
- **Storage** goes through one interface (`server/storage.ts`), so S3-compatible storage can replace the local disk later without touching the rest of the code.
- **Sign-in**: `server/auth.ts` turns the session cookie into the current user on every request. Passwords are stored as scrypt hashes (`server/lib/passwords.ts`); each signed-in device is a row in `sessions`, holding only a hash of the cookie's token (`server/lib/sessions.ts`).

```
app/          front end (React)            server/       API (Fastify)
shared/       constants used by both       db/migrations SQL migrations (run on start)
tests/e2e/    Playwright tests             tests/unit/   Vitest tests
tests/fixtures sample photos, PDF, CSV     scripts/      build, backup helpers, fixtures, VERIFICATION.md
data/         database + uploads (git-ignored; a Docker volume in production)
```

See **DECISIONS.md** for the choices made where the spec was silent, and **VERIFICATION.md** for the test-by-test record of every control.
