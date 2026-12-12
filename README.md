# QR print shop

A customer scans a shop's QR code, uploads files, pays by the shop's own QR, at the counter or at pickup, and the job prints automatically on the shop PC. The spec is [plan.md](plan.md); choices it leaves open are in [DECISIONS.md](DECISIONS.md).

## Layout

```text
apps/api          NestJS REST API, customer SSE, dashboard Socket.IO, QR poster
apps/worker       pg-boss jobs: file checks, page count, thumbnails, HEIC to JPG; order expiry; nightly file cleanup
apps/web          Next.js: customer app at /s/[slug], shop dashboard at /dashboard, /privacy, /terms
packages/shared   Enums, zod schemas, prices, page ranges, order states, printer routing, open hours, error-report scrubbing
packages/db       Prisma schema and client, R2 storage, queue names, order repricing, expiry and cleanup
agent/            .NET 8 Windows print agent (not started: built after everything else)
infra/            Dockerfiles, docker-compose.yml (local), docker-compose.prod.yml + Caddyfile, backup/
scripts/          API, agent, push, maintenance and Brave tests; fake-agent.mjs; dev-up.sh / dev-down.sh / dev-clean.mjs
```

## Setup

Day-to-day commands are in [DEV.md](DEV.md); production setup, shop onboarding and backups are in [DEPLOY.md](DEPLOY.md).

Needs Node 22, Docker, a Neon database and a Cloudflare R2 bucket.

1. `cp .env.example .env` and fill it in (Neon pooled and direct URLs, R2 keys, `JWT_SECRET`).
2. In the Cloudflare dashboard, set the bucket's rules once (see "R2 bucket settings" below).
3. Start everything:

   ```bash
   docker compose -f infra/docker-compose.yml up -d --build
   ```

   This applies migrations, seeds one shop with price rules and a payment QR, and starts the API on http://localhost:4000, the worker, and the web app on http://localhost:3000.

Without Docker:

```bash
npm install
npm run build
set -a; . ./.env; set +a
npm run db:migrate && npm run db:seed
npm run dev:api      # terminal 1
npm run dev:worker   # terminal 2
npm run dev:web      # terminal 3 (reads apps/web/.env.local)
```

Or run the production builds in the background with `scripts/dev-up.sh` (logs in `/tmp/qrp`) and stop them with `scripts/dev-down.sh`.

`apps/web/.env.local`:

```bash
NEXT_PUBLIC_API_URL=http://localhost:4000
NEXT_PUBLIC_DEV_TOOLS=true   # shows "Simulate print" on the dashboard until the agent exists
```

- Customer app: http://localhost:3000/s/sharma-photocopy
- Shop dashboard: http://localhost:3000/dashboard, phone `9800000000`, password `print1234`

## R2 bucket settings

Set these in the Cloudflare dashboard under R2 → bucket → Settings. The app's API token can only read and write objects, not bucket settings.

**CORS policy** (phones upload straight to R2 with signed PUT URLs):

```json
[
  {
    "AllowedOrigins": ["http://localhost:3000"],
    "AllowedMethods": ["PUT", "GET"],
    "AllowedHeaders": ["content-type"],
    "MaxAgeSeconds": 3600
  }
]
```

Add the production web origin (`https://<DOMAIN>`) when it exists. **Without this rule, uploads from the browser fail**: R2 answers the browser's preflight with 403 and the upload screen shows "The upload stopped". Server-side uploads (the scripts) are not affected.

**Object lifecycle rule:** prefix `orders/`, delete objects 1 day after upload. This is the 24-hour backstop; files are also deleted after printing, and by the worker's nightly cleanup. Do not apply it to the whole bucket: `shops/` holds the shops' payment QR images.

**Backup bucket** (production): create a separate bucket, e.g. `qr-print-shop-backups`, with a lifecycle rule deleting objects after 15 days (the backup job keeps 14 and deletes older ones itself; the rule is a backstop). See [DEPLOY.md](DEPLOY.md).

## Tests

```bash
npm test
```

- `packages/shared`: price calculation, page ranges, order state transitions, pickup codes, agent online check, SumatraPDF print settings, printer roles and routing, open hours, error-report scrubbing
- `apps/worker`: file signature detection, PDF page counting, encrypted and damaged PDFs, thumbnails

With the stack running (API with `ENABLE_DEV_ROUTES=true`):

