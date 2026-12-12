# QR print shop app – implementation plan

Dec 10, 2026 · @Kushal Shah

## Overview and scope

The MVP ships in about 8 weeks and runs at close to zero cost on free tiers. A customer scans a shop's QR code, uploads files, pays by the shop's own QR code, at the counter or at pickup, and the job prints automatically through a Windows agent on the shop PC. There is no payment gateway integration in the MVP. Revenue is a per-shop subscription with 0% commission. Reference product: [QR Se Print](https://qrseprint.in/) (India).

**Goals**

- A customer goes from scan to submitted job in under 60 seconds, with no app install and no account.
- The shop never touches the customer's phone, WhatsApp or a pen drive.
- Nothing prints until payment is confirmed, unless the shop allows pay at pickup.
- Files are deleted after printing or within 24 hours, whichever comes first.
- Printing keeps working through short internet outages.

**MVP**

- One QR code and one public page per shop
- Upload PDFs and photos; PDFs are counted, photos print as they are, fitted to the page
- Options: copies, B/W or colour, single or double-sided, page range, A4 only
- Payment: the shop's own static QR (customer taps "I've paid", shop confirms), pay at counter, or pay at pickup
- Shop dashboard: live queue, confirm or reject payment, "To collect" list of printed but unpaid orders, reprint, mark failed, daily totals
- Windows print agent: prints confirmed jobs automatically, offline queue
- "Ready" alert by web push

**V1**

- ID card copy: front and back of a citizenship card, licence or similar on one A4 page, cropped and straightened automatically
- Photo layouts: passport-photo sheet with cutting lines, 2 or 4 photos per page
- Word, PowerPoint and Excel conversion
- Separate B/W and colour printers, A3 and other paper sizes
- Automatic payment verification through Khalti, eSewa or Fonepay, once merchant API access is available

**V2**

- Simple photo editing on the phone: crop, rotate, brightness
- Resume maker
- Android agent over OTG for shops without a PC
- Nepali interface, reseller programme

## System architecture

&#91;embedded content: System architecture · 9 components\]

Phones, the dashboard and the print agent talk only to the API; none of them hold gateway keys or database access. The agent connects outward, fetches each PDF from R2 through a short-lived signed URL and prints locally. The file worker takes jobs from the pg-boss queue in PostgreSQL and writes results back to R2. Payment gateways join in V1; in the MVP the shopkeeper confirms each payment in the dashboard.

## Tech stack

One TypeScript codebase covers the web app, API and workers. The print agent is a separate .NET app because it has to talk to Windows printers directly.

| Layer | Choice | Why |
| --- | --- | --- |
| Customer app and shop dashboard | Next.js (React), PWA, Tailwind | One codebase, mobile-first, installable dashboard |
| API | NestJS (Node, TypeScript) | Structured modules, guards, WebSocket gateway built in |
| Database | PostgreSQL + Prisma | Relational orders and payments, safe migrations |
| Job queue | pg-boss (job queue inside PostgreSQL) | Conversion jobs and cleanup cron with no extra server; add Redis only if the app outgrows one server |
| File storage | Cloudflare R2 (S3-compatible) | No egress fees, signed URLs, lifecycle rules for auto-delete |
| File processing worker | Docker: pdf-lib, sharp; LibreOffice headless and OpenCV in V1 | Count pages, make thumbnails; Office conversion and ID card cropping in V1 |
| Real-time | Socket.IO (dashboard, agent) and Server-Sent Events (customer) | Live queue and status |
| Print agent | .NET 8 WinForms tray app + SumatraPDF CLI | Silent printing to any installed printer |
| Notifications | Web push (free) | Ready-for-pickup alerts |
| Hosting | Oracle Cloud Always Free ARM VM with Docker Compose, Cloudflare in front | Free; move to a paid VPS when traffic needs it |
| Monitoring | Sentry, Uptime Kuma, structured logs | Catch errors, stuck jobs and offline agents |

## Order flow

&#91;embedded content: Order states · 9 states\]

Each order has a payment mode. **Pay first** (shop QR or cash) holds the job until the shopkeeper confirms the money arrived. **Pay at pickup** sends the job straight to the printer and keeps it on the dashboard's "To collect" list until it is marked paid or written off. Only the server moves an order between states, and every move is written to `print_events`. A failed job stays visible until the shop reprints it or records a refund.

## Data model

Nine PostgreSQL tables cover the MVP. Money is stored as integer paisa to avoid rounding errors.

| Table | Key columns | Notes |
| --- | --- | --- |
| shops | id, slug, name, address, phone, status, plan, plan\_expires\_at, allow\_pay\_at\_pickup, pay\_at\_pickup\_limit\_paisa | slug goes in the QR URL |
| shop\_users | id, shop\_id, phone, password\_hash, role (owner, staff) | Dashboard logins |
| price\_rules | shop\_id, color\_mode, sides, paper\_size, layout, price\_per\_page\_paisa, min\_order\_paisa | One row per combination |
| shop\_qr\_codes | id, shop\_id, label (Fonepay, eSewa, Khalti, bank), image\_key, enabled | The shop's own static payment QR images |
| orders | id, shop\_id, pickup\_code, status, payment\_mode (pay\_first, pay\_at\_pickup), payment\_status (unpaid, claimed, paid, written\_off), total\_paisa, customer\_phone (optional), created\_at, expires\_at | One payment per order |
| order\_files | id, order\_id, original\_name, storage\_key, print\_key, kind (pdf, photo, id\_card), layout (fit, id\_card, passport, n\_up), page\_count, copies, color\_mode, sides, page\_range, billable\_pages, price\_paisa, status | One print job per file; an ID card copy keeps two source images |
| payments | id, order\_id, method (static\_qr, counter, pickup; khalti, esewa, fonepay in V1), amount\_paisa, status (claimed, confirmed, rejected, written\_off), confirmed\_by, confirmed\_at, provider\_txn\_id | provider\_txn\_id stays empty until V1 |
| agents | id, shop\_id, device\_name, token\_hash, last\_seen\_at, version, printers (JSON) | One per shop PC |
| print\_events | id, order\_file\_id, agent\_id, event (sent, printing, done, failed), message, created\_at | Audit trail and support |

A nightly job deletes file rows' storage objects and keeps only the metadata (pages, amount, status) for the shop's reports.

## API endpoints

Three groups of REST endpoints, plus WebSockets for the dashboard and agent. Public routes need no login and are rate-limited per IP.

**Public (customer)**

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/shops/:slug | Shop name, open status, prices, payment options |
| POST | /api/orders | Create a draft order for a shop |
| POST | /api/orders/:id/files/upload-url | Get a signed R2 upload URL |
| POST | /api/orders/:id/files | Register an uploaded file, start processing |
| PATCH | /api/orders/:id/files/:fileId | Set copies, colour, sides, page range, layout |
| GET | /api/orders/:id | Order with files, page counts, total price |
| POST | /api/orders/:id/checkout | Choose shop QR, cash at counter or pay at pickup; returns the shop's QR images and the exact amount |
| POST | /api/orders/:id/claim-paid | Customer taps "I've paid" after scanning the shop's QR |
| GET | /api/orders/:id/events | SSE stream: processing, awaiting payment, queue position, printing, ready |

**Shop dashboard (JWT login)**

| Method | Path | Purpose |
| --- | --- | --- |
| POST | /api/auth/login | Phone + password |
| GET | /api/shop/queue | Active orders, newest last |
| POST | /api/shop/orders/:id/confirm-payment | Money seen in the shop's wallet or cash received; releases the job |
| POST | /api/shop/orders/:id/reject-payment | Amount not received; customer sees a message |
| POST | /api/shop/orders/:id/mark-paid | Pay-at-pickup order paid at handover |
| POST | /api/shop/orders/:id/write-off | Pay-at-pickup order never paid |
| GET | /api/shop/to-collect | Printed but unpaid orders with running total |
| POST | /api/shop/files/:id/reprint | Same-day reprint |
| POST | /api/shop/files/:id/fail | Mark failed |
| GET/PUT | /api/shop/prices | Price rules |
| GET/POST/DELETE | /api/shop/qr-codes | Upload or remove the shop's payment QR images |
| GET | /api/shop/reports?from&to | Orders, pages, revenue: paid, written off, still due |
| POST | /api/shop/agents/pair | Create a one-time pairing code |

**Print agent (device token)**

| Method | Path | Purpose |
| --- | --- | --- |
| POST | /api/agent/pair | Swap a pairing code for a device token |
| WS | /agent | Receives new jobs; sends heartbeat and printer list |
| GET | /api/agent/jobs/pending | Catch-up after reconnect |
| GET | /api/agent/jobs/:id/file | Short-lived signed URL for the PDF |
| POST | /api/agent/jobs/:id/status | sent, printing, done, failed (+ message) |

## Customer web app

Five mobile-first screens at `/s/<shop-slug>`, usable on a cheap Android phone over 3G. Target page weight is under 200 KB before files.

1. **Shop page:** shop name, open or closed, price list, big "Upload files" button.
2. **Upload:** pick files or take a photo. Progress bar per file; uploads go straight to R2 so the API never carries the bytes.
3. **Options per file:** thumbnail preview, page count, copies, B/W or colour, sides, page range. Price updates live. In V1, photos also get a layout choice (fit to page, passport sheet, 2 or 4 per page) and an "ID card copy" option that asks for front and back.
4. **Checkout:** order total and three choices. **Pay by QR** shows the shop's QR, the exact amount and the pickup code to type in the remarks, then an "I've paid" button. **Pay at counter** tells the customer to pay cash first. **Pay at pickup** appears only if the shop allows it, and only under the shop's amount limit.
5. **Status:** large pickup code (for example **K7-42**), queue position, live status: Waiting for payment → Queued #3 → Printing → Ready. For pay at pickup, the Ready screen shows the amount and the shop's QR again. An optional web push prompt sends a "ready" alert. Works if the customer closes and reopens the link.

Accessibility and language: English first, Nepali strings in a separate file from day one so the V2 translation is a content task only.

## Shop dashboard

A PWA the shopkeeper keeps open on the counter PC or a phone. It updates live over Socket.IO and plays a sound on each new order and each payment claim.

- **Queue:** cards with pickup code, file names, pages × copies, colour, amount, payment mode and status. Buttons: Confirm payment, Amount not received, Reprint, Mark failed, Done. Document contents are never shown, only metadata.
- **Payment alerts:** "K7-42 says Rs 40 paid by QR". The shopkeeper checks the wallet or bank app on their own phone, never a customer screenshot, then taps Confirm.
- **To collect:** printed but unpaid pay-at-pickup orders with a running total ("3 orders, Rs 120"). Each needs Mark paid or Write off before it can be archived.
- **Agent status:** online or offline, last seen, selected B/W and colour printers.
- **Prices:** per-page rates by colour and sides, minimum order.
- **Payment setup:** upload the shop's own QR images (Fonepay, eSewa, Khalti, bank); turn pay at pickup on or off and set its amount limit.
- **Reports:** orders, pages and revenue by day and month, split into paid, written off and still due; CSV export.
- **Settings:** shop details, open hours, download QR poster (A4 PDF with shop name and instructions).
- **Billing:** plan and expiry date; renewal by the platform's own QR in the MVP.

## File processing and pricing

In the MVP, files are printed as they come: PDFs are only read to count pages, and photos print as they are, fitted to the page. Nothing is redrawn or compressed.

1. Customer uploads to R2 with a signed URL (limit 25 MB a file, 10 files an order).
2. API checks the type by file signature, not the extension. MVP accepts PDF, JPG, PNG and HEIC (iPhone photos, converted to JPG).
3. A pg-boss worker counts PDF pages and makes a first-page thumbnail; a photo counts as one page. Encrypted PDFs are rejected with a clear message.
4. API computes the price and pushes the update to the customer over SSE.
5. The agent prints PDFs as they are and photos with "fit to page".

V1 adds a page-building step: photos and ID card images are placed onto a PDF page at full resolution, so layouts such as passport sheets and front-and-back ID copies print the same on every printer. Word, PowerPoint and Excel files are converted to PDF with LibreOffice headless.

**Price formula**

```latex
\text{file price} = \text{pages in range} \times \text{copies} \times \text{rate}(\text{colour}, \text{sides})
```

The order total is the sum of file prices, raised to the shop's minimum order. Double-sided printing is priced per sheet side as the shop sets it; the agent sends the duplex flag only when the printer reports duplex support.

Office conversion (V1) runs in a sandboxed container with no network, a 60-second timeout and a memory limit, because Office files from the public are untrusted input.

## ID card copy and photo layouts (V1)

Today shopkeepers put the front and back of a citizenship card on one page by hand in an image editor. The app does this automatically.

**What the customer does**

1. Chooses **ID card copy** and the document type: citizenship (new card or old paper), driving licence, PAN, national ID.
2. Takes or picks two photos: **Front**, then **Back**.
3. The app finds the card's edges and shows four corner handles; the customer drags them only if the guess is off.
4. Sees a preview of front on top and back below on one A4 page, picks B/W or colour, and pays.

**What the system does**

- Crops the card out of the background and straightens it if the photo was taken at an angle (perspective correction).
- Scales each side to the card's real size, stored once per document type.
- Places both sides on A4 with a gap and optional cutting lines; optional clean-up makes the background white and the text sharper, like a photocopy.
- Edge detection runs in the phone browser with opencv.js, so the customer sees the crop instantly; the server only builds the final page. If detection fails (blurry photo, card on a white table), the customer sets the corners by hand.

**Other layouts on the same engine**

- Passport-photo sheet with cutting lines
- 2 or 4 photos per A4 page
- Several copies of one ID card on one page

The ID card screen states the deletion rule plainly, because these are the most sensitive files the app handles.

**V2: photo editing.** Simple crop, rotate and brightness controls on the phone, if shops ask for it.

## Payments

The MVP has no gateway integration. Customers pay into the shop's own static QR code or in cash, and the shopkeeper confirms each payment in the dashboard. Money goes straight to the shop; the platform never holds it.

| Mode | When the job prints | How payment is confirmed |
| --- | --- | --- |
| Pay by shop QR | After the shopkeeper confirms | Customer scans the shop's QR, pays the exact amount with the pickup code in the remarks, taps "I've paid"; shopkeeper checks their own wallet app and taps Confirm |
| Pay at counter | After the shopkeeper confirms | Customer pays cash; shopkeeper taps Confirm |
| Pay at pickup | Immediately | Shopkeeper taps Mark paid at handover, or Write off; the order stays on the To collect list until then |

**Rules**

- Nothing prints in a pay-first mode until the shopkeeper confirms.
- Screenshots are never proof. Customers may attach one as a hint, but the shopkeeper confirms from their own wallet or bank app.
- "Amount not received" sends the order back to the customer with a message.
- Pay at pickup is off by default; the shop turns it on and sets an amount limit (for example Rs 100) above which customers must pay first.
- Unpaid claims expire after 30 minutes.
- The payment method is stored as `static_qr`, `counter` or `pickup` now, with `khalti`, `esewa` and `fonepay` reserved, so V1 gateways add a verification step without a redesign.

**Trade-off:** confirming each QR payment costs the shopkeeper about 5 seconds. That is fine for the pilot; at 50+ orders a day per shop, automatic gateway verification (V1) pays off.

**V1 gateways:** Khalti ePayment, eSewa ePay v2 and Fonepay dynamic QR, each verified by the server before the job is released. Open-source helpers to read first: [laravel-nepal-payment](https://packagist.org/packages/bibek-deula/laravel-nepal-payment), [neppayments (Node)](https://app.unpkg.com/neppayments@2.0.6/files/README.md), [NPP (Fonepay dynamic QR)](https://github.com/pracharya2601/NPP), [Khalti docs](https://docs.khalti.com/).

The platform's own subscription is paid to the platform's QR in the MVP and confirmed by hand, like a shop order.

## Print agent (Windows)

A small tray app on the shop PC connects out to the server, so the shop needs no port forwarding or static IP. It prints to any printer Windows already has installed, USB or network.

**Pairing:** the owner clicks "Add PC" in the dashboard and types the 6-digit code into the agent. The agent gets a device token, stored with Windows DPAPI.

**Job loop**

1. Hold a Socket.IO connection; send a heartbeat and the printer list every 30 seconds.
2. On a new job (or `GET /jobs/pending` after reconnect), download the PDF through a short-lived signed URL into an encrypted local folder.
3. If auto-print is on, print at once; otherwise show the job in the agent window for one-click approval.
4. Print silently with SumatraPDF: `-print-to "<printer>" -print-settings "<copies>x,<pages>,duplex|simplex,monochrome|color"`.
5. Watch the Windows spooler for completion or errors, then report done or failed.
6. Keep the local copy until end of day for reprints, then delete it.

**Offline behaviour:** jobs already downloaded keep printing without internet. Status updates are queued in a local SQLite file and sent when the connection returns. The dashboard shows the agent as offline after 90 seconds without a heartbeat.

**Settings:** B/W printer, colour printer, auto-print on or off, start with Windows, log viewer.

**Distribution:** package the agent as **MSIX** and publish it on the **Microsoft Store**. Developer registration is free, and Microsoft re-signs MSIX packages after certification, so there is no certificate to buy and no Windows security warning. Shops install it in one click and get automatic updates. It must be MSIX: a plain .exe or .msi submitted to the Store is not re-signed. ([registration](https://learn.microsoft.com/en-my/windows/apps/get-started/sign-up), [signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options))

Unsigned installers are what to avoid: QR Se Print's unsigned installer triggers SmartScreen warnings and can be blocked by Smart App Control ([QR Se Print](https://qrseprint.in/)). Before the Store listing is approved, pilot shops can run an unsigned build that you install in person.

**Fallback without any install:** a kiosk page of the web app kept open in Chrome started with `--kiosk-printing`, which prints silently to the default printer. It needs no install or signing, but supports only the default printer, gives limited control of copies, colour and duplex, has no offline queue, and Chrome must stay open. Use it only for shops where the agent cannot be installed.

## Security and privacy

Privacy is a selling point: people print citizenship copies, marksheets and bank forms.

- **Retention:** delete files from R2 right after the job is marked done; an R2 lifecycle rule and a nightly cron delete anything older than 24 hours regardless.
- **Access:** files are private; every download is a signed URL valid for 5 minutes. Order URLs use unguessable ids (UUID v7 or 128-bit random).
- **Shop staff** see job metadata only, never document contents. The agent shows file names and page counts, not previews.
- **Uploads:** check file signatures, size limits, and convert in a network-isolated sandbox.
- **Abuse limits:** rate-limit order creation and uploads per IP and per shop; CAPTCHA (Cloudflare Turnstile) if spam appears.
- **Secrets:** agent tokens hashed in the database; HTTPS everywhere through Cloudflare.
- **Policy pages:** privacy policy and terms in plain English and Nepali, stating the 24-hour deletion rule.

## Infrastructure, deployment and costs

The pilot runs for close to Rs 0 a month on free tiers; after launch it can stay at $0 until traffic outgrows the free server. Limits below are from memory and should be checked before signing up.

| Item | Free option | Notes |
| --- | --- | --- |
| Server | Oracle Cloud Always Free ARM VM (up to 4 cores, 24 GB RAM) | Runs web, API, worker and PostgreSQL in Docker Compose; idle free VMs can be reclaimed, so keep backups |
| Database and job queue | PostgreSQL + pg-boss on the same VM | Neon or Supabase free tiers as an alternative |
| File storage | Cloudflare R2, 10 GB free | Files live under 24 hours, so usage stays tiny |
| DNS, CDN, bot protection | Cloudflare free tier (Turnstile included) |  |
| Domain | .com.np, free for Nepali registrants |  |
| Monitoring | Sentry free tier, Uptime Kuma self-hosted |  |
| CI/CD | GitHub Actions | Free for public repos, free minutes for private |
| Notifications | Web push | No SMS |
| Payments | Shop's own static QR | No gateway fees for the platform |
| Agent code signing | Microsoft Store (MSIX): free registration, Microsoft signs the package | No certificate needed |

**Environments:** local (Docker Compose), staging (same server, separate database), production.

**CI/CD:** GitHub Actions runs lint, tests and builds images on every push; merges to `main` deploy to staging, tagged releases deploy to production. The agent is packaged as MSIX on a Windows runner and submitted to the Microsoft Store.

**Backups:** nightly `pg_dump` to a separate R2 bucket, kept 14 days. Customer files are never backed up.

## Design direction

The look is "fresh print": clean paper, sharp ink, and the three printer inks as the only colours. It should feel calm and premium on a Rs 10,000 Android phone, and be fast before it is fancy. Build every screen with the frontend-design skill and keep to these tokens.

**Colour**

| Token | Hex | Use |
| --- | --- | --- |
| Paper | #F6F8F7 | Page background, slightly cool white |
| Sheet | #FFFFFF | Surfaces that hold content: file rows, the pickup slip |
| Toner | #17212B | Text and icons |
| Graphite | #5D6B78 | Secondary text, borders at 30% |
| Cyan ink | #0A7C8C | Primary actions and links |
| Yellow ink | #E8B10E | Waiting states: awaiting payment, payment claimed |
| Magenta ink | #C2306B | Ready for pickup, and the pickup code itself |

State colours carry meaning everywhere: cyan means "you can act", yellow means "waiting on someone", magenta means "your prints are ready". Errors use Magenta ink with an icon and a sentence, never colour alone.

**Type**

- **Anek Latin** (variable width and weight) for headings, prices and the pickup code. The pickup code is set wide and heavy, about 56 px, so it can be read across a counter.
- **Mukta** for all body text and controls. It covers both Latin and Devanagari, so the Nepali interface in V2 needs no font change; Anek Devanagari pairs with it for Nepali headings.
- Self-host both, subset to the characters used, with `font-display: swap`, to stay inside the 200 KB page budget. Scale: 14 / 16 / 20 / 28 / 56 px.

**Layout**

- Customer app: one column, left aligned, 16 px side margins. The main action sits in a fixed bottom bar within thumb reach, with the live price beside it.
- Files are rows on a single white sheet with hairline dividers, not a stack of separate shadowed cards.
- Shop dashboard: four columns on a PC (Check payment, Printing, Ready, To collect); the same four as tabs on a phone. The column needing action shows its count.

```text
Status screen (customer)
+------------------------------+
| Sharma Photocopy, Baneshwor  |
|                              |
|   .------------------------. |
|   |  Your pickup code       | |
|   |        K7-42            | |  <- magenta, perforated top edge
|   |  Ready at the counter   | |
|   '------------------------' |
|                              |
|  12 pages  B/W  Rs 24  Paid  |
|                              |
| [ Get a ready alert ]        |
+------------------------------+
```

**The one memorable thing:** the pickup code, shown as a printed slip with a perforated top edge. It slides up once, like paper leaving a printer, when the order is placed, and turns from yellow to magenta when the prints are ready. Everything else stays quiet: no gradients, no decorative shadows, no other entrance animations.

**Words:** plain, short, action first. Buttons say exactly what happens: "Upload files", "I've paid", "Confirm payment", "Mark paid". Errors say what went wrong and what to do ("This PDF is locked with a password. Remove the password and upload it again."). No all-caps labels, no arrows in buttons.

**Quality floor:** works one-handed on a 360 px screen, visible keyboard focus, respects reduced motion, text contrast at least 4.5:1, every tap target at least 44 px.

## Milestones and timeline

&#91;embedded content: Build timeline · 4 sprints, pilot, V1, launch\]

Dates assume one full-time developer starting 4 January 2027; shift them to your real start date.

1. **Sprint 1, foundation:** repo, Docker Compose, CI, database schema, shop login, R2 uploads, PDF page counting, photo handling, price calculation.
2. **Sprint 2, customer flow:** five customer screens, SSE status, dashboard live queue, QR poster.
3. **Sprint 3, print agent:** pairing, job loop, SumatraPDF printing, spooler status, offline queue, installer.
4. **Sprint 4, payments and hardening:** shop QR upload, "I've paid" claims, confirm and reject, cash at counter, pay at pickup with the To collect list, file cleanup, rate limits, Sentry, production deploy.
5. **Pilot:** 3–5 shops for two weeks; fix what breaks and confirm pricing.
6. **V1:** ID card copy, photo layouts, Office file conversion, B/W and colour printer routing; gateway verification if merchant API access is ready.
7. **Public launch** on 12 April 2027.

## Testing and launch checklist

**Automated tests**

- Unit: price calculation, page-range parsing, order state transitions.
- Integration: QR claim, confirm, reject, cash at counter and pay-at-pickup flows end to end, including a customer who closes the browser mid-payment.
- Worker: a fixture set of 30 real files (scanned PDFs, phone photos, Nepali-font Word files, encrypted PDFs) with expected page counts.
- Agent: print to Microsoft Print to PDF in CI and compare page counts.

**Field tests before launch**

- [ ] Three printer models common in local shops (for example Canon LBP, HP LaserJet, Epson EcoTank) print correctly, including duplex and colour.
- [ ] Agent survives unplugging the network and a PC restart mid-job.
- [ ] Customer flow works on a low-end Android phone over mobile data.
- [ ] Nepali Unicode (Preeti and Unicode fonts) renders correctly after Word conversion (V1).
- [ ] Each pilot shop's QR codes uploaded and one real order confirmed end to end.
- [ ] Privacy policy, terms and refund note published.
- [ ] QR poster printed and placed at the counter.
- [ ] Pilot: 3–5 shops for 2 weeks, tracking orders, failed prints and support calls.

## Risks and open questions

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Word files look different after conversion (fonts, Preeti), from V1 | Wrong printouts, disputes | Show the converted PDF preview before payment; install common Nepali fonts in the worker |
| Printer jam or out of paper after payment | Unhappy customer | "Mark failed" flow, reprint button, refund record |
| Shop PC or internet down | Jobs stuck | Offline queue in agent; dashboard shows agent offline; customer sees "shop is offline" before paying |
| Fake "I've paid" claims or screenshots | Lost money | Nothing prints until the shopkeeper confirms from their own wallet app; screenshots are never proof |
| Pay-at-pickup customers leave without paying | Lost money | Off by default, amount limit, To collect list with running total, end-of-day check |
| Low trust in uploading documents | Low adoption | 24-hour deletion, no previews for staff, clear policy on the upload page |
| Spam or abusive uploads | Wasted paper, costs | Rate limits, approval mode, Turnstile |

**Open questions**

- [ ] Price: Rs 150/month and Rs 1,200/year are guesses. Confirm with 5–10 shops in Kathmandu.
- [ ] Will shops accept auto-print, or prefer approving every job?
- [ ] Which printers and Windows versions are most common in target shops?
- [ ] Does any platform-level payment arrangement need NRB approval? Confirm with a lawyer if the platform ever collects money on shops' behalf.

## Handoff to Claude Code

Build the MVP only, sprint by sprint, in the order of the timeline. V1 and V2 items stay out of the code until the pilot is done, apart from the reserved enum values named in this plan.

**Repository layout (pnpm workspaces)**

```text
apps/web       Next.js: customer app at /s/[slug], shop dashboard at /dashboard
apps/api       NestJS: REST, SSE, Socket.IO gateway
apps/worker    pg-boss jobs: page counting, thumbnails, cleanup
packages/shared  Types, zod schemas, price calculation, order state machine
agent/         .NET 8 WinForms tray app, MSIX packaging
infra/         docker-compose.yml, Caddyfile, backup script
```

**Rules for the build**

1. Read this whole document first; it is the spec. Where it is silent, choose the simplest option and note it in `DECISIONS.md`.
2. Price calculation and order state transitions live once, in `packages/shared`, with unit tests, and are used by both API and web.
3. Money is integer paisa everywhere; never floats.
4. Every customer and dashboard screen is built with the frontend-design skill, following the Design direction section and its tokens.
5. All secrets come from environment variables; commit a `.env.example`, never a `.env`.
6. `docker compose up` must start the full stack locally with seed data: one shop, one QR image, price rules.
7. Each sprint ends with passing tests and a short demo script in `README.md`.

**Definition of done for the MVP:** a phone on mobile data scans a shop's QR, uploads a PDF and a photo, pays by the shop's QR, the shopkeeper confirms on the dashboard, and the paired Windows agent prints both files; the customer sees the code turn to Ready, and the files are gone from R2 after printing.
