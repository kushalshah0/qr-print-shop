# QR print shop: how the system works

A customer scans the QR poster at a print shop's counter, uploads PDFs or photos from their phone, chooses print options, pays (the shop's own wallet QR, cash at the counter, or at pickup), and the job prints by itself on the shop's PC. The shop runs everything from a browser dashboard.

This document covers the whole system: its parts, how they talk, every API endpoint, the order and file life cycles, printing across several PCs and printers, data, security, background jobs and deployment. Related documents:

| Document | What's in it |
| --- | --- |
| [plan.md](plan.md) | The original product spec |
| [DECISIONS.md](DECISIONS.md) | Every choice the plan left open, and why |
| [README.md](README.md) | Setup, tests, demos per sprint |
| [DEV.md](DEV.md) | Running it locally, troubleshooting |
| [DEPLOY.md](DEPLOY.md) | Production, shop onboarding, backups and restore |

---

## 1. The big picture

```mermaid
flowchart LR
  subgraph Customer["Customer's phone (browser)"]
    CP["Customer app<br/>/s/[slug]"]
    SW["Service worker<br/>sw.js (push alerts)"]
  end

  subgraph Ops["Us (operators)"]
    ADM["Admin<br/>/admin"]
  end

  subgraph Counter["Shop counter"]
    DB_UI["Dashboard<br/>/dashboard"]
    subgraph PCs["Shop PCs (1 or more)"]
      AG["Print agent<br/>(.NET 8, Windows)"]
      PR1["B/W printer"]
      PR2["Colour printer"]
    end
  end

  subgraph Server["Server (Docker Compose)"]
    CADDY["Caddy<br/>HTTPS, one domain"]
    WEB["web<br/>Next.js 15"]
    API["api<br/>NestJS 11"]
    WK["worker<br/>pg-boss jobs"]
    BK["backup<br/>pg_dump nightly"]
  end

  subgraph Cloud["Managed services"]
    PG[("PostgreSQL<br/>Neon or local")]
    R2[("Cloudflare R2<br/>files")]
    R2B[("R2 backups<br/>bucket")]
    PUSH["Browser push<br/>services"]
    SEN["Sentry<br/>(optional)"]
  end

  CP -- "HTTPS pages" --> CADDY
  DB_UI -- "HTTPS pages" --> CADDY
  CADDY -- "/ (pages)" --> WEB
  CADDY -- "/api/*, /socket.io/*" --> API
  WEB -- "server render: GET /api/shops/:slug" --> API

  CP -- "REST + SSE status" --> CADDY
  DB_UI -- "REST + Socket.IO /dashboard" --> CADDY
  ADM -- "REST /api/admin/*" --> CADDY
  AG -- "REST + Socket.IO /agent (outbound only)" --> CADDY

  CP -- "PUT file (signed URL)" --> R2
  AG -- "GET file (signed URL, 5 min)" --> R2
  AG --> PR1
  AG --> PR2

  API <--> PG
  API -- "signed URLs, deletes" --> R2
  API -- "NOTIFY / LISTEN order_updates" --- PG
  WK <--> PG
  WK -- "read, convert, thumbnails, cleanup" --> R2
  API -- "web push (VAPID)" --> PUSH
  PUSH --> SW
  BK -- "pg_dump" --> PG
  BK --> R2B
  API -. errors .-> SEN
  WK -. errors .-> SEN
  WEB -. errors .-> SEN
```

**Key ideas**

- **Files never pass through our servers.** Phones upload straight to R2 with a signed PUT URL; the shop PC downloads straight from R2 with a signed GET URL valid for 5 minutes.
- **The shop PC only connects outward** (Socket.IO over HTTPS), so the shop needs no port forwarding, static IP or VPN.
- **Postgres is also the message bus.** The job queue (pg-boss) and live updates (`NOTIFY order_updates` / `LISTEN`) both run on Postgres. There is no Redis.
- **Only the server changes an order's state**, through one service, and every move is recorded.
- **Money is integer paisa** everywhere (Rs 1 = 100 paisa). Prices are computed by one shared function used by the API, the worker and the browser.
- **Privacy is a feature:** files are deleted after printing and always within 24 hours; shop staff see file names and page counts, never contents.

---

## 2. Repository layout

```text
apps/api          NestJS REST API, SSE, Socket.IO gateways (dashboard, agent), push, reports, QR poster
apps/worker       pg-boss workers: file processing, order expiry (every minute), file cleanup (02:00)
apps/web          Next.js: customer app (/s/[slug]), dashboard (/dashboard), /privacy, /terms, sw.js
packages/shared   Pure logic shared by all: enums, zod schemas, prices, page ranges, order state machine,
                  pickup codes, printer roles and routing, open hours, error-report scrubbing (with tests)
packages/db       Prisma schema, migrations and client; R2 storage wrapper; queue names; repricing;
                  expiry and cleanup; seed; admin CLI (create-shop, add-user, ...)
agent/            .NET 8 Windows print agent (not built yet; scripts/fake-agent.mjs speaks its protocol)
infra/            Dockerfiles, docker-compose.yml (local), docker-compose.prod.yml + Caddyfile, backup/
scripts/          End-to-end tests (API, Brave browser, agent, push, maintenance), fake agent, dev helpers
```

```mermaid
flowchart TB
  shared["packages/shared<br/>(no server code, safe for browsers)"]
  db["packages/db<br/>(Prisma, R2, queues)"]
  api["apps/api"]
  worker["apps/worker"]
  web["apps/web"]
  db --> shared
  api --> shared
  api --> db
  worker --> shared
  worker --> db
  web --> shared
```