```bash
node scripts/flow.mjs                       # API: QR (incl. a rejected claim), pay at pickup, counter, poster
node scripts/e2e-browser.mjs                # Brave: the whole customer + dashboard flow, screenshots in /tmp/qrp/shots
HEADED=1 node scripts/e2e-browser.mjs       # same, in visible windows, slowed down so you can watch
node scripts/e2e-browser.mjs --api-upload   # same, but files go to R2 from Node (before the bucket CORS rule is set)
node --env-file=.env scripts/agent-flow.mjs # print agent, with fake agents: pairing, push, R2 deletion, jams, reprints, offline catch-up,
                                            #   two PCs with several printers (routing, roles, Reprint on…, a PC crashing), removal
node scripts/e2e-dashboard-pc.mjs           # Brave: Add PC, a jam, Reprint, Refund and close, Reprint on…, printer roles, Remove
node scripts/e2e-settings.mjs               # Brave: shop details, open hours, prices, payment QR upload, pay-at-pickup limit, reports + CSV
node --env-file=.env scripts/maintenance-flow.mjs  # draft and claim expiry, nightly cleanup (clock moved ahead), orphans in R2
node scripts/push-flow.mjs                  # web push: a local push service decrypts the "ready" alert (setup in the script header)
node --env-file=.env scripts/admin-flow.mjs # API: sign-up, approval, logins, forced password change, suspend kicks sessions, audit log
node --env-file=.env scripts/e2e-admin.mjs  # Brave: sign-up → admin approves → staff login → suspend signs the owner out; every admin page
node scripts/dev-clean.mjs                  # tidy the demo shop afterwards: removes PCs, closes leftover orders
```

`agent-flow.mjs` and `e2e-dashboard-pc.mjs` both pair PCs, which is limited to 5 a minute per IP: leave a minute between runs. Sign-ups are limited to 3 per 10 minutes per IP; start the API with `LIMIT_SIGNUPS_PER_IP=50` to run `admin-flow.mjs` and `e2e-admin.mjs` repeatedly.

The browser test uses `/usr/bin/brave-browser`; set `BROWSER_PATH` for another Chromium.

## Sprint 1 demo

With the stack running:

```bash
node scripts/smoke.mjs
```

The script:

1. Logs in as the shop owner.
2. Opens the shop page with its price list.
3. Creates an order and gets a pickup code.
4. Uploads a 3-page PDF, a photo and a fake "PDF" straight to R2 through signed URLs.
5. Waits for the worker. The PDF has 3 pages and the photo 1, both with thumbnails. The fake is rejected by its file signature with a plain message. The total is raised to the Rs 10 minimum.
6. Changes options (pages 1-2, 2 copies, colour) and shows the new total.
7. Tries a page range past the end of the file and gets a clear error.

Expected tail of the output:

```text
5. Processed by the worker
     notes.pdf: processed, 3 pages, Rs 6, thumbnail ready
     photo.jpg: processed, 1 pages, Rs 2, thumbnail ready
     fake.pdf: rejected, - pages, Rs 0 (This file type is not supported yet. Upload a PDF, JPG, PNG or iPhone photo.)
   Total Rs 10 (raised to the shop minimum if below it)
6. PDF pages 1-2 x2 in colour + photo in colour: total Rs 50
7. Bad page range is refused: This file has 3 pages; "2-9" goes past the end.
```

## Sprint 2 demo

With the stack running, open two windows: the dashboard on a PC-sized window and the shop page on a phone (or a 360 px window).

1. Dashboard: log in. The header shows **Live**.
2. Phone: http://localhost:3000/s/sharma-photocopy → **Upload files**, pick a PDF and a photo. Each row shows upload progress, then "Counting pages", then its options. Change copies, colour, sides and pages; the total in the bottom bar updates live.
3. **Continue to payment** → **Pay by QR**: the shop's QR, the exact amount and the pickup code to write in the remarks. Tap **I've paid**. The pickup slip slides up, with a yellow band: "The shop is checking your payment".
4. Dashboard: a chime, and "K7-42 says Rs 62 paid by QR" in **Check payment**. Tap **Amount not received** and the phone shows the message; tap **I've paid** again, then **Confirm payment**.
5. The phone shows "In the queue, number 1". On the dashboard, **Simulate print** (dev only): Printing, then the slip turns magenta, "Ready at the counter". Tap **Done**.
6. Try **Pay when you collect** (orders up to Rs 100): it goes straight to Printing, then sits in **To collect** with a running total until **Mark paid** or **Write off**.
7. Dashboard → **QR poster** downloads the A4 counter poster.

