# B-Mark Client Approval Portal

This is a working first release of the *Client Approval Portal Developer Brief* (10 Nov 2026). It has two connected experiences on one backend:

| | URL | Who |
|---|---|---|
| Internal dashboard | `http://localhost:4400/` | Admin, Head of Social Media, Account Manager, Content Creator |
| Client portal | `http://localhost:4400/c/<private-link>` | One client per private link + password |

## Run it

Requires **Node 22.13+**. There is nothing to install: no dependencies and no build step.

```bash
node --no-warnings server.js          # http://localhost:4400 — seeds demo data on first run
node --no-warnings tests/acceptance.js   # end-to-end check of the brief's acceptance list
node --no-warnings tests/settings.js     # System Owner + every setting
node --no-warnings tests/team.js         # Graphic Designer role + temporary passwords
node --no-warnings tests/passwordless.js # link-only clients + email-only team sign-in
node --no-warnings scripts/add_team.js   # create accounts from data/team.json (see below)
node --no-warnings seed.js --reset    # wipe the database, then restart the server
```

Settings (environment variables): `PORT` (4400), `DATA_DIR` (`./data`), `SECURE_COOKIES=1` (turn this on behind HTTPS), `GOOGLE_API_KEY` (optional live Drive check).

### Demo accounts (local test values from `seed.js`)

Staff password for every account below: `bmark-demo-2026`

- `owner@bmark.test` (System Owner — the only account that sees **Settings**)
- `admin@bmark.test` (Admin)
- `social@bmark.test` (Head of Social Media)
- `am@bmark.test` (Account Manager)
- `creator@bmark.test` (Content Creator)

Client portals use the password `client-demo-2026`:

- Dr. Baby: `/c/demo-drbaby-portal-link`
- Altamra: `/c/demo-altamra-portal-link`
- Seven Secrets: `/c/demo-sevensecrets-link`
- Pixi: `/c/demo-pixi-portal-link`

Real clients get a random 22-character link and a generated password. Change the demo passwords before any real use.

## How the brief maps to the build

| Brief requirement | Where it lives |
|---|---|
| Roles enforced in the backend | Every route in `server.js` calls `requireStaff(roles)` or `requireClient`. Workflow rules live in `lib/workflow.js → permissions()` |
| Two sequential internal approvals | `review()`: `pending_hsm → pending_am → pending_client`. Only a Head of Social Media can act at step 1. At step 2, only the client's assigned Account Manager can act (or any Account Manager if none is assigned) |
| Clients see a task only after both approvals | Client queries filter on `published_version IS NOT NULL`, which is set only when the Account Manager approves |
| Latest version only | Each submit freezes an immutable `task_versions` row and stores a snapshot of its type at that moment. The client gets only `published_version`, with internal-only fields removed (`buildView`) |
| Rejections return to the creator, with a required note | Internal reject (feedback required) or client reject (note required) → `changes_requested`. The creator edits and resubmits, and the work goes through both internal approvals again |
| Plan review slide by slide | Portal plan mode: item rail, Previous/Next (← → keys work), approve or reject each item, approve the whole plan (blocked while any item is rejected), "Send feedback" |
| One general comment, separate from decisions | Stored as one comment per client per version. Editing it never changes the task's status |
| Revision inside the plan **or** as a separate task | Resubmit the same plan, or use **Split rejected items → new task**: client-approved items stay approved, and the rejected ones move to a linked revision task |
| Audit trail | `audit_log` records the actor, action, from→to status, feedback, version, item and timestamp for every step |
| Notifications | Submit → Head of Social Media. Head of Social Media approves → Account Manager. Any reject → creator. Published → client plus the team. Client acts → creator, Account Manager and Head of Social Media. These are in-app only for now (see "Next" below) |
| Admin visual builder | **Admin → Task type builder**: name, client label, kind (single or plan), preview layout, show caption/date/platform, and fields (type, order, required, client-visible, client label, dropdown options, a date per file) |
| Preview layouts | Static, carousel, reel/video (with a PDF fallback), stories (each frame with its own date), banner (no caption), dark ad (no dates) — `public/shared.js → renderItem` |
| Drive as the asset source | Paste a Drive **file** link. It is validated, and folder links are refused so internal folders never leak. Clients see Google's view-only `/preview` player, and the page sends no referrer |
| Data isolation | Every portal query is scoped to `client_id = session.client`. Another client's task returns **404**, never 403, and uploaded files are served to a client only if they appear in that client's published version |

## Team accounts & roles