**Stack:** Node 22, TypeScript 5.9, NestJS 11, Prisma 6, pg-boss 10, zod 3, Next.js 15 (App Router) with React 19 and Tailwind 4, vitest 3, npm workspaces. Database PostgreSQL 18 (Neon). Storage Cloudflare R2 (S3 API).

---

## 3. Components

### 3.1 Web app (`apps/web`)

| Route | Who | What |
| --- | --- | --- |
| `/` | anyone | "Scan the QR at the counter" and Shop login link |
| `/s/[slug]` | customer | Shop page: name, open status, price table, privacy note, **Upload files**. Server-rendered. |
| `/s/[slug]/o/[orderId]` | customer | One route that shows the right screen for the order's live state: files and options, payment choice (`?step=pay`), QR payment, pickup slip with status |
| `/dashboard` | shop staff | Live board: Check payment, Printing, Ready, To collect; PC chip; open switch |
| `/dashboard/settings` | owner (staff: open switch only) | Shop details, opening hours, prices, payment QR codes, pay at pickup |
| `/dashboard/reports` | shop staff | Totals by day or month, CSV download |
| `/dashboard/account` | shop staff | Change your own password (forced after a temporary one); owners add and manage logins |
| `/signup` | anyone | New shop sign-up, waits for approval |
| `/admin` | admins | Overview: sign-ups waiting, order and money totals, per-day charts, busiest shops, things needing attention |
| `/admin/shops`, `/admin/shops/[id]` | admins | Shops by status and search; one shop: approve, reject, suspend, reactivate, details, plan, notes, logins, PCs, recent orders, activity |
| `/admin/activity`, `/admin/health`, `/admin/admins`, `/admin/account` | admins | Activity log; system health; admin logins; own password |
| `/privacy`, `/terms` | anyone | Policy pages (24-hour deletion, refunds) |
| `/sw.js` | browser | Service worker for "ready" push alerts |

- Customer pages stay under the **200 KB** budget (the shop page is about 112 KB of JS on first load). Fonts: Anek Latin, cut down, for headings, prices and the pickup code; Mukta for body text.
- All words live in `src/i18n/en.ts`; `ne.ts` has the same shape for Nepali.
- Live status uses **SSE** (`EventSource`) on the customer side and **Socket.IO** on the dashboard.
- The dashboard keeps its JWT (12 h) in localStorage so the counter PC stays logged in for the day.

### 3.2 API (`apps/api`)

NestJS modules and services:

| Area | Main pieces | Job |
| --- | --- | --- |
| Auth | `AuthController`, `ShopAuthGuard`, `CurrentShopUser`, `SessionsService` | Phone + password login (bcrypt), 12 h JWT with role and token version; sign-up; own password. Every request is checked against the database (30 s cache) so a reset, turn-off or suspension ends sessions at once |
| Accounts | `ShopStaffController`, `ShopUsersService`, `AuditService` | Shop logins (owner-managed), temporary passwords, activity log |
| Admin | `AdminController`, `AdminAuthGuard`, `AdminAccountsService`, `AdminShopsService`, `AdminStatsService` | Admin login (8 h JWT, own audience), shops and their status, plans, logins, PCs, overview numbers, system health, admin logins |
| Public shop | `ShopsController` | Shop page data: prices, open state, next opening, payment options, printer online |
| Orders (customer) | `OrdersController`, `OrdersService` | Draft orders, signed upload URLs, file options, checkout, "I've paid", SSE stream |
| State changes | `OrderTransitionsService` | The only place order status changes: optimistic check, `order_events` row, NOTIFY |
| Shop board | `ShopController`, `ShopOrdersService`, `DashboardGateway` | Queue, To collect, confirm or reject payment, mark paid, write off, hand over, close failed |
| Settings | `ShopSettingsService` | Shop details, hours, prices, QR images, pay at pickup |
| Reports | `ReportsService` | SQL totals in Kathmandu time, CSV |
| Print agents | `AgentsService`, `PrintJobsService`, `AgentController`, `AgentGateway` | Pairing, heartbeats, printer roles, routing (dispatch), claims, status reports, reprints |
| Push | `PushService`, `PushController` | Web push subscriptions and the "ready" alert |
| Infra | `PrismaService`, `StorageService`, `QueueService`, `OrderEventsService` | DB, R2, pg-boss publisher, LISTEN `order_updates` → in-process stream |
| Limits | `ThrottlerGuard`, `ShopLimits`, `StreamLimits` | Per-IP and per-shop limits |
| Errors | `DomainErrorsFilter`, `SentryGlobalFilter` | Shared-package errors → 400/409 in plain words; unexpected errors → Sentry |
| Dev only | `DevController` | Simulate print, test crash (only with `ENABLE_DEV_ROUTES=true` outside production) |

### 3.3 Worker (`apps/worker`)

| Queue | When | What it does |
| --- | --- | --- |
| `process-file` | After each upload is registered | Reads the file's first bytes (real type), checks size, counts PDF pages (pdf-lib), rejects encrypted or broken PDFs, converts HEIC to JPG, makes a thumbnail (pdftoppm or sharp), prices the file, reprices the order, NOTIFY |
| `expire-orders` | Every minute | Drafts older than 24 h and unconfirmed "I've paid" claims older than 30 min become `expired`; their files are deleted |
| `cleanup-files` | 02:00 Asia/Kathmandu | Deletes every stored file older than 24 h whatever its order's state, orphan objects under `orders/`, push subscriptions older than 48 h |

