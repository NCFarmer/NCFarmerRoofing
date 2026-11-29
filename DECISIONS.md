# DECISIONS

Choices made where the spec was silent or left an option open. Each keeps every promise the UI makes.

## Stack

- **Drizzle + better-sqlite3 instead of Prisma.** The spec allows either. Drizzle needs no separate query-engine binary, so the Docker image is smaller and builds the same on any VPS. Schema: `server/db/schema.ts`; SQL migrations: `db/migrations/` (in place of `/prisma`). Migrations run automatically on start.
- **Node 22** (the spec says 20+). Several current libraries (Vite 8, better-sqlite3 13) require 22, which is the current LTS.
- **Integer ids** for every table; share links use a separate random 144-bit token.
- **Timestamps are ISO-8601 UTC strings.** Dates without a time (date of loss, build date) are stored as `YYYY-MM-DD` and shown as written.
- **Server bundle** is built with esbuild into `dist/server.mjs`; the front end with Vite into `dist/public/`.
- **Playwright is pinned to 1.63.0** so local runs use the same Chromium build that CI installs.

## Users and permissions

- **Identity** comes from the `uid` cookie set by the "Who's using this?" picker. All routes read `request.user` from one middleware (`server/auth.ts`), so real login replaces `identify()` only.
- **Site password** is stored on the device as an HMAC of the password (cookie `site`). Changing `SITE_PASSWORD` signs every device out.
- **Sales reps** can view every contact, job, photo and file (spec: "All contacts view shows every contact"), but can only edit, move, add photos or files, share and report on **their own leads**. Reps can create leads and assign them to anyone who isn't crew.
- **Crew** can see every job read-only (board, job page, files) but cannot move stages or edit job fields (decision listed in spec §9). They can take/upload photos on any job, caption, tag, mark up and copy photos, and **delete only photos they took**.
- **Office** can do everything except Settings and the company photo feed.
- **The board shows every lead to everyone** (it is the team pipeline) with a rep filter. Cards a person can't move have a disabled stage dropdown and can't be dragged. "My leads by default" applies to the Contacts list, as the spec's table says.
- **There must always be one active owner**: the last owner can't be deactivated or demoted (otherwise nobody could reach Settings).
- **Assigned rep** can be any active user except crew.

## Contacts and duplicates

- **Duplicate match** = same phone (last 10 digits) **or** same street (normalized: case, punctuation, "Street"→"st", "North"→"n", …) with the same ZIP or city. Archived contacts count, so an archived lead isn't re-created by accident.
- The form asks the server for matches first (a normal answer, not an error), shows them, and only saves when there are none or the person taps **Save anyway**. The API also refuses a duplicate unless `force: true` is sent.
- **Search** matches name (either order), address (street, city, state, ZIP) and phone. Phone matching only applies to phone-looking text (digits, spaces, `()+.-`), so "a1b2c3" doesn't match phone numbers.
- **Archived filter** shows archived contacts only; turning it off shows active ones.
- **Edit address** (per property) was added to the contact page; without it a typo in an address could never be fixed.
- New properties default to state **NC**.

## Pipeline

- Moving to the stage a job is already in does nothing and writes no history.
- **A StageChange row is also written when a job is created** ("Created in New lead"), so the history starts at the beginning. Every move after that writes exactly one row; rows are never edited.
- **Appeal** keeps the job in Denied and marks it "Appealing" (`deniedAction = appeal`); it is not a stage move, so it writes no StageChange. Request re-inspection and Close as lost are moves and are logged.
- Claim decision "denied" does **not** move the stage by itself; nothing is automatic.
- Days in stage counts whole days since the last move ("Today in stage" on day 0).

## Photos