| Role | Can do |
|---|---|
| System Owner | Everything, including **Settings** |
| Admin | Clients, team, task types; no Settings |
| Head of Social Media | First internal review |
| Account Manager | Second internal review for their clients; manage clients |
| Content Creator | Create tasks, write captions, submit / resubmit, assign a designer |
| Graphic Designer | Add or replace **artwork only** on tasks assigned to them while they are being edited; “Artwork ready” notifies the creator. Can't edit captions/dates, submit or review |

`scripts/add_team.js` creates accounts from `data/team.json` (git-ignored, because names and emails don't belong in a public repo). It skips emails that already exist. Each new account gets a temporary password, written only to `data/team-credentials-<time>.csv`, and must set its own password at first sign-in (enforced by the server). Every account change is recorded in the audit log.

## Settings (System Owner only)

The **System Owner** is a separate role with every admin power plus **Admin → Settings**. Admins can't create, edit or demote an owner, and the last active owner can't be removed. Every change is written to the audit log as "Label: old → new".

| Section | What it controls |
|---|---|
| General & branding | Workspace name, client welcome message, support WhatsApp/email (button in the portal), time zone (decides "today"/"overdue"), brand colours (live via `/theme.css`) |
| Approval workflow | Head of Social step on/off, mandatory approval comment, one-click plan approval, client comments, splitting revisions |
| Client portal & security | **Clients need a password** / **Team needs a password** (both **off** by default: the private link alone opens a client's portal, and the team signs in with their email only — turn both on before going online), maintenance mode + message, session length (team/clients), failed logins before lock, lock duration, minimum client password length |
| Files & links | Max upload size, allowed file types, allow non-Drive links |
| Notifications | Each notification event on/off |
| Extra features | At-risk alerts (+ window), client response reminders to the AM (+ hours), caption checker with per-client banned words / max length / brand notes, rejection reason tags (+ tag list) |
| Sessions & backup | Sign out all clients / all team, download a full `.db` backup |
| Audit log | Search/filter every action and setting change, export CSV |
| Rejection insights | Last 90 days of rejections by stage and by reason tag |

Extras that would change the brief's workflow (reason tags, mandatory approval comment) default to **off**, so the system matches the brief until the owner turns them on.

## Answers to the kickoff questions (slide 21)

- **Authentication:** each client link is a random 128-bit token. Passwords are hashed with scrypt. Sessions use HttpOnly SameSite cookies, and only the token's hash is stored. After 5 failed logins per IP and link, login locks for 15 minutes. Resetting a password or replacing a link signs out every existing session. Staff sessions last 12 hours and client sessions last 30 days.
- **Drive preview:** in v1, files are shared as *Anyone with the link → Viewer* and embedded with `drive.google.com/file/d/ID/preview`. With `GOOGLE_API_KEY` set, the server checks each link before it is saved. **Phase 2:** a service account on the central B-Mark Drive streams files through `/api/portal/files`, so clients never touch Drive directly and nothing needs public sharing.
- **Asset types and limits:** uploads accept JPG, PNG, WebP, GIF, MP4, MOV, WebM and PDF, up to 150 MB each. Video seeking works. SVG uploads are refused because SVG files can carry scripts.
- **Notifications:** in-app in v1, for both the team and the client. Email or WhatsApp is the next increment: every event already goes through `notifyUsers` and `notifyClient`, so it means adding a sender at those two points.
- **Hosting and backup:** this is one Node process plus one SQLite file and an `uploads/` folder. Any small VPS or Render/Fly instance with a persistent disk works, behind HTTPS (`SECURE_COOKIES=1`). For backup, run a nightly `sqlite3 portal.db ".backup"` plus a copy of `uploads/` to off-site storage. The audit log doubles as the record of who accessed and changed what.
- **Responsive:** the client review is built for phones first: stacked layout, a sticky decision bar and swipeable slides. The dashboard sidebar collapses into a menu on small screens.

## Structure

```
server.js            HTTP server, router, auth guards, all API routes
lib/db.js            SQLite schema (node:sqlite) + helpers
lib/security.js      scrypt passwords, sessions, cookies, login throttling
lib/workflow.js      status machine, validation, audit, notifications, client view model
lib/assets.js        Drive link parsing/validation, upload types
seed.js              demo users, clients, task types and tasks in every status
public/app.*         internal dashboard (vanilla JS, no build)
public/portal.*      client portal
public/shared.*      design tokens, preview renderer, modal/toast helpers
tests/acceptance.js  the brief's "definition of done" as an executable test
```

## Deliberately out of scope (per slide 19)

ClickUp integration, client editing of files or content, and multi-client analytics.

**Next:** email notifications, proxying Drive files through a service account, and backups to cloud storage.
