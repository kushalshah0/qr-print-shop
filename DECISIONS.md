# Decisions

Where `plan.md` is silent or had to change, the choice made and why. Newest at the bottom of each section.

## Tooling

- **npm workspaces, not pnpm.** Owner's preference. Dependency install scripts are allow-listed in the root `package.json` (`allowScripts`, npm 12): Prisma, esbuild, SWC.
- **Pinned to the previous stable majors:** TypeScript 5.9, NestJS 11, Prisma 6, pg-boss 10, zod 3, vitest 3. In Dec 2026 the latest are TS 7 (Go port), Nest 12, Prisma 7/8 and pg-boss 12, each with breaking changes. Upgrade deliberately after the pilot.
- **Extra package `packages/db`** (not in the plan's layout): Prisma schema and client, the R2 storage wrapper, queue names and `recalculateOrder`. The API and worker both need them, and `packages/shared` stays free of server-only code so the web app can import it.
- **No ESLint yet.** CI runs `npm run build` (strict TypeScript across all workspaces) and the tests. Add ESLint with the web app in Sprint 2.

## Hosting and services

- **Database: Neon PostgreSQL**, not PostgreSQL on the VM. Owner's choice; the plan lists Neon as the alternative. Prisma queries use the pooled URL (`DATABASE_URL`). Migrations (`directUrl`) and pg-boss use the direct URL (`DIRECT_DATABASE_URL`), because Neon's pooler runs PgBouncer in transaction mode. URLs carry `connect_timeout=15` to ride out Neon cold starts; the first container start failed without it.
- **Neon region is US East (Ohio).** For customers in Nepal, Singapore (`ap-southeast-1`) is much closer. Move the project before the pilot.
- **Storage: Cloudflare R2 in every environment, including local.** No local S3 emulator. MinIO stopped publishing images, and the owner preferred real R2 over an alternative emulator. As a result, `docker compose up` needs R2 credentials and internet. Local dev uses the `qr-print-shop` bucket; use a separate bucket for production.
- **`docker compose up` runs migrate + seed, API and worker.** There is no Postgres container since the database is Neon. The web app joins in Sprint 2.

## Data model

- **Order states (the plan's diagram was not in the text):** `draft → awaiting_payment → payment_claimed → queued → printing → ready → completed`, plus `failed` and `expired`. Pay at pickup goes `draft → queued` directly. A rejected claim goes back to `awaiting_payment`. Cash at the counter is confirmed straight from `awaiting_payment`. A pay-at-pickup order can't be handed over (`ready → completed`) until it is paid or written off. Defined once in `packages/shared/src/order-state.ts`.
- **Payment status is kept apart from order status** (`unpaid, claimed, paid, written_off`), as the plan's `orders` columns imply.
- **Added `order_events` table** for order state moves. The plan says every move goes to `print_events`, but that table is keyed by `order_file_id` with print-only events. `print_events` stays as specified.
- **Added columns the plan implies:** `shops.is_open` (a manual open/closed switch; open hours come later), `orders.payment_method`, `orders.customer_message` (e.g. after "Amount not received"), and on `order_files`: `thumbnail_key`, `declared_type`, `size_bytes`, `paper_size`, `error_message`, `files_deleted_at`. On `agents`: `pairing_code_hash`, `pairing_expires_at` and `revoked_at` for "Add PC" pairing.
- **Ids are UUID v7** (Prisma `uuid(7)`), which the plan allows. File ids are UUID v4, because the id is needed for the storage key before the row exists.
- **Pickup codes** look like `K7-42`: one letter without I, O, Q or S, one digit, and two digits. That gives 22,000 codes, unique among a shop's active orders.
- **Minimum order** is stored on every price rule (as in the plan). The shop minimum is the highest of them.

## Files

- **Type is decided by the file's first bytes.** The declared type only selects the signed URL's Content-Type.
- **Size is checked twice:** declared at upload-URL time, and the real size in the worker, because a signed PUT URL cannot cap size. Oversized or rejected uploads are deleted right away.
- **HEIC is converted with `heic-convert`** (pure JS), because sharp's prebuilt libvips cannot decode HEVC. The JPEG becomes `print_key`; PDFs, JPGs and PNGs print from the original.
- **PDF thumbnails use poppler's `pdftoppm`** (installed in the Docker image). If it is missing or fails, the file is still accepted without a thumbnail.
- **Any encrypted PDF is rejected**, as the plan says. Risk to watch in the pilot: many bank statements carry an owner password only (they open without a password) and would be rejected too. If that comes up, accept PDFs that pdf-lib can open with an empty user password.
- **Photos are not auto-rotated.** "Nothing is redrawn." Check in Sprint 3 that SumatraPDF honours EXIF orientation; if it doesn't, rotate in the worker.
- **Prices are frozen at checkout.** `recalculateOrder` only changes draft orders.

## API

- **Errors from the shared package** (`PricingError`, `PageRangeError`, `OrderTransitionError`) map to 400/409 with their plain-language message.
- **Malformed ids return 404**, not 400.
- **Rate limits:** 120 requests a minute per IP by default; order creation 10, upload URLs 30, login 5.
- **Added `DELETE /api/orders/:id/files/:fileId`** (remove a file before checkout) and `GET /api/shop/me` (the dashboard's session check).

## Sprint 2

- **Payment endpoints moved up from Sprint 4.** Checkout, "I've paid", confirm and reject, mark paid, write off and Done are built now, because the five customer screens and the dashboard queue do nothing without them. Sprint 4 keeps the shop's QR upload screen, claim and draft expiry, file cleanup and hardening.
- **Checkout choices are `qr`, `counter` and `pickup`.** They map to `pay_first` + `static_qr`, `pay_first` + `counter`, and `pay_at_pickup` + `pickup`. While still unpaid, choosing again switches the method (the order goes back to draft and through checkout again).
- **Cash at the counter has no "I've paid" step.** The shop confirms from Check payment. QR claims and the expiry clock reset to 30 minutes at checkout and at each claim; the expiry job itself is Sprint 4.
- **Mark paid / Write off on a Ready order also completes it.** "Each needs Mark paid or Write off before it can be archived", so one tap does both. On an order still printing, it only records the payment.
- **One place changes order state:** `OrderTransitionsService`. It updates with an optimistic check (the row must still have the status and payment status that were read), so double taps and two staff on one order get a clear "This order just changed" instead of a double transition. Every move writes `order_events` and sends a notification.
- **Live updates through Postgres NOTIFY/LISTEN.** The worker and API publish `order_updates` with the order id (NOTIFY works through Neon's pooler). The API holds one LISTEN connection on the direct URL and fans out to customer SSE (`GET /api/orders/:id/events`, the full order view on connect and on each change, a ping every 25 s) and dashboard Socket.IO (`/dashboard` namespace, JWT in `auth.token`, one room per shop). No Redis needed.
- **Cost risk: Neon compute never sleeps now.** The LISTEN connection and pg-boss polling keep it awake around the clock, which can exceed Neon's free compute hours. Before launch, either move Postgres onto the VM as the plan first suggested, or accept a paid Neon plan.
- **Latency:** each query from a laptop in Nepal to Neon US East takes about 275 ms. Transactions now allow 10 s to get a connection and 20 s to finish (Prisma's defaults are 2 s and 5 s; they failed under quick taps). In production the server and database must share a region.
- **Option changes write only the fields sent.** Before this fix, concurrent taps (copies, then colour, then pages) overwrote each other with stale values; the browser test caught it. The client also ignores out-of-order responses, and the server notifies after each change so the live view settles on the final state.
- **Dev-only `POST /api/dev/orders/:id/simulate-print`** (needs `ENABLE_DEV_ROUTES=true` and a non-production `NODE_ENV`) stands in for the Windows agent until Sprint 3: queued → printing → ready after about 4 s. The dashboard shows a dashed "Simulate print" button when `NEXT_PUBLIC_DEV_TOOLS=true`. The local Compose stack runs the API in development mode for this reason.
- **The QR poster** is generated by the API with pdf-lib and Helvetica: shop name, a 9 cm QR code linking to `WEB_URL/s/<slug>`, four steps, and the deletion rule. Settings also has an open/closed switch ("Taking orders"); open hours come later.
- **Web push "ready" alerts are deferred to Sprint 4.** They need VAPID keys, a service worker and a subscriptions table. The status page already updates live while it is open.

### Web app

- **Next.js 15 (App Router) + Tailwind 4,** pinned to known-stable majors like the backend. Customer pages are server-rendered shells with small client components; `@qrprint/shared` has subpath exports (`/price`, `/order-state`, `/enums`) so browser bundles don't pull in zod.
- **Fonts:** Anek Latin is cut from the variable font with fonttools into a normal-width text face (weights 500–800, Latin, ~20 KB) and a wide heavy face holding only `A–Z 0–9 -` for the pickup code (~4 KB). As a full variable font it was 101 KB and pushed the shop page to 250 KB. Mukta 400/600 Latin comes from `next/font/google`. Shop page: **166 KB transferred** (budget 200 KB). The OFL licence sits beside the font files.
- **Yellow ink never carries text.** On white it is about 2:1 contrast, so it marks waiting states as bands and count badges (with Toner text on yellow). Text uses Toner, Graphite, Cyan (4.9:1) and Magenta (5.3:1).
- **Order pages:** one route `/s/[slug]/o/[orderId]` renders the right screen from the order's live status, so reopening the link always lands in the right place. `?step=pay` is the "How do you want to pay?" screen while still a draft. The shop page remembers the last order in localStorage ("Continue order K7-42").
- **Files picked on the shop page** are held in a module-level map during client navigation and uploaded by the order page with XHR (for a real progress bar), straight to R2.
- **The slip animation** plays once per order (a localStorage flag), not on every visit; it is skipped under reduced motion.
- **The dashboard session** (JWT, 12 h) is kept in localStorage so the counter PC stays logged in. Revisit with an httpOnly cookie if the dashboard ever renders customer-supplied HTML.
- **Sound:** a two-note Web Audio chime (no audio file) on each new order and each payment claim. Browsers play it only after the page has been clicked once.
- **Long-lived Postgres connections are hardened** (`RESILIENT_PG_OPTIONS` in `packages/db`: TCP keepalive, 15 s connect timeout, 30 s query timeout, 30 s idle timeout). After about an hour idle, the worker's pg-boss pool held a connection to Neon that had died without an error. Its next poll waited forever, so jobs sat in `created` with nothing logged. The API's LISTEN connection also pings every 30 s and reconnects if the ping fails.

## Sprint 3 (server side of the print agent)

- **Built against a fake agent first.** `scripts/fake-agent.mjs` speaks the real protocol (pairing, socket, pending catch-up, signed download, status reports, local copies for reprints, jams on request, going offline). Everything up to "the printer got the job" is proven by `agent-flow.mjs` before the .NET app exists.
- **Pairing:** the dashboard makes a 6-digit code (10 minutes, stored as a SHA-256 hash; a new code replaces the shop's unused one). The agent swaps it once for a random 32-byte device token, also stored hashed. The swap is a conditional update, so a code used twice at once, or replaced meanwhile, pairs at most one PC. Removing a PC revokes the token immediately.
- **The agent connects outward** (Socket.IO `/agent`, token in `auth`), so the shop needs no port forwarding. Jobs are pushed on release; `GET /api/agent/jobs/pending` covers anything missed while offline. Messages that arrive before the token lookup finishes wait for it (an agent may heartbeat right on connect).
- **Only processed files are pushed,** and only once the order is released (paid, pay at pickup, or a reprint). Downloading a file of an unreleased order returns 409.
- **Status reports are idempotent.** Each one writes a `print_events` row; repeats of `done` are ignored. When every file is done the order goes to Ready (or To collect for pay at pickup).
- **Files are deleted from R2 when printed,** with their thumbnails; the page count stays for the record. A later download returns 410.
- **Reprints are same-day (Kathmandu time)** and use the PC's own copy when the server's is gone (`fileAvailable: false` in the job). Next-day reprints need the customer to upload again.
- **`print_failed` is allowed from Queued, Printing and Ready,** so the shop can mark a bad print as failed even after the PC reported success. A failed order offers Reprint or Refund and close; the refund itself happens at the counter and is only recorded.
- **Online = a heartbeat in the last 90 s** (the agent sends one every 30 s). Every heartbeat is pushed to the dashboard so the chip stays honest. The customer's shop page warns when no PC of the shop is online.
- **Printer choice and SumatraPDF settings live in `packages/shared/agent.ts`** (B/W vs colour printer from the PC's settings, then e.g. `2x,1-3,5,duplexlong,monochrome`), so the .NET agent only has to pass the string to SumatraPDF and both sides are tested in one place.
- **The dev "Simulate print" button hides while a PC is online,** so it can't race a real agent.
- **API shutdown drops open connections.** Customer SSE streams and sockets never end by themselves, so Nest's close waited forever and SIGTERM left the process running (found when a restarted API left an orphan holding Neon connections). On SIGTERM/SIGINT the API now closes all HTTP connections (clients reconnect) and force-exits after 8 s as a backstop.

### Several PCs and printers per shop

- **The server routes every file to one PC and one printer** (`order_files.agent_id`, `printer_name`). The plan assumed one PC with a B/W and a colour printer; real shops have two counters, or a B/W laser plus a colour inkjet on different PCs. Letting each PC pick from a shared queue printed the same file twice when two PCs were online.
- **Printer roles are set on the dashboard** (B/W only, Colour only, B/W and colour, Not used) and stored per PC (`agents.printer_roles`). With none set, the agent's own B/W and colour choice applies; with none of those, the Windows default printer takes everything. Shared logic: `printerRoles`, `roleTakes`, `pickPrinter` in `packages/shared/agent.ts`.
- **B/W never goes to a "Colour only" printer,** even when the B/W printer is offline: the job waits and the chip says **Check printers**. Colour ink costs several times more; the shop can set the colour printer to "B/W and colour" if it wants it used.
- **Least-loaded printer wins** (fewest assigned, unprinted files); ties keep PC order. Assignment runs per shop, one run at a time with at most one follow-up queued, on every release, heartbeat, pairing, removal and role change. Dispatching every event separately built a 30-second backlog on Neon.
- **`sent` is an online claim.** The agent must report `sent` and get 200 before printing; any report on a file assigned to another PC gets 409, and the agent skips it. A PC whose socket drops gets no new files at once (no 90 s wait), and its unclaimed files go to another PC. Claimed files stay with their PC: it may be printing them.
- **Reprint on…** lets the shop choose any online printer that takes the file's colour mode. Once the server copy is deleted, only the PC that printed it has a copy, so the choice is limited to that PC's printers.

### Rules for the Windows agent (learned from the fake one)

- Report `sent` online before printing; on 409 skip the file; on a network error stop and retry later (never print unclaimed).
- Keep one outbox flush running at a time (single flight): two flushes raced and dropped a `done`.
- Time out every API call (15 s) and the file download (60 s). R2 occasionally hung a request forever.
- Print on the printer named in the claim response (`printer`), falling back to the job's.

## Sprint 4 (payments, settings, hardening)

- **Settings are owner-only except the open switch,** which any staff member can flip at the counter. The plan's roles are owner and staff with no detail; prices, payment QR codes and hours are the owner's business.
- **Open hours:** per weekday in Kathmandu time, or no schedule (null). The shop takes orders only when the switch is on and it is within hours; the shop page says when it opens next ("Opens tomorrow at 10:00"). A schedule closed every day is refused. Closing time past midnight isn't supported.
- **Price changes apply to new orders only.** Prices freeze at checkout; drafts reprice on their next change. The minimum is stored on each of the four rules, as before.
- **Payment QR images:** PNG or JPEG checked by their first bytes, 2 MB, up to 6 per shop, stored under `shops/<id>/qr/` in R2 (outside the `orders/` lifecycle rule). Hidden ones stay for later; the customer sees only the enabled ones.
- **Expiry:** drafts after 24 hours (`DRAFT_TTL_MS`), unconfirmed "I've paid" claims after 30 minutes (from the plan). A pg-boss schedule runs every minute; each order expires with a conditional update, so a shop confirming at the same moment wins or gets "This order just changed". Files are deleted with the order. **Risk:** a customer who really paid but whose claim expired shows their payment at the counter; the dashboard can't revive an expired order yet. Watch for this in the pilot.
- **Nightly cleanup at 02:00 Kathmandu time** deletes every stored file older than 24 hours whatever its order's state, objects under `orders/` with no database row (abandoned uploads), and push subscriptions older than 48 hours. The R2 lifecycle rule is the second backstop.
- **Reports** count orders by the day they were sent to the queue (`released_at`, Kathmandu time), so drafts and orders that never got paid or released are left out. Money is split into paid, written off, still due (pay at pickup not yet collected) and refunded (orders closed after a failed print, counted apart and not in the other figures). Pages = billable pages × copies. Up to 400 days per report; the CSV has the same rows plus a total.
- **Web push:** VAPID keys from the environment (push is off without them). A customer opts in on the status page; the subscription is per order, used once when it turns Ready, then deleted. Payloads carry the pickup code, shop name and amount to pay only. At most 3 subscriptions per order. `web-push` is ESM-only and loaded with Node 22's `require(esm)`.
- **Policy pages** (`/privacy`, `/terms`) are in English, in `i18n/en.ts` so the Nepali version is a translation task. The plan wants both languages before launch. They state the 24-hour rule, what staff can see, what is kept (order metadata for the shop's records, file names included) and the refund rule (the shop reprints or refunds a page that didn't print properly).
- **Rate limits, reviewed:** per IP as before (orders 10/min, upload URLs 30/min, login and pairing 5/min, push 10/min, 120/min default), plus per shop: 300 new orders and 2,000 uploads an hour, and at most 60 open live-status streams per IP. All in memory: right for one API process. Nepal's mobile carriers put many phones behind one IP, so per-IP limits are kept loose and the per-shop caps do the flood protection. Turnstile stays in reserve, as the plan says.
- **Error reporting:** Sentry for the API, worker and web server, only when `SENTRY_DSN` is set. Bodies, cookies, query strings, user and IP collection are off, and a shared `scrubReport` keeps only method, path and safe headers as a second layer. No browser SDK (page weight), no tracing.
- **Production:** `infra/docker-compose.prod.yml` with Caddy for HTTPS on one domain (`/api` and `/socket.io` to the API, the rest to the web app), restart policies, health checks and log rotation. Behind Cloudflare, Caddy trusts `CF-Connecting-IP` only from Cloudflare's ranges and hands the API exactly one client IP, so rate limits see customers, not Cloudflare. An optional `local-db` profile runs Postgres 18 on the server.
- **Backups:** `pg_dump` (custom format) at 03:00 Kathmandu time to a separate R2 bucket, kept 14 days. Each dump is read back with `pg_restore --list` before upload. The image is `postgres:18` (Neon runs 18) with the current rclone: Debian's rclone 1.60 got intermittent 501s from R2. `restore` refuses a non-empty database. Uploaded files are not backed up, by design.
- **Shop onboarding is a CLI** (`packages/db/dist/admin.js`: create-shop, add-user, reset-password, list). The plan has no sign-up flow and the pilot has 3–5 shops. New shops start closed with default prices; passwords are random and printed once. *(Superseded by sign-up with approval below; the CLI stays for the server.)*

## Accounts and the admin dashboard

- **Sign-up needs approval.** `/signup` creates the shop as `pending` with default prices and the owner's login; nobody can log in until an admin approves. Statuses: pending → active or rejected; active ⇄ suspended; a rejected shop can still be approved later. Moves are conditional updates on the status read, so two admins acting at once can't both apply. Existing shops were migrated as active.
- **The owner is told why.** Login to a pending, rejected or suspended shop, or with a turned-off login, gets 403 with a sentence (and the admin's reason for reject and suspend) after the password check, so the reason isn't shown to someone who doesn't know the password. A wrong password stays a plain 401.
- **Sessions can be ended at once.** Shop and admin JWTs carry a token version (`v`); every request checks it, the disabled flag, the shop status and the role against the database through a 30-second cache, and actions that end sessions (reset, turn off, role change, suspend, password change) clear that cache and disconnect open dashboard sockets with the reason. Shop and admin tokens have different audiences and never open each other's pages. Old tokens without `v` are refused.
- **Temporary passwords** (10 characters for shop logins, 14 for admins, no look-alike letters) are made by the server, shown once, and force a change at the next login. Nobody chooses another person's password, so it is never typed into a chat or a note.
- **Owners manage their own logins;** staff see the list only. An owner can't turn off, demote or remove themselves, and a shop always keeps one active owner. One phone number is one login on one shop.
- **Admins are a separate table** with email logins, made by `create-admin` for the first one, then from the admin pages. An admin can't turn themselves off. The admin pages are English only (internal tool) and `noindex`.
- **Activity log (`audit_log`):** sign-ups, approvals, suspensions with reasons, plan changes, logins added, reset, turned off or removed, PCs removed, admin changes; from admins, owners and the CLI. Never passwords; admin notes are logged as "changed", not their text. No foreign key to shops, so entries outlive a deleted shop.
- **Plans are tracked, not enforced.** `trial` (30 days from approval, not from sign-up, so waiting doesn't eat the trial), `monthly`, `yearly`, `free`; the end date means the end of that day in Kathmandu. An expired plan shows a reminder on the owner's board and on the admin pages; orders keep working until billing is decided. Suspending is the lever for non-payment.
- **Sign-ups are limited** to 3 per 10 minutes per IP (`LIMIT_SIGNUPS_PER_IP`). The web address is checked live and reserved words (admin, api, dashboard, signup, …) are refused.
- **Health** counts the worker as alive if the every-minute expiry job finished in the last 3 minutes. Database latency over a second is "slow", not a failure: Neon from Nepal answers in a few hundred ms.
- **Charts:** one series each, orders per day and money per day as two charts rather than a dual axis. The bar colour is `#00899E`, a slightly more saturated cyan than the brand's `#0A7C8C`, which failed the palette validator's chroma floor for a data mark. Every chart has a table view.