- **Every photo goes through the device's upload queue** (IndexedDB), online or not, so there is one code path. Each item has a client id; the server stores a retried upload only once.
- **Stamps**: in-app camera photos use the device clock and the device location captured when "Take photo" is tapped. Camera-roll photos use their EXIF date and GPS; with no EXIF date the file's own modified time is used; with no GPS the photo shows **"No location"** (the device's current location is never used as a guess).
- **EXIF time zone**: EXIF dates are local times. The photo's own offset is used when present; otherwise the device's IANA time zone *as it was on the photo's date* (so a June photo uploaded in November gets daylight-saving time); otherwise the device's current offset.
- **Stamps are shown, not burned into the image.** Originals stay byte-for-byte as uploaded. Stamps appear on thumbnails, in the viewer, in PDF reports, and on the shared gallery's dates.
- Three files per photo: the untouched original, a 480 px square thumbnail, and an 1800 px "display" copy for the viewer (faster on phones).
- **Copy to another job** duplicates the files, stamps, caption and tags (so deleting one never affects the other). The target album is chosen in the dialog, or each photo keeps its album.
- **Mark up** saves a new photo (`originalPhotoId` → the original); the original is untouched. The copy keeps the original's stamps, album, caption and tags. Deleting an original keeps its marked-up copies.
- **Mass select**: tap to add, drag across thumbnails (start the drag sideways on phones so vertical swipes still scroll), Select all = every photo matching the current filters. The action bar keeps all its buttons in place (disabled until something is picked) so the grid never jumps while selecting.
- **Share (Web Share API)** only shows where the browser can share files. If the browser needs a fresh tap after the files are prepared (iOS), the button says "Share now".
- **Copy (single photo)** shows where the browser can put images on the clipboard; it is disabled with more than one photo selected (Download zip is the multi-photo path).
- **Date filter** is a single day in the device's time zone.
- **HEIC**: iPhones convert to JPEG when a photo is picked in the browser; a file the server can't read as an image is rejected with a clear message and can be removed from the queue.
- The upload panel stays open after the last upload so the person sees "Nothing is waiting to upload."
- Uploads resume on: app start, the `online` event, returning to the app, every 20 s while items wait, and **Retry now**. (They do not upload while the app is fully closed; they go as soon as it is opened again.)
- The service worker caches the app shell, recent API answers (network first) and thumbnails, so the app opens and shows recent jobs with no signal. Cached answers are cleared when the user is switched. Share links are never cached.

## Files

- Accepted: PDF, JPEG, PNG, WebP, GIF (checked by file content, not the name).
- PDFs are previewed with pdf.js inside the app (iPhone's built-in PDF frame only shows page 1). Images preview directly.
- Rename keeps the original extension.

## Sharing and reports

- Share links can cover all photos on the job (including ones added later) or a fixed selection.
- A turned-off or unknown link shows a plain message; its photo URLs stop working immediately.
- The gallery shows the company name, the job address and photo dates — no homeowner name, phone or claim details.
- **Report captions** are prefilled from each photo's caption and are used for that report only (they don't overwrite the photo's caption).
- Report layout: US Letter, header (logo, company name and address, "Photo report", homeowner, job address, claim number, date), then photos two per page with a stamp line (date, location, who took it) and the caption. The file is named `Photo report YYYY-MM-DD - <street>.pdf` and saved to Files as **Other**.
- Text the PDF fonts can't print (emoji etc.) is replaced with "?" rather than failing the report.

## Import

- The whole CSV is sent with each step (preview, check, import), so no half-finished import state lives on the server.
- Mapping targets: full name (split into first/last), first name, last name, phone, email, house number + street, city, state, ZIP, one-column full address (used when the separate parts are missing), owner, lead source, storm tag, notes.
- **Required fields apply to imports too**: rows without a name, phone, or complete address (street, city, state, 5-digit ZIP) are reported as failed with the reason, never dropped silently.
- Several numbers in one Pipedrive phone cell → the first is used.
- Owner names are matched to users; unknown owners are assigned to the person importing, with a note in the summary. Unknown lead sources become "other", with a note.
- Duplicates are checked against existing contacts and earlier rows in the same file; **Skip** is the default, **Import anyway** is a per-row choice.

## Deployment

- **Caddy** in docker-compose provides HTTPS with an automatic certificate. With `DOMAIN=localhost` it uses a local certificate, so `docker compose up` works on a laptop.
- The app is also published on `127.0.0.1:3000` (server-only) for local use and troubleshooting.
- Cookies are marked `Secure` automatically when the request came over HTTPS.
- **Backups** run in a separate `backup` container using the same image: a SQLite online backup (safe while the app runs) plus the uploads folder, as one dated `.tar.gz` in `./backups`, nightly at `BACKUP_HOUR` (default 2 AM), keeping `BACKUP_KEEP_DAYS` (default 14). Restore is a command in the same image.
- **Licence**: private (all rights reserved), since this is the company's own system. Switch to MIT later if the owner prefers.
- The Docker build stage includes compilers so native modules build even where no prebuilt binary fits (e.g. ARM servers).

## Controls added during the build

Listed with their tests in VERIFICATION.md (rows A01–A19): site password screen, "Keep using …" in the picker, Clear buttons on filters, Edit address, files list on the contact page, Done selecting, the Copy-to-job dialog, Copy link, View original, mark-up tools/Undo/Cancel, Remove in the upload panel, Reactivate user, import step buttons, public gallery viewer, Back to job, job-page links, the fold/unfold for insurance details, rename/delete confirm buttons.