pg-boss keeps one schedule per name, so several workers never double up.

### 3.4 Print agent (Windows, to be built) and the fake agent

The agent is a .NET 8 tray app on each shop PC. It pairs once with a 6-digit code, keeps a Socket.IO connection to `/agent`, reports its printers in a heartbeat every 30 s, receives jobs, claims each one, downloads it from R2, prints it with SumatraPDF using settings computed by the shared package (e.g. `2x,1-3,5,duplexlong,monochrome`), reports the result, and keeps a same-day local copy for reprints.

`scripts/fake-agent.mjs` speaks the exact same protocol and is used by the tests until the real agent exists.

### 3.5 Background services in production

| Service | Purpose |
| --- | --- |
| `caddy` | HTTPS certificates, routes `/api` and `/socket.io` to the API and the rest to the web app, real client IP behind Cloudflare |
| `migrate` | Applies Prisma migrations, then exits; the API and worker wait for it |
| `backup` | `pg_dump` at 03:00 Kathmandu time to a separate R2 bucket, kept 14 days; can restore |
| `postgres` | Optional (`--profile local-db`) instead of Neon |

---

## 4. How an order flows

### 4.1 End to end, pay by QR

```mermaid
sequenceDiagram
  autonumber
  actor C as Customer phone
  participant W as Web (Next.js)
  participant A as API
  participant R as R2
  participant Q as Worker
  participant P as Postgres
  actor S as Dashboard
  participant G as Shop PC agent

  C->>W: GET /s/sharma-photocopy
  W->>A: GET /api/shops/sharma-photocopy
  A-->>W: prices, open state, printer online
  W-->>C: shop page
  C->>A: POST /api/orders {shopSlug}
  A-->>C: order id + pickup code (K7-42)
  C->>A: GET /api/orders/:id/events (SSE, stays open)
  C->>A: POST /api/orders/:id/files/upload-url
  A-->>C: signed PUT URL (5 min) + fileId
  C->>R: PUT file bytes
  C->>A: POST /api/orders/:id/files {fileId}
  A->>P: file row = processing, enqueue process-file
  Q->>R: read file
  Q->>P: pages, price, thumbnail, total, then NOTIFY order_updates
  P-->>A: LISTEN order_updates
  A-->>C: SSE "order" (pages and price shown)
  C->>A: PATCH /api/orders/:id/files/:fileId (copies, colour, sides, pages)
  C->>A: POST /api/orders/:id/checkout {choice: qr}
  A-->>C: shop QR images, exact amount
  Note over C: pays in own wallet app,<br/>writes K7-42 in remarks
  C->>A: POST /api/orders/:id/claim-paid
  A-->>S: Socket.IO "order" (chime, Check payment)
  Note over S: checks own wallet app
  S->>A: POST /api/shop/orders/:id/confirm-payment
  A->>P: payment_claimed -> queued, NOTIFY
  A->>A: dispatch(shop): pick PC + printer per file
  A-->>G: Socket.IO "job" (file, printer, Sumatra settings)
  G->>A: POST /api/agent/jobs/:id/status {sent} (claim)
  G->>A: GET /api/agent/jobs/:id/file
  A-->>G: signed GET URL (5 min)
  G->>R: download
  G->>A: status printing
  Note over G: SumatraPDF prints
  G->>A: status done
  A->>R: delete file + thumbnail
  A->>P: all files done: printing -> ready, NOTIFY
  A-->>C: SSE: slip turns "Ready at the counter"
  A-->>C: web push "K7-42 is ready" (if asked)
  S->>A: POST /api/shop/orders/:id/hand-over
  A->>P: ready -> completed
```

### 4.2 Payment modes

| Customer choice | Payment mode / method | What happens |
| --- | --- | --- |
| **Pay by QR** | `pay_first` / `static_qr` | Shows the shop's own wallet or bank QR. Customer taps **I've paid**. Nothing prints until the shop confirms the money arrived in their own app. Screenshots are never proof. Claim expires after 30 min. |
| **Pay at the counter** | `pay_first` / `counter` | No "I've paid" step. The shop takes cash and taps Confirm. |
| **Pay when you collect** | `pay_at_pickup` / `pickup` | Only if the shop allows it and the total is under its limit (default Rs 100). Prints straight away; the order sits in **To collect** with a running total until **Mark paid** or **Write off**. |

While still unpaid, the customer can switch method (the order goes back to draft and through checkout again).

### 4.3 Order state machine

Defined once in `packages/shared/src/order-state.ts` and enforced by `OrderTransitionsService`.

```mermaid
stateDiagram-v2
  [*] --> draft: POST /orders
  draft --> awaiting_payment: checkout_pay_first
  draft --> queued: checkout_pay_at_pickup
  awaiting_payment --> draft: reopen (change method)
  awaiting_payment --> payment_claimed: claim_paid ("I've paid")
  awaiting_payment --> queued: confirm_payment (cash)
  payment_claimed --> queued: confirm_payment
  payment_claimed --> awaiting_payment: reject_payment ("Amount not received")
  draft --> expired: expire (24 h)
  awaiting_payment --> expired: expire
  payment_claimed --> expired: expire (30 min)
  queued --> printing: start_printing
  printing --> ready: print_done (all files)
  queued --> failed: print_failed
  printing --> failed: print_failed
  ready --> failed: print_failed
  failed --> queued: reprint
  ready --> queued: reprint
  completed --> queued: reprint (same day)
  ready --> completed: hand_over (paid or written off)
  failed --> completed: close_failed (refund)
  expired --> [*]
  completed --> [*]
```