`node scripts/e2e-browser.mjs` runs steps 1–5 by itself.

## Sprint 3 demo (server side, with the fake agent)

The Windows agent comes next; `scripts/fake-agent.mjs` speaks the same protocol so everything up to "the printer got the job" can be tried now.

1. Dashboard → the header chip **Add PC** → a 6-digit code, valid 10 minutes.
2. Terminal: `node scripts/fake-agent.mjs pair 123456`, then `node scripts/fake-agent.mjs run` (add `--fail` to jam the first job, `--print-ms 5000` to slow it down). The dialog says "Counter PC (fake agent) is paired." and lists its printers; the chip turns to **PC online**.
3. Phone: place an order and pay (or choose pay at pickup). Nothing goes to the PC until the shop confirms the payment. Then the job is pushed live, the card shows each file as Sent to PC → Printing → Printed, and the order moves to Ready (or To collect).
4. The file and its thumbnail are deleted from R2 as soon as the PC reports it printed.
5. With `--fail`: the card shows "Failed: Paper jam in tray 1" with **Reprint** and **Refund and close**. Reprint sends it again; after the server copy is gone the PC prints from its own copy (same day only).
6. Stop the fake agent: after 90 s the chip turns magenta, "PC offline", and the customer's shop page warns that printing may be delayed. Orders released meanwhile are picked up when it reconnects.
7. Dashboard → **PC online** → **Remove**: the PC's token stops working at once.

`node --env-file=.env scripts/agent-flow.mjs` and `node scripts/e2e-dashboard-pc.mjs` run all of this by themselves.

## Printers: several PCs and printers per shop

Each paired PC reports its printers. On the dashboard (chip **PC online** → the PC), each printer gets a role: **B/W only**, **Colour only**, **B/W and colour** or **Not used**. The server routes each file to one PC and printer:

- B/W files go to "B/W only" or "B/W and colour" printers; colour files to "Colour only" or "B/W and colour". So a colour printer set to "Colour only" never uses its ink on B/W pages. With no printer online that can take a file, it waits.
- Among the printers that can take a file, the one with the fewest files waiting gets it.
- A PC claims a file online (`sent`) just before printing; a report from any other PC gets 409, so two PCs never print the same file. A PC that disconnects gets no new files at once, and its unclaimed files move to another PC.
- The card shows where each file went ("Printing on HP LaserJet"). **Reprint on…** picks another printer, on the same PC once the server copy is deleted.
- With no roles set, the PC's own settings decide (its chosen B/W and colour printers); with none of those either, the Windows default printer takes every job. When no online printer takes B/W (or colour) jobs, the chip shows **Check printers** and the PC panel says those orders will wait.

## Sprint 4 demo (payments, settings, reports, alerts)

1. Dashboard → **Settings**:
   - **Shop**: name, address, phone. Owner only, like the rest of Settings except the open/closed switch.
   - **Opening hours**: per day, or "no schedule". Outside the hours the shop page says "Opens tomorrow at 10:00" and new orders are refused.
   - **Prices**: the four B/W and colour, one-side and both-sides rates, and the minimum order.
   - **Payment**: upload the shop's eSewa, Khalti or bank QR images (PNG or JPEG, up to 2 MB, at most 6), hide or remove them; turn pay at pickup on or off and set its limit.
2. Dashboard → **Reports**: today, this week, this month or a custom range, by day or month: orders, pages, paid, written off, still due, refunded. **Download CSV**.
3. Phone: on the status page, **Tell me when it's ready** asks for notification permission. When the order turns Ready the phone gets "K7-42 is ready", even with the page closed.
4. Unfinished orders expire after 24 hours, unconfirmed "I've paid" claims after 30 minutes (the worker checks every minute). Every night at 02:00 Kathmandu time the worker deletes any file older than 24 hours from R2, whatever its order's state.
5. The shop page and upload screen link to **Privacy** and **Terms and refunds**.

`node scripts/e2e-settings.mjs`, `node --env-file=.env scripts/maintenance-flow.mjs` and `node scripts/push-flow.mjs` run these by themselves.

## Sign-up, accounts and the admin

