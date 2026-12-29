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
- **Crew** (changed 2026-12-15 at the owner's request): a crew login has two tabs, **Builds** and **Needs attention**. Builds lists jobs at Job scheduled that the crew login is checked on (or that have no crew picked yet), soonest build date first, plus the ones at Build complete in the last 30 days. Crew can open only those jobs and jobs with an open problem for them; the server refuses everything else (board, contacts, map, invoices, files, revenue). On a job they see the address, homeowner name and phone, build date, photos and notes, but no insurance, claim or money details. They can take/upload photos, caption, tag and mark up, **delete only photos they took**, and move a build between **Job scheduled and Build complete** (one button, "Mark build complete", with Undo; no photo required). They can't report problems.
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

## Changes of 2026-12-02

- **Duplicate jobs on the board.** Not a saving bug: creating a contact already creates its first job, and "+ Add job" made a second one, with nothing on screen to tell them apart. Now the button reads **+ Another job** and asks first; cards show "Job #N" when a homeowner has more than one job; and an extra job can be removed with **Delete this job** (owners, office, and the rep on their own leads). A homeowner's only job can't be deleted; archive the contact instead.
- **Job type** (Insurance / Retail, default Insurance) and **Total job value** (dollars, stored as cents) are on every job. Value shows on the job header, board card and contact page.
- **What counts as revenue:** the total job value of jobs marked **Paid in full**, in the year of their **Paid date** (Jan 1 – Dec 31). Ticking Paid in full fills the paid date with today (editable); moving a job to "Paid in full / Closed" ticks Paid in full. Unticking clears the date. Jobs already marked paid before this change got their last-updated date as the paid date. Revenue is credited to the rep assigned to the homeowner.
- **Revenue page:** owners (Nicholas and David) see a company wheel and one wheel per rep (every active non-crew user, plus anyone with revenue that year); reps and office staff see only their own wheel; crew have no revenue page. (Changed 2026-12-03 at the owner's request; office staff first saw everything.) Past years can be picked. Paid jobs with no value are counted and called out, never silently treated as $0.
- **Wheel colours:** insurance blue `#257de0`, retail orange `#f47230` (checked for colour blindness). Each wheel lists both amounts and shares beside it, so colour is never the only way to read it.
- **Maps:** Google Maps Platform, because one key covers address suggestions (Places API (New)), the satellite view (Maps JavaScript API, "hybrid" so street names show) and look-ups for typed addresses (Geocoding API). Apple's equivalent needs a paid Apple Developer account. Without `GOOGLE_MAPS_API_KEY` both features are hidden and Google is never contacted.
- Picking a suggestion stores the house's coordinates. Addresses typed by hand or imported are looked up the first time the contact page shows them and saved (when the viewer may edit the contact), so each is looked up once.
- The satellite view is on the new-contact form (once the address is complete) and on the contact page for each property.
- **Backups changed:** photos and documents are copied into `backups/uploads/` once, instead of a full copy of everything every night (14 nights would have meant 14 copies of every photo). The database is snapshotted nightly to `backups/database/` and the last 14 days kept. Restore takes a database snapshot file.

## Changes of 2026-12-03

- **Revenue:** only owners see the company and every rep; reps and office staff see their own wheel.
- **Map tab:** shown to everyone (crew included) once a Google Maps key is set; hidden without one. One marker per house (a house can have several jobs): **green** when any job there has reached Build complete or later (Build complete, Completion docs sent, Depreciation received, Paid in full / Closed); **grey** when every job there ended without a build (Closed: no damage, Denied, Closed: lost); **blue** otherwise. Denied claims count as closed too (changed Dec 2026; shown as "Closed: denied"). Archived homeowners aren't shown. The map opens zoomed to fit every house. Tapping a marker (or a house in the list under the map) shows its jobs with links.
- Houses with no saved location are looked up when the map opens and the location is saved. Anyone may save a *missing* location (it only follows from the address); changing an existing one still needs edit rights.
- **Copying photos into an email:** **Select all** turns on selection with every photo (matching the filters) picked in one tap. **Copy** now works for any number of photos: it puts them on the clipboard as pictures (each resized to at most 1280 px wide, JPEG, with its caption underneath), which paste into Gmail, Outlook and Apple Mail. It stops with a clear message past about 20 MB, the size most email providers accept. One photo is also copied as a plain image for texts. On phones, **Share** (the phone's share sheet straight into Mail) remains the easiest route.
- **Reps' edit rights** were confirmed, not changed: reps can edit, archive, move, value, delete, add photos/files to, share and report on **only** their own assigned contacts and jobs. A test tries 15 kinds of change on another rep's lead and checks every one is refused. Reps can still *view* every contact (the "All contacts" view in the spec) and can create new leads.

## Sign-in with passwords (2026-12-03)

Replaces the "Who's using this?" picker and the shared site password (`SITE_PASSWORD` is no longer used).

- **Accounts:** every person has a unique **username** (lower case, made from their first name unless an owner picks one: `nicholas`, `david`, `paxton`) and an optional **email**. People sign in with either. An email may be shared (Nicholas and David share one): signing in with a shared email asks for the username instead.
- **New accounts and resets:** an owner adds the person (or resets their password) in Settings and is shown a **temporary password once** (12 characters, no look-alike letters). The person must choose their own before they can do anything else. Owners never see or choose anyone's real password.
- **First owner password** on a new server: `docker compose exec app node dist/admin.mjs reset-password nicholas`. The same command recovers access if every owner is locked out.
- **Staying signed in:** until the person signs out, as the owner asked. Browsers cap a cookie at 400 days, so the cookie is renewed (at most once a day) whenever the app is used. A phone that doesn't open the app for over a year would have to sign in again.
- **Sessions:** a random 256-bit token in an httpOnly, SameSite=Lax cookie (Secure over HTTPS); the database stores only its SHA-256, so a copy of the database (or a backup) can't be used to sign in. Sessions end on sign out, "Sign out on my other devices", an owner's "Sign out everywhere", a password reset, changing your own password (other devices), or deactivation.
- **Passwords:** scrypt (N=2^15, r=8, p=1, 16-byte salt), Node's built-in. At least 8 characters; very common passwords, the username, the person's name, and one repeated character are refused.
- **Guessing:** 8 wrong passwords in a row lock that account for 15 minutes (an owner's reset unlocks it); 40 wrong passwords from one network address in 15 minutes pause sign-in from that address. Every wrong answer is delayed slightly, and an unknown username gets the same answer and takes the same time as a wrong password.
- **Owners** see each person's username, email, whether they've set a password, whether they're locked, and how many devices they're signed in on. Everyone else sees only names and roles.
- **"Who took it"** on photos is now always the signed-in person who sent the photo; a device can no longer claim another user. Because photos waiting to upload belong to whoever took them, **Sign out waits** until the device's upload queue is empty (or the person removes failed items).
- **Not built yet:** "Forgot password?" emails (needs an email-sending service; an owner resets instead) and two-step verification. Both can be added later without changing anyone's account.

## Notes, @mentions and reminders (2026-12-03)

- **Notes** are on every job (a **Notes** tab next to Photos), newest first. Anyone signed in can write a note on any job, since notes don't change the job itself; only the author or an owner can delete one. Notes can't be edited (delete and rewrite instead), so a task never points at text that changed after it was assigned.
- **@mentions:** typing `@` suggests active people by username or name. Each active person @-mentioned once or more in a note gets **one task**. @names that aren't a person are pointed out after saving. Mentioning yourself makes a reminder for yourself (no "mentioned you" message).
- **Tasks** stay in the person's **Reminders** until **they** mark them complete (from Reminders or on the note). Only the assignee can complete or reopen a task. Completing it tells the note's author (unless they're the same person); reopening sends nothing and withdraws the unread "completed" notice.
- **The bell** in the header counts open tasks plus unread "completed your task" notices, and opens Reminders: Your tasks, then Updates (mentions and completions from the last two weeks, plus anything unread). The app checks every 30 seconds and whenever you switch back to it, and pops up a message for anything new.
- **Phone notifications** use Web Push. The server makes its own key pair on first use (stored in settings), so there's nothing to configure. Each device turns them on once from Reminders; the subscription is tied to that device's sign-in, so signing out (or an owner's "Sign out everywhere") stops that device's notifications. Devices that switched notifications off are forgotten automatically. On iPhone this needs the Home Screen app (Apple's rule) and HTTPS; the app explains this instead of showing a button that can't work.
- A notification shows who, the homeowner, the street and the start of the note, and opens the note when tapped.

## Logo, colours and invoices (2026-12-03)

- **Logo instead of the name:** the logo uploaded in Settings is shown at the top of the app (sidebar on computers, header on phones), on the sign-in screen, as the Home Screen icon (made square on a white background) and on invoices and photo reports. Uploaded logos have their empty margins trimmed. Without a logo the company name is shown instead. The logo is public (it appears before sign-in).
- **Colours** come from the logo: logo black (#181818) for main buttons and links, barn red (#882527) for highlights, olive available as a quiet extra. "Done/paid" badges stay green, and delete buttons stay bright red so they don't look like main buttons.
- **Company details:** address, phone and website are in Settings → Company, filled in with 801 Hadley Rd, Raleigh, NC 27610 / 919-691-5444 / NCFarmerRoofing.com wherever empty.
- **Who can invoice:** owners, office staff and the rep assigned to the job (the same people who can edit the job). Crew and other reps don't see invoices.
- **Items** come from a fixed list: the seven headings asked for, each with a short general description that fits most jobs (editable per invoice), plus **Other** with a name you type. Each item has one cost. Numbers start at 1001 and are shared across all jobs.
- **Totals:** Total = the sum of the item costs. Deposit Made is optional. Final Amount Due/Paid is the total minus the deposit unless a different amount is typed in. Picking "Paid" prints PAID on the invoice.
- **Sending:** "Send invoice" asks which email to use: Outlook (Microsoft 365, outlook.office.com), Outlook.com, the Outlook app (phones), Gmail, or the device's mail app (mailto:). On phones that can share files, **Share PDF** hands the PDF itself to Outlook/Gmail/Mail as an attachment. The others open a new email with the homeowner's address, a subject and a message filled in, including a link to the invoice PDF; links can't attach files. The person checks it and presses Send in their email program, so the CRM records "sent via Outlook" when the email was opened, not when it was delivered. The choice is remembered per device.
- **Full Outlook sending** (sending from inside the CRM, with the PDF attached, without opening Outlook) needs the app registered with Microsoft (a Microsoft 365 admin creates an "app registration") and isn't built yet.
- **The invoice link** in the email opens the PDF without signing in (a random 144-bit address, like photo share links) and stops working if the invoice is deleted. Each send also saves the PDF to the job's Files as type "Invoice".
- Invoices don't change the job's Total job value or Paid in full; revenue still comes from those job fields.

## Revenue periods and email templates (2026-12-04)

- **Revenue periods:** Year to date (the current year, Jan 1 to today; past years show the full year), Quarterly (Q1 Jan–Mar, Q2 Apr–Jun, Q3 Jul–Sep, Q4 Oct–Dec of a chosen year; quarters that haven't started are greyed out) and All time. Every period uses the same rule: jobs marked Paid in full, by paid date.
- **Email templates** are written by owners in Settings, with `{{placeholders}}` for 26 customer, job, sender and company details. A placeholder with nothing to fill for that job is left blank and pointed out before sending; a misspelt placeholder is left as typed so it's noticed.
- **Starter templates:** the three emails NC Farmer Roofing supplied (Welcome and next steps; Final invoice and Google review; Following up), word for word with `[Contact First Name]` filled in, plus Inspection scheduled, Adjuster meeting confirmation and Work scheduled. They're created once; deleting them doesn't bring them back.
- **Who can email a homeowner:** owners, office staff and the assigned rep (the people who can edit the contact). Crew can't.
- **Ways to send:** from the CRM (when the company mailbox is set up), opened ready to send in Outlook (Microsoft 365), Outlook.com, the Outlook app (phones), Gmail or the device's mail app, or copied (subject and message separately). Everything is recorded in the contact's Emails list: "Sent from the CRM", "Opened in Outlook" (the CRM can't see whether it was then sent), or "Copied".
- **Sending from the CRM** goes through the company mailbox by SMTP (set in .env, README 6b). It's sent *from* the company address with *reply-to* set to the sender's own email, so replies reach the right person. If the mailbox refuses it, nothing is recorded as sent. Emails are plain text with a simple HTML copy (clickable links).
- **Invoices** can use a template as their message ("Final invoice and Google review" is picked first when it exists). Sent from the CRM, the PDF is attached. Opened in Outlook/Gmail, a link to the PDF is added at the end, since those links can't attach files.

## Send from my Outlook (2026-12-04)

- **Why not a password:** Microsoft is switching off password-based sending (SMTP AUTH Basic) for Microsoft 365 by default at the end of December 2026 and removing it in 2027. So Outlook sending uses Microsoft's supported method: an app registration in Microsoft Entra, OAuth 2.0 sign-in (authorization code with PKCE), and the Microsoft Graph `sendMail` API.
- **Each person connects their own mailbox** (owners asked for reps to send from their own email). Emails and invoices go out from that mailbox, are saved in its Sent Items, and replies come back to it. Two people may connect the same shared mailbox (Nicholas and David both use info@).
- **Permissions requested:** delegated Mail.Send, User.Read, offline_access, openid, email, profile; admin consent is granted once for the company. The CRM can only send as whoever connected, never read mail.
- **Tokens:** the refresh token Microsoft returns is stored encrypted (AES-256-GCM, key derived from the client secret), so a database copy or backup alone can't send mail. Access tokens stay in memory only. Renewing the client secret means everyone connects again. If Microsoft ends the connection (password change, admin removal), the person is told to reconnect and nothing is sent.
- **Order of choices** in Send: Send from my Outlook (when connected) → Send from the CRM (when a mailbox is set up with SMTP) → Open in Outlook/Gmail/Mail → Copy. If Outlook is set up but the person hasn't connected yet, "Send from my Outlook" shows a Connect Outlook link that returns them to the same page.
- **Fixed alongside:** the offline service worker no longer saves pages opened from server addresses (invoice PDFs, Connect Outlook) as the app's offline copy.

## Revenue counts on the deposit date (Dec 2026)

- **Changed rule (replaces "Paid in full, by paid date" above):** a job's total value counts toward revenue on its **Deposit date**, in that date's year and quarter. The deposit date is filled in with today the first time a job reaches **Job scheduled** or any later stage, and can be typed or corrected on the job (Details). Ticking Paid in full on a job with no deposit date uses the paid date. Jobs in Closed: no damage, Denied or Closed: lost don't count.
- **Existing jobs:** jobs already at Job scheduled or later got a deposit date of one week before their build date (about when the deposit came in), or else their paid date, or else the day they entered their current stage.
- **Follow up soon** is a pipeline stage right after New lead.
- **Inspection scheduled / Inspection complete** were removed from the pipeline (not used). The board goes New lead → Follow up soon → Agreement signed. Old stage history keeps the names; the inspection date field and Inspection photo album are unchanged.
- **Last name and phone are optional** on a contact (new, edit and CSV import). A typed phone still needs 7+ digits; Call/Text buttons only show when there is a phone.

## Board, map and revenue leader (Dec 2026)

- **Board:** sales reps see only the jobs assigned to them (enforced by the server) and have no rep filter. Owners and office open the board on their own jobs (Dec 17, 2026) and pick "All reps" or another rep to see more; Clear goes back to their own. Reps still see every house on the Map, read-only for jobs that aren't theirs.
- **Map colours:** green = Build complete or later; blue = in progress; **orange = warm lead** (Follow up soon); grey = closed (Denied, Closed: lost, Closed: no damage). Closed houses are hidden until **Show closed** is ticked (off each time the map opens).
- **Leading this quarter:** the Revenue page tells everyone which rep or owner has the most revenue in the current calendar quarter. Only the name is shown, never the amount; a tie names both; "nobody yet" when there is none.

## Online invoice payments (Stripe)
- **Connect:** an owner pastes the Stripe secret key in Settings → Online payments. The CRM checks it with Stripe, creates the webhook (`/api/public/stripe/webhook`) itself, and keeps the key and webhook secret in the settings table on the server. The key is never sent back to a browser (only its last 4 characters). Test keys (`sk_test_`) work the same, with Stripe's test cards.
- **Pay link:** `/api/public/invoice/<token>/pay` opens a Stripe Checkout page (hosted by Stripe) for the amount still due: the final amount, unless the invoice is marked paid. Settings → Online payments → "Homeowners can pay by": **bank transfer only** (default; ACH, $5 Stripe fee at most) or bank transfer and card (whatever is turned on in the Stripe Dashboard). Card and bank details never reach the CRM. The link is added to invoice emails, and the invoice page has Copy pay link / Open pay page.
- **Marked paid:** the webhook (signature checked) or the thank-you page after paying records the payment. A card payment is paid right away; a bank transfer is "processing" until Stripe confirms it a few days later (and the pay link says so, to prevent paying twice). When paid, the invoice's final amount switches to "paid", a note goes on the job, and the rep and owners get a phone notification. A failed bank transfer gets a note and a notification, and the link works again. Repeated or late Stripe events never undo a paid or failed payment.
- **Not automatic:** the job's stage and its Paid in full box are left to people, since one job can have several invoices (deposit, ACV, final).

- **Search finds archived contacts:** typing in Contacts search also lists matching archived contacts, after the active ones, with their Archived badge. Without a search, archived contacts stay hidden unless Show archived is ticked.

## Needs attention, deposits, board order (2026-12-15)

- **Needs attention** (leaks, installation errors, other): owners, office and the job's rep report a problem from the job page (Report a problem), optionally for one crew login (otherwise any crew). The crew gets a phone notification, sees it on their Needs attention tab (with a count), and marks it fixed with an optional note; the rep, the owners and whoever reported it are told. Both steps leave a note on the job. A problem never changes the job's stage (a Paid in full job stays paid); the board card shows "⚠ 1 open issue" and the board has a "need attention" link to the list. Owners and office see every problem (Open / Fixed); reps see the ones on their own jobs. Crew can't create problems (owner's decision).
- **Deposit links**: on a job's Invoices tab, **+ Request deposit** takes an amount (and an optional "what it's for") and makes a Stripe pay link to text, email or copy to the homeowner. It uses the same Stripe account and the same "Homeowners can pay by" setting as invoices. One link is one payment; a failed bank transfer can be retried with the same link; an unpaid link can be turned off. When paid: a note on the job, a phone notification to the rep, the person who made the link and the owners, the job's **deposit date** is filled in (if empty) so its value starts counting toward revenue, and the next invoice made for the job starts with the deposits paid online.
- **Board order**: within each stage, the job moved into that stage most recently is at the top (was oldest first).
- **The job keeps its crew** (2026-12-15): the crew checked on a job when it's scheduled stays on it after the build. The contact page and the job page show **Crew: …** before the build and **Installed by: …** from Build complete on. Every change to a job's crew leaves a note ("Crew: Cody Crew." / "Crew removed from this job."), so there's a record of who it was. A new Needs attention problem goes to that crew by default (the first active crew login checked on the job); it can still be changed to another crew or Any crew.

## Quarterly reports (2026-12-16)

- The live Google Sheets links were replaced (Google's mobile app won't allow outside data without a desktop browser). Instead, **Settings → Quarterly reports** (owners) keeps one **Excel file per quarter**, made automatically right after each quarter ends (the server checks every hour) and stored with the CRM's files, so it's in the nightly backup. **Download this quarter so far** makes one on the spot. Owners can **Make again** (rebuilt from today's data, for corrections) or make one for an earlier quarter.
- Each file: **Summary** (this quarter vs last quarter vs the year so far: leads, jobs sold and value, builds, paid in full, closed without a sale, close rate, average days lead→sold and sold→built, online deposits and invoice payments, problems; then by rep, by lead source, by crew, and the pipeline by stage; three charts), **Monthly**, **Contacts** (with phones and emails), **Jobs**, **Builds**, **Problems**. Lists show everything as it stood when the file was made; the quarter numbers count by date: leads by date added, sold by deposit date, built by the first day at Build complete, closed by the day the job entered a closed stage. Dates are the company's local days.
- The old spreadsheet links were turned off when this shipped (their key was deleted).

## Automatic emails (2026-12-16)

- **Settings → Email sending** (owners): connect the company mailbox (IONOS by default: smtp.ionos.com, port 587). The address and password are checked with the mail server before they're saved, kept in the server's settings, and never sent back to a browser. A connected mailbox also turns on **Send from the CRM** for emails and invoices. A mailbox set in .env still works and can't be changed from Settings.
- For each stage (except New lead) the owner picks an email template, or **No email** (the default). When a job moves into that stage, the homeowner gets that template, filled in for the job, from the company mailbox, signed by the job's rep, with replies going to the rep.
- It waits **5 minutes** first (the server checks every 30 seconds); if the job has moved to another stage by then, nothing is sent, so a mistaken drag sends nothing. Each job gets each stage's email **once**, even if it moves back and forward again. One that wasn't sent (skipped or failed) tries again the next time the job moves into that stage, with the job's details as they are then (2026-12-16: a test job skipped before its roof system was filled in otherwise never got its warranty).
- Not sent (with a note on the job saying why): no email address on file, a merge field the template needs is empty on the job (for example the adjuster's name), the template was deleted, the mailbox was disconnected, or the mail server refused it. Archived contacts are skipped quietly. Sent emails appear in the contact's email history as "Sent automatically" and as a note on the job. The last 15 are listed in Settings.

## Warranty certificate (2026-12-16)

- The **Limited Lifetime Workmanship Warranty** (the company's own PDF, with the $85 service call) is filled in for each job: homeowner name, installation completion date (the day the job first reached Build complete, else its build date), property address, roof system, and date of issuance (the paid date, else today). It's signed **Niko F** and **David M** in a script font (Great Vibes; text in Carlito, as in the certificate; both SIL Open Font License, in server/assets/warranty).
- Jobs have a **Roof system** pick-list with the two systems the company installs: **CertainTeed Lifetime Architectural Shingle Roof System** and **JD Metal Standing Seam Metal Roof System**. A job where nobody picked one uses the default (**Settings → Email sending → Default roof system**, CertainTeed unless changed), so the warranty still goes out if a rep forgets.
- The warranty email's **CertainTeed registration steps** (link, Register Product, Landmark 50, Full roof replacement, upload the installation agreement, within 60 days) appear only for CertainTeed roofs. Templates can do this with `{{#certainteed}}…{{/certainteed}}` (or `{{#jd_metal}}…{{/jd_metal}}`): the text between is kept only for that roof system.
- **Paid in full / Closed** emails carry the certificate by default: pick the new **Your workmanship warranty** template for that stage (or any other template), and the PDF is attached and saved in the job's Files as "Warranty certificate". Any stage can attach it ("Attach the warranty certificate"). If the completion date is unknown, the email isn't sent and the job gets a note saying what to fill in.
- Owners, office and the job's rep can open the certificate from the job's details (**View warranty certificate**).

## Estimates (2026-12-16)

- **Job page → Estimates** (owners, office and the job's rep, like invoices). A new estimate starts from a template: **CertainTeed Landmark**, **CertainTeed Landmark Pro (Max Def)**, or **JD Metal Standing Seam**. Each has its cover photo, default line item (scope of work with Perma-Boots, upgraded ventilation, ice and water shield, drip edge as needed, and the warranties in detail), its color chart, and the company's Terms and Conditions (the company's own pages, word for word). Every line item, the price, the color and the notes can be changed per estimate; items can be added or removed. **Set price** (typed in), not per square (owner's decision).
- The estimate PDF follows the company's estimate design: cover, line items (on one page when a slightly smaller size fits), summary with signature lines, color chart, terms. The **rep's signature is put in automatically** (the job's assigned rep, in a script font) with the date it was sent.
- **Send to sign** emails the homeowner a private link from the company mailbox (replies go to the rep); **Copy signing link** is for texting it. The homeowner opens it on any phone or computer with no account, reads the estimate (or the full PDF), picks a color, adds a note, types their name, draws their signature, and checks "I agree to sign this estimate electronically…". The rep sees when it was opened (a note on the job).
- When signed: the signed PDF, with a **Signature Certificate** page (name, email it was sent to, date and time, IP address, device, the agreement wording, a reference code), is saved in the job's Files as a **Signed agreement**; the homeowner and the rep each get a copy by email; the rep and the owners get a phone notification; the job gets a note. A signed estimate can't be changed, voided or deleted. **The job's stage isn't changed, and no deposit link is shown** (owner's decision).
- A voided or deleted estimate's link stops working.

## Photos PDF and downloads on iPhone (Dec 2026)

- **Make PDF** (Photos tab, while selecting; owners, office and the job's rep): the selected photos in the order shown, **one per page** (landscape photos get a landscape page), each with the address, "Photo 3 of 12", when it was taken and its caption. Saved to the job's **Files** as **Photos (PDF)** ("Photos - {street} - {date}.pdf"), with a Download button. Up to 150 photos per PDF.
- **Downloads on iPhone/iPad**: a download link there opens the file full screen, and the installed app has no Back button on that screen (the "stuck on the invoice PDF" bug). Every Download in the app (invoice, estimate and file previews, Files, photos, quarterly reports) now opens the **share sheet** on iPhone/iPad instead (Save to Files, Print, Mail, AirDrop). Other devices download as before. The photo report no longer auto-downloads on iPhone; it shows a Download button.

## Photos grouped by album (Dec 2026)

- The Photos tab shows one section per album, **Build first** (owner's request: build photos kept apart from the rest), then Inspection, Adjuster meeting and Completion, each with a count. While selecting, each section has **Select build** (etc.), so a build-only PDF, download or share takes one tap. The viewer, Select all and Make PDF follow the on-screen order.
- **Album for new photos** starts at **Build** for crew logins and for jobs at Job scheduled or Build complete; otherwise Inspection. It can still be changed before taking photos, and photos can be moved with Move to album.
- Crew still can't see Files on jobs or contacts (unchanged).

## Work order agreement and Job scheduled notifications (Dec 2026)

- **Job page → Estimates → Work order agreement**: the company's one-page Work Order Agreement Form (wording word for word, shared/workOrders.ts). **+ Work order** fills it in from the job: owner name, insurance company, property address, phone, email, claim #. **Nothing is required** (owner's decision): anything the job doesn't have is left blank; the policy # isn't kept on jobs, so it starts blank. Any blank can be changed before sending. Owners, office and the job's rep (like estimates); crew can't see it.
- Sending: **Email to sign** (a short fixed email with the link; no template, owner's request), **Copy link** (to text), or **Sign here now** (opens the signing page on the rep's device for the homeowner to sign in person). One open work order per job; **Void** stops its link.
- The homeowner can fill in blanks that are still empty (not change what the rep filled in), types their name, draws their signature and checks the e-sign box. The rep's side is signed automatically (script font, like estimates). Signed: PDF with a signature certificate saved in Files as a Signed agreement ("Signed Work Order - street.pdf"), copies emailed to the homeowner and the rep, phone notification to the rep and the owners, a note on the job, and an empty insurance company or claim # on the job is filled in from the form.
- **Job scheduled → owners notified** (owner's request): every owner gets a phone notification when a job moves to Job scheduled ("Job scheduled: name", address, build date, who moved it), except the owner who moved it, and except an Undo of Mark build complete (Build complete back to Job scheduled).

## Photo PDFs newest first, captions under photos (Dec 2026)

- Make PDF and the photo report put the selected photos in order of when they were taken, newest first, whatever album they're in or the order they were picked. The job's Photos tab keeps its album sections (Build, Inspection, Adjuster meeting, Completion), so the newest photos often sit lower on screen than they appear in the PDF.
- A photo's caption is printed directly below it.