Payment status is kept separately: `unpaid → claimed → paid`, or `written_off`. A pay-at-pickup order can't be handed over until it is paid or written off.

Every move:

1. Updates the row only if it still has the status that was read (optimistic check), so double taps or two staff on one order get "This order just changed" instead of a double move.
2. Writes an `order_events` row (event, from, to, actor such as `customer`, `shop:<userId>`, `agent:<id>`, `system`).
3. Sends `NOTIFY order_updates <orderId>`, which updates the customer's SSE stream and the shop's dashboard.

### 4.4 File life cycle

```mermaid
stateDiagram-v2
  [*] --> uploading: upload-url issued
  uploading --> processing: registered (POST /files)
  processing --> processed: worker OK (pages, price, thumbnail)
  processing --> rejected: wrong type, too big, encrypted, broken
  processed --> sent: PC claims it (online)
  sent --> printing
  printing --> done: R2 copy deleted
  printing --> failed: jam, printer error
  sent --> failed
  failed --> processed: reprint
  done --> processed: reprint (same Kathmandu day)
```

Storage keys in R2:

```text
orders/<orderId>/<fileId>/original     the upload (deleted after printing)
orders/<orderId>/<fileId>/print.jpg    HEIC converted to JPG (what the PC prints)
orders/<orderId>/<fileId>/thumb.jpg    thumbnail (deleted with the file)
shops/<shopId>/qr/<qrId>.png|jpg       the shop's payment QR images (kept)
```

### 4.5 Price calculation

`packages/shared/src/price.ts`, used by the browser (instant totals), the worker and the API (the authority):

- Each shop has four rules: B/W or colour × one side or both sides, a rate per page in paisa, on A4.
- File price = billable pages (from the page range, or all pages) × copies × rate. Photos count as 1 page, fitted to the page.
- Order total = sum of files, raised to the shop's minimum order (default Rs 10).
- Prices freeze at checkout; only drafts are repriced.

---

## 5. Printing: PCs, printers and routing

A shop can pair several PCs, each with several printers.

### 5.1 Pairing

```mermaid
sequenceDiagram
  actor S as Owner (dashboard)
  participant A as API
  participant G as New PC agent
  S->>A: POST /api/shop/agents/pair
  A-->>S: 6-digit code (10 min, stored hashed)
  Note over S,G: owner types the code on the PC
  G->>A: POST /api/agent/pair {code, deviceName}
  A->>A: conditional update: code valid, unused, not replaced
  A-->>G: device token (32 random bytes, stored hashed)
  G->>A: Socket.IO /agent, auth {token}
  A-->>G: hello {agentId, heartbeatMs}
  G->>A: heartbeat {version, printers, settings} every 30 s
  A-->>S: Socket.IO "agents" (PC online, printers listed)
```

Removing a PC (`DELETE /api/shop/agents/:id`) revokes its token at once and moves its unprinted files to other PCs.

### 5.2 Printer roles

On the dashboard each printer gets a role: **B/W only** (`bw`), **Colour only** (`color`), **B/W and colour** (`both`) or **Not used** (`off`).

- With no roles set, the PC's own B/W and colour printer choice applies; with none of those, the Windows default printer takes everything (B/W only if it can't print colour).
- B/W files go only to `bw` or `both` printers and colour files only to `color` or `both`, so colour ink is never spent on B/W pages unless the shop says so.
- If no online printer takes a file's colour mode, the file waits and the PC chip shows **Check printers**.

### 5.3 Dispatch and the claim

```mermaid
sequenceDiagram
  participant A as API dispatch(shop)
  participant P as Postgres
  participant G1 as PC 1
  participant G2 as PC 2
  Note over A: triggered by: order released, heartbeat,<br/>pairing, removal, roles changed, PC disconnect
  A->>P: released files with no PC yet
  A->>A: for each file: pickPrinter(colour mode,<br/>online printers by role, least loaded)
  A->>P: set agent_id + printer_name
  A-->>G1: "job" to room agent:PC1 only
  G1->>A: status sent (claim)
  A-->>G1: 200 + printer
  G2->>A: status sent for the same file (stale)
  A-->>G2: 409 Not your file: skip
  Note over G1: prints, reports printing, done
```

- **One dispatch at a time per shop**, plus at most one queued follow-up (coalesced), so bursts of events don't pile up.
- **Least-loaded printer wins** (fewest assigned, unprinted files).
- **`sent` is an online claim.** The PC must get 200 before printing. Any report about a file assigned to another PC gets 409. This makes double printing impossible even with two PCs online.
- **A PC that disconnects** gets no new files immediately (no 90 s wait), and its unclaimed files are reassigned. Claimed files stay with it, since it may be printing them.
- **Catch-up:** on reconnect the agent calls `GET /api/agent/jobs/pending` for anything assigned while it was away.
- **Online** = a heartbeat in the last 90 seconds.

### 5.4 Failures and reprints

- The agent reports `failed` with a message (e.g. "Paper jam in tray 1"); staff can also **Mark failed** on a file the PC thought was fine.
- A failed order offers **Reprint** or **Refund and close** (the refund happens at the counter and is only recorded).
- **Reprint on…** chooses another printer. Reprints are allowed the same Kathmandu day; once the server copy is deleted, only the PC that printed it has a copy, so the choice is limited to that PC's printers.