1. **/signup**: a shop owner enters the shop name, web address (checked live), address, their name, mobile number and password. The shop is created **waiting for approval**; logging in says so.
2. **/admin** (local login `admin@example.com` / `admin-print-1234` from the seed):
   - **Overview**: sign-ups waiting, orders today / 7 / 30 days, money paid through shops, active shops, PCs online, failed prints, orders and paid amounts per day, busiest shops, things that need attention.
   - **Shops**: filter by status, search by name, address or phone. A shop's page has **Approve / Reject / Suspend / Reactivate** (reject and suspend need a reason the owner sees), details and web address, plan and end date, admin notes, logins (add, reset password, sign out, owner/staff, turn off, remove), PCs, prices, recent orders and its activity.
   - **Activity**: every admin, owner and CLI action. **System health**: database, worker, job queues, live connections, stored files. **Admins**: add, reset, turn off. **Your account**: change password.
3. Approving starts the 30-day trial. Suspending signs everyone out at once (open dashboards included) with the reason.
4. Shop owners manage their own logins under **Dashboard → Account**; everyone can change their own password there. A new or reset login gets a temporary password, shown once, and must choose its own at the first login.
5. Plans are not enforced yet: an expired plan shows a reminder on the owner's board and on the admin pages.

## API so far

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/health | Liveness |
| POST | /api/auth/login | Phone + password, returns a JWT and `mustChangePassword`; 403 with the reason for a pending, rejected or suspended shop or a turned-off login |
| POST | /api/auth/signup | New shop, waiting for approval (3 per 10 min per IP, `LIMIT_SIGNUPS_PER_IP`) |
| GET | /api/auth/slug-available | `?slug=` → `{ available, message? }` for the sign-up form |
| POST | /api/auth/password | Change your own password; returns a new token, signs out other devices |
| GET | /api/shop/me | Logged-in user and shop, plan and its end date |
| GET/POST | /api/shop/users | Shop logins; adding one (owner) returns a temporary password once |
| PATCH/DELETE | /api/shop/users/:id | Owner: name, role, turn off/on; remove (keeps at least one owner, not yourself) |
| POST | /api/shop/users/:id/reset-password | Owner: new temporary password, signs that login out |
| POST | /api/admin/auth/login | Admin email + password (separate token, 8 hours) |
| GET | /api/admin/me, /overview, /health | Admin: who am I; dashboard numbers and per-day series; database, worker, queues, connections, storage |
| POST | /api/admin/password | Admin: change own password |
| GET | /api/admin/shops | `?status=&q=&page=` with counts per status, orders in 30 days, PCs online, plan state |
| GET/PATCH | /api/admin/shops/:id | Everything about one shop; change details, web address, plan, end date, notes |
| POST | /api/admin/shops/:id/status | `{ action: approve \| reject \| suspend \| reactivate, reason? }` |
| POST | /api/admin/shops/:id/users | Add a login to a shop |
| PATCH/DELETE | /api/admin/shop-users/:id | Role, turn off/on; remove |
| POST | /api/admin/shop-users/:id/reset-password, /sign-out | Temporary password; end every session |
| DELETE | /api/admin/agents/:id | Remove a shop's PC |
| GET | /api/admin/audit | `?shopId=&page=` activity log |
| GET/POST | /api/admin/admins | List admins; add one (temporary password) |
| PATCH | /api/admin/admins/:id | `{ disabled }` |
| POST | /api/admin/admins/:id/reset-password | New temporary password |
| GET | /api/shops/:slug | Shop name, open status, prices, payment options |
| POST | /api/orders | Create a draft order |
| GET | /api/orders/:id | Order with files, page counts, prices, total |
| POST | /api/orders/:id/files/upload-url | Signed R2 PUT URL (25 MB, 10 files) |
| POST | /api/orders/:id/files | Register an uploaded file, start processing |
| PATCH | /api/orders/:id/files/:fileId | Copies, colour, sides, page range |
| DELETE | /api/orders/:id/files/:fileId | Remove a file before checkout |
| POST | /api/orders/:id/checkout | `{ choice: qr \| counter \| pickup }`; returns the shop's QR images for `qr` |
| POST | /api/orders/:id/claim-paid | "I've paid" |
| GET | /api/orders/:id/events | SSE: `order` (full view) on connect and on each change, `ping` every 25 s |
| GET | /api/shop/queue | Board cards (metadata only) with their column |
| GET | /api/shop/to-collect | Printed, unpaid pay-at-pickup orders with running total |
| POST | /api/shop/orders/:id/confirm-payment | Releases the job to the printer |
| POST | /api/shop/orders/:id/reject-payment | "Amount not received" (optional `message`) |
| POST | /api/shop/orders/:id/mark-paid | Pay at pickup: paid (completes a Ready order) |
| POST | /api/shop/orders/:id/write-off | Pay at pickup: never paid (completes a Ready order) |
| POST | /api/shop/orders/:id/hand-over | "Done" |
| GET/PATCH | /api/shop/settings | Open switch (any staff); name, address, phone, open hours, pay at pickup and its limit (owner) |
| PUT | /api/shop/prices | Owner: the four price rules and the minimum order |
| POST | /api/shop/qr-codes | Owner: upload a payment QR image (`multipart`, field `image`, `label`) |
| PATCH/DELETE | /api/shop/qr-codes/:id | Owner: rename, show or hide; remove |
| GET | /api/shop/reports | `?from=&to=&group=day\|month` (Kathmandu dates, up to 400 days) |
| GET | /api/shop/reports.csv | Same, as CSV |
| PATCH | /api/shop/agents/:id/printers | Printer roles: `{ roles: { "<printer>": "bw" \| "color" \| "both" \| "off" } }` |
| GET | /api/push/key | VAPID public key for web push (`null` when push is off) |
| POST | /api/orders/:id/push | Subscribe this browser to the order's "ready" alert (at most 3 per order) |
| GET | /api/shop/poster.pdf | A4 QR poster |
| WS | /dashboard (Socket.IO) | `order` and `agents` events for the shop's room; `auth: { token }` |
| POST | /api/shop/agents/pair | New 6-digit pairing code (10 min); replaces any unused one |
| GET | /api/shop/agents | Paired PCs with printers, settings, last seen |
| DELETE | /api/shop/agents/:id | Remove a PC (its token stops working) |
| POST | /api/shop/files/:id/reprint | Send a failed or printed file again (same Kathmandu day); optional `{ agentId, printer }` |
| POST | /api/shop/files/:id/fail | Mark a file failed (printer trouble the PC didn't report) |
| POST | /api/shop/orders/:id/close | Refund and close a failed order |
| POST | /api/agent/pair | Agent: code + device name → device token (5 a minute per IP) |
| GET | /api/agent/me | Agent: its shop and settings (`Authorization: Bearer <device token>`) |
| POST | /api/agent/heartbeat | Agent: version, printers, settings (also over the socket) |
| GET | /api/agent/jobs/pending | Agent: files assigned to this PC and not yet printed (catch-up after reconnect) |
| GET | /api/agent/jobs/:id/file | Agent: signed R2 URL; 409 if not released, 410 once deleted |
| POST | /api/agent/jobs/:id/status | Agent: `sent` (the claim, before printing), `printing`, `done`, `failed`; repeats are ignored, other PCs' files get 409 |
| WS | /agent (Socket.IO) | Agent link: `hello`, `job` (with its printer) pushed to the assigned PC; `heartbeat` from the agent |
| POST | /api/dev/orders/:id/simulate-print | Dev only: stands in for the print agent (button hidden while a PC is online) |
| POST | /api/dev/crash | Dev only: throws, to check error reporting |

## Status

- [x] Sprint 1, foundation: repo, Docker Compose, CI, database schema, shop login, R2 uploads, PDF page counting, photo handling, price calculation
- [x] Sprint 2, customer flow: five customer screens, SSE status, dashboard live queue, QR poster (plus the payment endpoints the screens need)
- [ ] Sprint 3, print agent: server side, dashboard, printer routing and fake agent done; the .NET 8 Windows agent is not started
- [x] Sprint 4, payments and hardening: settings (shop, hours, prices, payment QR, pay at pickup), reports with CSV, claim and draft expiry, nightly file cleanup, web push, policy pages, per-shop rate limits, Sentry, production compose with HTTPS and nightly backups
- [x] Accounts and admin: shop sign-up with admin approval, admin dashboard (stats, shops, plans, logins, activity, system health, admins), shop logins managed by owners, temporary passwords with forced change, instant sign-out on suspend or reset

Before the pilot: build and test the Windows agent; set the R2 lifecycle rule and backup bucket; move Neon to Singapore (or Postgres onto the server); publish the policy pages in Nepali; deploy with [DEPLOY.md](DEPLOY.md).