### 5.5 Rules for the Windows agent

1. Claim online (`sent`) before printing; on 409 skip; on a network error, stop and retry later. Never print an unclaimed file.
2. Run one outbox flush at a time (single flight).
3. Time out API calls after 15 s and downloads after 60 s.
4. Print on the printer named in the claim response.
5. Keep same-day local copies for reprints; delete them the next day.

---

## 6. Live updates

```mermaid
flowchart LR
  T["OrderTransitionsService<br/>(API)"] -- "NOTIFY order_updates id" --> PG[(Postgres)]
  WK["Worker"] -- "NOTIFY order_updates id" --> PG
  PG -- "LISTEN (one connection,<br/>direct URL, pinged every 30 s)" --> OE["OrderEventsService<br/>(rx stream in API)"]
  OE --> SSE["Customer SSE<br/>/api/orders/:id/events"]
  OE --> DG["Dashboard gateway<br/>room shop:id, event 'order'"]
  OE --> PJ["PrintJobs dispatch<br/>(released orders)"]
  OE --> PS["PushService<br/>(ready alert)"]
  AG["Agents service<br/>(pair, heartbeat, roles)"] --> DG2["Dashboard 'agents' event"]
  AG --> PJ
  PJ -- "event 'job' to room agent:id" --> AGT["Agent sockets /agent"]
```

| Channel | Who | Events |
| --- | --- | --- |
| SSE `GET /api/orders/:id/events` | Customer | `order` (full order view) on connect and on each change; `ping` every 25 s; `gone` if the order is missing |
| Socket.IO `/dashboard` (`auth.token` = JWT) | Dashboard | `order` (one board card), `agents` (PC list), `auth_error` |
| Socket.IO `/agent` (`auth.token` = device token) | Shop PC | Server → PC: `hello`, `job`, `auth_error`. PC → server: `heartbeat` |
| Web push | Customer (page closed) | One "`<code>` is ready" notification |

---

## 7. API reference

All routes are under `/api`. Errors are JSON `{ statusCode, message, error }` with a plain-language `message`. Malformed ids return 404.

### 7.1 Public and customer

| Method | Path | Body / query | Returns / notes |
| --- | --- | --- | --- |
| GET | `/health` | | `{ ok }` liveness |
| GET | `/shops/:slug` | | Shop name, address, `isOpen`, `takingOrders`, `openHours`, `nextOpening`, prices, minimum, pay-at-pickup settings, `printerOnline` |
| POST | `/orders` | `{ shopSlug, customerPhone? }` | New draft with pickup code. 409 if the shop is closed. 10/min per IP, 300/h per shop |
| GET | `/orders/:id` | | Full order view: files, pages, prices, total, status, payment, messages |
| GET | `/orders/:id/events` | | SSE stream (see section 6). At most 60 open per IP |
| POST | `/orders/:id/files/upload-url` | `{ fileName, contentType, size }` | `{ fileId, uploadUrl, method, headers }`, PUT to R2 within 5 min. 25 MB, 10 files per order. 30/min per IP, 2,000/h per shop |
| POST | `/orders/:id/files` | `{ fileId }` | Registers the upload, starts processing |
| PATCH | `/orders/:id/files/:fileId` | `{ copies?, colorMode?, sides?, pageRange? }` | Changes only the fields sent; reprices |
| DELETE | `/orders/:id/files/:fileId` | | Removes a file before checkout |
| POST | `/orders/:id/checkout` | `{ choice: "qr" \| "counter" \| "pickup" }` | For `qr`: the shop's QR images (signed URLs) and amount |
| POST | `/orders/:id/claim-paid` | | "I've paid" (QR only). 10/min per IP |
| GET | `/push/key` | | `{ publicKey }` VAPID key, `null` when push is off |
| POST | `/orders/:id/push` | `{ endpoint, keys: { p256dh, auth } }` | Subscribe to the "ready" alert. Max 3 per order, 10/min per IP |

### 7.2 Shop dashboard (Bearer JWT)

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| POST | `/auth/login` | | `{ phone, password }` → `{ accessToken, user, shop, mustChangePassword }`. 403 with the reason for a pending, rejected or suspended shop or a turned-off login. 5/min per IP |
| POST | `/auth/signup` | | `{ shopName, slug, address, ownerName, phone, password, acceptTerms }` → pending shop. 3 per 10 min per IP |
| GET | `/auth/slug-available` | | `?slug=` → `{ available, message }`. 30/min per IP |
| POST | `/auth/password` | staff | `{ currentPassword, newPassword }` → new token; other sessions end. 5/min |
| GET | `/shop/me` | staff | Session check, plan and its end date |
| GET | `/shop/users` | staff | The shop's logins |
| POST | `/shop/users` | owner | `{ name, phone, role }` → `{ user, temporaryPassword }` |
| PATCH | `/shop/users/:id` | owner | `{ name?, role?, disabled? }`; not yourself; one active owner stays |
| POST | `/shop/users/:id/reset-password` | owner | → `{ user, temporaryPassword }`; signs them out |
| DELETE | `/shop/users/:id` | owner | Remove a login |
| GET | `/shop/queue` | staff | Board cards (metadata only) with their column, files with PC and printer |
| GET | `/shop/to-collect` | staff | Printed, unpaid pay-at-pickup orders and running total |
| POST | `/shop/orders/:id/confirm-payment` | staff | Releases the job to the printers |
| POST | `/shop/orders/:id/reject-payment` | staff | `{ message? }` "Amount not received" |
| POST | `/shop/orders/:id/mark-paid` | staff | Pay at pickup: paid (completes a Ready order) |
| POST | `/shop/orders/:id/write-off` | staff | Pay at pickup: never paid (completes a Ready order) |
| POST | `/shop/orders/:id/hand-over` | staff | "Done" |
| POST | `/shop/orders/:id/close` | staff | Refund and close a failed order |
| POST | `/shop/files/:id/reprint` | staff | `{ agentId?, printer? }` both or neither; same day |
| POST | `/shop/files/:id/fail` | staff | Mark a file failed |
| GET | `/shop/settings` | staff | Everything on the Settings page |
| PATCH | `/shop/settings` | staff: `isOpen` only; owner: all | `{ isOpen?, name?, address?, phone?, openHours?, allowPayAtPickup?, payAtPickupLimitPaisa? }` |
| PUT | `/shop/prices` | owner | `{ minOrderPaisa, rules: [4 × { colorMode, sides, pricePerPagePaisa }] }` |
| POST | `/shop/qr-codes` | owner | multipart `image` (PNG/JPEG ≤ 2 MB) + `label`; max 6 |
| PATCH | `/shop/qr-codes/:id` | owner | `{ label?, enabled? }` |
| DELETE | `/shop/qr-codes/:id` | owner | Removes image and row |
| GET | `/shop/reports` | staff | `?from=YYYY-MM-DD&to=YYYY-MM-DD&group=day\|month` (≤ 400 days) |
| GET | `/shop/reports.csv` | staff | Same as CSV with a total row |
| GET | `/shop/poster.pdf` | staff | A4 counter poster with the shop's QR |
| POST | `/shop/agents/pair` | staff | New 6-digit code (10 min) |
| GET | `/shop/agents` | staff | PCs with printers, roles, settings, last seen |
| PATCH | `/shop/agents/:id/printers` | staff | `{ roles: { "<printer>": "bw" \| "color" \| "both" \| "off" } }` |
| DELETE | `/shop/agents/:id` | staff | Remove a PC |

### 7.3 Print agent (Bearer device token)

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/agent/pair` | `{ code, deviceName }` → device token. 5/min per IP |
| GET | `/agent/me` | Its shop and settings |
| POST | `/agent/heartbeat` | `{ version, printers, settings }` (also over the socket) |
| GET | `/agent/jobs/pending` | Files assigned to this PC and not yet printed |
| GET | `/agent/jobs/:id/file` | Signed R2 URL (5 min). 409 not released or not this PC's; 410 already deleted |
| POST | `/agent/jobs/:id/status` | `{ status: sent \| printing \| done \| failed, message? }`. `sent` is the claim; repeats ignored; 409 if another PC's |

### 7.4 Admin (Bearer admin JWT, under `/admin`)

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/admin/auth/login` | `{ email, password }` → `{ accessToken, admin }`. 5/min per IP |
| GET | `/admin/me` | Session check |
| POST | `/admin/password` | Change own password → new token |
| GET | `/admin/overview` | Shops by status, sign-ups and active shops this week, plan alerts, orders today / 7 / 30 days, paid, pages, PCs, failed prints, 30-day series, busiest shops, waiting sign-ups |
| GET | `/admin/health` | API uptime and memory, database latency, worker alive, job queues (24 h), live connections, stored files, features on |
| GET | `/admin/shops` | `?status=&q=&page=` (25 a page) with counts per status |
| GET | `/admin/shops/:id` | Shop, 30-day stats, logins, PCs, prices, last 20 orders (metadata only), activity |
| PATCH | `/admin/shops/:id` | `{ name?, slug?, address?, phone?, plan?, planExpiresAt?, adminNotes? }` |
| POST | `/admin/shops/:id/status` | `{ action: approve \| reject \| suspend \| reactivate, reason? }`; reason required to reject or suspend |
| POST | `/admin/shops/:id/users` | Add a login → temporary password |
| PATCH / DELETE | `/admin/shop-users/:id` | `{ role?, disabled?, name? }`; remove |
| POST | `/admin/shop-users/:id/reset-password`, `/sign-out` | Temporary password; end all sessions |
| DELETE | `/admin/agents/:id` | Remove a shop PC |
| GET | `/admin/audit` | `?shopId=&page=` (50 a page), with shop names |
| GET / POST | `/admin/admins` | List; add → temporary password |
| PATCH | `/admin/admins/:id` | `{ disabled }`; not yourself, one admin stays |
| POST | `/admin/admins/:id/reset-password` | Temporary password |

### 7.5 Development only

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/dev/orders/:id/simulate-print` | Queued → printing → ready in about 4 s (hidden while a PC is online) |
| POST | `/dev/crash` | Throws, to test error reporting |

Enabled only with `ENABLE_DEV_ROUTES=true` and `NODE_ENV` not `production`.

---

## 8. Data model

```mermaid
erDiagram
  shops ||--o{ shop_users : "logins"
  shops ||--o{ price_rules : "4 rates"
  shops ||--o{ shop_qr_codes : "payment QR images"
  shops ||--o{ orders : ""
  shops ||--o{ agents : "paired PCs"
  shops ||..o{ audit_log : "activity (no FK)"
  orders ||--o{ order_files : ""
  orders ||--o{ payments : ""
  orders ||--o{ order_events : "state history"
  orders ||--o{ push_subscriptions : "ready alerts"
  order_files ||--o{ print_events : "print history"
  agents ||--o{ order_files : "assigned to"
  agents ||--o{ print_events : ""

  shops {
    uuid id
    text slug "unique, /s/slug"
    text name
    bool is_open "manual switch"
    json open_hours "per weekday or null"
    bool allow_pay_at_pickup
    int pay_at_pickup_limit_paisa
    enum status "pending active suspended rejected"
    text status_reason "shown to the owner"
    text plan "trial monthly yearly free"
    timestamptz plan_expires_at
    timestamptz activated_at "first approval, trial starts"
    text admin_notes
  }
  shop_users {
    uuid id
    text phone "unique login"
    text password_hash "bcrypt"
    enum role "owner or staff"
    int token_version "bumped to end sessions"
    bool must_change_password
    timestamptz disabled_at
    timestamptz last_login_at
  }
  admin_users {
    uuid id
    text email "unique login"
    text password_hash "bcrypt"
    int token_version
    bool must_change_password
    timestamptz disabled_at
  }
  audit_log {
    text actor "admin:id, shop:id, signup, cli"
    text action "shop.approved, user.password_reset, ..."
    uuid shop_id "no foreign key"
    json details "never passwords"
  }
  price_rules {
    enum color_mode "bw or color"
    enum sides "single or double"
    int price_per_page_paisa
    int min_order_paisa
  }
  orders {
    uuid id "UUID v7, unguessable link"
    text pickup_code "K7-42"
    enum status
    enum payment_mode
    enum payment_method
    enum payment_status
    int total_paisa
    timestamp expires_at
    timestamp released_at "sent to the queue"
  }
  order_files {
    uuid id
    text original_name
    text storage_key "deleted after print"
    int page_count
    int copies
    enum color_mode
    enum sides
    text page_range
    int billable_pages
    int price_paisa
    enum status
    uuid agent_id "assigned PC"
    text printer_name "assigned printer"
  }
  agents {
    uuid id
    text token_hash "SHA-256"
    timestamp last_seen_at
    json printers
    json settings
    json printer_roles
    timestamp revoked_at
  }
  order_events {
    text event
    enum from_status
    enum to_status
    text actor
  }
  print_events {
    enum event "sent printing done failed"
    text message
  }
  push_subscriptions {
    text endpoint
    text p256dh
    text auth
  }
```

The `pgboss` schema (created by pg-boss) holds the job queue and schedules.

---

## 9. Security and privacy

| Concern | How it's handled |
| --- | --- |
| **File retention** | Deleted from R2 when printed; nightly job deletes anything older than 24 h; R2 lifecycle rule on `orders/` (1 day) as a second backstop; expired orders' files deleted at once |
| **File access** | Bucket is private; every URL is signed and valid 5 minutes; downloads only for the PC the file is assigned to, after release |
| **Order links** | UUID v7 ids; the id is the customer's only key (no accounts) |
| **Staff visibility** | Dashboard and agent see file names, pages and options; never previews or contents |
| **Uploads** | Type from the file's own bytes, not its name; 25 MB and 10 files per order; real size re-checked by the worker; encrypted PDFs rejected |
| **Shop logins** | bcrypt passwords, 12 h JWT, owner vs staff roles; settings and logins are owner-only except the open switch. Token version checked on every request, so resets, turn-offs and suspensions end sessions (and open dashboard sockets) at once |
| **Sign-up and admins** | New shops can't log in until an admin approves. Admin tokens have their own audience and 8 h life. Temporary passwords are generated, shown once and must be changed. Every account action goes to `audit_log`, never with passwords |
| **PC tokens** | 32 random bytes, stored as SHA-256; pairing codes hashed and single-use, 10 min; removal revokes at once |
| **Payment fraud** | Nothing prints on a customer's claim alone; the shop confirms in its own wallet app |
| **Rate limits** | Per IP: 120/min default, orders 10, upload URLs 30, login and pairing 5, push 10. Per shop: 300 orders/h and 2,000 uploads/h. 60 open status streams per IP |
| **Client IPs** | Caddy trusts `CF-Connecting-IP` only from Cloudflare ranges and passes exactly one IP; the API trusts one proxy hop |
| **Error reports** | Sentry optional; no bodies, cookies, query strings, user or IP; shared `scrubReport` as a second filter |
| **Secrets** | Only in `.env` / `.env.production` (gitignored); `.env.example` documents them |
| **HTTPS** | Caddy (automatic certificates), HSTS, nosniff, referrer policy |

---

## 10. Shop features in short

| Feature | Where |
| --- | --- |
| Open switch and opening hours (Kathmandu time) | Dashboard header; Settings → Opening hours. Shop page shows "Opens tomorrow at 10:00" |
| Prices | Settings → Prices (four rates and the minimum) |
| Payment QR codes (eSewa, Khalti, bank) | Settings → Payment: upload, show or hide, remove |
| Pay at pickup and its limit | Settings → Payment |
| PCs and printers | Header chip → Add PC, printer roles, Remove |
| QR poster | Dashboard → QR poster (A4 PDF) |
| Reports | Dashboard → Reports: orders, pages, paid, written off, still due, refunded; CSV |
| New order and payment chime | Two-note Web Audio sound on the board |

---

## 11. Configuration

All settings come from environment variables; see [.env.example](.env.example) for the full list.

| Group | Variables |
| --- | --- |
| Database | `DATABASE_URL` (pooled, for Prisma), `DIRECT_DATABASE_URL` (migrations, pg-boss, LISTEN) |
| Storage | `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET` |
| API | `API_PORT`, `JWT_SECRET`, `WEB_ORIGIN` (CORS), `WEB_URL` (poster link), `ENABLE_DEV_ROUTES` |
| Web | `NEXT_PUBLIC_API_URL` (baked in at build), `API_INTERNAL_URL` (server-side), `NEXT_PUBLIC_DEV_TOOLS` |
| Push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` |
| Errors | `SENTRY_DSN`, `SENTRY_ENVIRONMENT` |
| Limits | `LIMIT_ORDERS_PER_SHOP_HOUR`, `LIMIT_UPLOADS_PER_SHOP_HOUR`, `LIMIT_STREAMS_PER_IP`, `LIMIT_SIGNUPS_PER_IP` |
| Seed (local only) | `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` |
| Production | `DOMAIN`, `BACKUP_BUCKET`, `BACKUP_KEEP_DAYS`, `BACKUP_AT`, `BACKUP_S3_*`, `POSTGRES_PASSWORD` |

Timing constants live in `packages/shared`: draft 24 h, payment claim 30 min, pairing code 10 min, heartbeat 30 s, offline after 90 s, signed URLs 5 min, file retention 24 h.

---

## 12. Deployment

```mermaid
flowchart TB
  subgraph VM["One Linux server (docker-compose.prod.yml)"]
    caddy["caddy :80 :443"]
    web["web :3000"]
    api["api :4000"]
    worker["worker"]
    migrate["migrate (runs once)"]
    backup["backup (03:00)"]
    pgl[("postgres<br/>profile local-db")]
  end
  internet(("Internet /<br/>Cloudflare")) --> caddy
  caddy --> web
  caddy --> api
  web --> api
  migrate -. "before" .-> api
  migrate -. "before" .-> worker
  api --> neon[("Neon Postgres")]
  worker --> neon
  backup --> neon
  api -.-> pgl
  worker -.-> pgl
  api --> r2[("R2 uploads")]
  worker --> r2
  backup --> r2b[("R2 backups")]
```

- **Local:** `docker compose -f infra/docker-compose.yml up -d --build` (migrates and seeds a demo shop), or the watch-mode commands in [DEV.md](DEV.md).
- **Production:** [DEPLOY.md](DEPLOY.md): server, DNS, `.env.production`, `up -d --build`, then shops with the admin CLI.
- **Shops sign up at `/signup`** and an admin approves them at `/admin`. The first admin is made with `admin.js create-admin`; the CLI can still create shops directly (`create-shop | add-user | reset-password | reset-admin-password | list`).
- **Backups:** nightly `pg_dump`, checked before upload, kept 14 days; `backup.sh restore` refuses a non-empty database.
- **One API process:** limits, stream counts and the dispatcher are in memory. Two API containers would need them moved to Postgres or Redis.

---

## 13. Testing

| Level | Command | Covers |
| --- | --- | --- |
| Unit | `npm test` | Shared: prices, page ranges, order states, pickup codes, printer roles and routing, open hours, report scrubbing. Worker: file types, page counts, encrypted and broken PDFs, thumbnails |
| API | `node scripts/smoke.mjs`, `node scripts/flow.mjs` | Upload, page count, pricing; all payment flows, poster |
| Agent | `node --env-file=.env scripts/agent-flow.mjs` | Pairing, push, claims, R2 deletion, jams, reprints, offline catch-up, two PCs with several printers, a PC crashing, removal |
| Browser (Brave) | `e2e-browser.mjs`, `e2e-dashboard-pc.mjs`, `e2e-settings.mjs`, `e2e-admin.mjs` | Whole customer and dashboard flow; Add PC, roles, Reprint on…; settings, hours, prices, QR upload, reports and CSV; sign-up, approval, staff login with forced password change, suspension signing the owner out, every admin page |
| Accounts | `node --env-file=.env scripts/admin-flow.mjs` | Sign-up, pending and rejected logins, token audiences, approval and trial, owner-managed logins, lockout guards, sockets closed on turn-off and suspend, admin logins, audit log |
| Jobs | `node --env-file=.env scripts/maintenance-flow.mjs` | Draft and claim expiry, nightly cleanup with the clock moved ahead |
| Push | `node scripts/push-flow.mjs` | Encrypted "ready" alert received and decrypted by a local push service |
| CI | `.github/workflows/ci.yml` | Build (strict TypeScript), unit tests, schema vs migrations, Docker images, production compose and Caddyfile validation |

---

## 14. Status and what's next

| Done | Not yet |
| --- | --- |
| Customer app (5 screens), live status, pickup slip | **.NET 8 Windows print agent** (protocol is ready and tested with the fake agent) |
| Dashboard board, payments, To collect, QR poster | Nepali translation (policy pages included) |
| Print routing across PCs and printers, claims, reprints | Subscription billing (plans are tracked and shown, not enforced) |
| Sign-up with approval, admin dashboard, shop logins, activity log | Email or SMS for sign-up approvals and password resets |
| Settings, opening hours, prices, payment QR upload | Payment gateways (Khalti, eSewa, Fonepay APIs) |
| Reports with CSV | Word/Office file conversion |
| Expiry, nightly cleanup, web push alerts, policy pages | Reviving an expired order from the dashboard |
| Rate limits, Sentry, production compose, HTTPS, backups, admin CLI | Moving Neon to Singapore (or Postgres onto the server) before the pilot |
