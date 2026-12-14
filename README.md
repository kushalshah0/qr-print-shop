# QR Print Shop

Self-service printing for neighbourhood print shops. A customer scans the shop's QR code, uploads files from their phone, chooses copies and colour, and pays with the shop's own payment QR, at the counter or at pickup. Once the shop confirms the payment, the job prints by itself on the shop PC, and the customer's phone shows a pickup code when it's ready.

## Features

- **Customer app** (mobile first, no login): upload PDFs and photos, page ranges, copies, colour and sides, live price, pay by QR / counter / pickup, live status with a pickup slip, optional "ready" push alert.
- **Shop dashboard:** live board (check payment → printing → ready → to collect), payment confirmation, reprints, shop PCs and printer routing (B/W and colour across several PCs), opening hours, prices, payment QR codes, reports with CSV export, staff logins.
- **Admin:** shop sign-ups with approval, suspend and reactivate, plans, logins, activity log, system health, and an overview with orders and revenue per day.
- **Privacy by design:** files go straight from the phone to storage and are deleted after printing, always within 24 hours. Staff see file names and page counts, never contents.

## How it works

```text
Customer phone ──upload (signed URL)──> Cloudflare R2 <──download (signed URL)── Shop PC (print agent)
      │                                                                              │
      └──── REST + live status (SSE) ────> API (NestJS) <──── Socket.IO (outbound) ──┘
                                            │      ▲
Shop dashboard ── REST + Socket.IO ─────────┘      │
                                   PostgreSQL (data, job queue, NOTIFY) <── Worker (pg-boss)
```

- Files never pass through the app servers.
- The shop PC only connects outward, so shops need no port forwarding or static IP.
- Postgres is also the job queue (pg-boss) and the live-update bus (`LISTEN/NOTIFY`); there is no Redis.
- Money is integer paisa everywhere, priced by one shared function used by the API, the worker and the browser.

## Tech stack

| Part | Technology |
| --- | --- |
| Web app | Next.js 15, React 19, Tailwind CSS 4 |
| API | NestJS 11, Socket.IO, server-sent events |
| Worker | pg-boss, sharp, pdf-lib, poppler |
| Data | PostgreSQL (Neon) with Prisma 6, Cloudflare R2 |
| Print agent | .NET 10 Windows tray app, SumatraPDF for silent printing |
| Infrastructure | Docker Compose, nginx or Caddy, GitHub Actions, GHCR |

## Repository layout

```text
apps/
  api/        REST API, customer SSE, dashboard and print-agent sockets, admin endpoints
  web/        Customer app (/s/[slug]), shop dashboard (/dashboard), sign-up, admin (/admin)
  worker/     File checks, page counts, thumbnails, order expiry, nightly cleanup
agent/        Windows print agent (.NET 10): Core, Windows printing, tray app, Cli, tests
packages/
  shared/     Schemas, prices, page ranges, order states, printer routing (unit tested)
  db/         Prisma schema and migrations, R2 storage, maintenance jobs, admin CLI
infra/        Dockerfiles, Compose files, nginx and Caddy configs, backups, deploy script
scripts/      End-to-end tests (API and Brave), fake print agent, local dev helpers
```

## Getting started

**Requirements:** Node 22, npm, Docker, a PostgreSQL database (e.g. Neon) and an S3-compatible bucket (Cloudflare R2).

```bash
cp .env.example .env          # database URLs, R2 keys, JWT_SECRET
```

Run everything in Docker (applies migrations and seeds a demo shop):

```bash
docker compose -f infra/docker-compose.yml up -d --build
```

Or run the apps directly with reload on save:

```bash
npm install
npm run build
set -a; . ./.env; set +a
npm run db:migrate && npm run db:seed
npm run dev:api        # http://localhost:4000
npm run dev:worker
npm run dev:web        # http://localhost:3000 (reads apps/web/.env.local)
```

`apps/web/.env.local`:

```bash
NEXT_PUBLIC_API_URL=http://localhost:4000
NEXT_PUBLIC_DEV_TOOLS=true    # "Simulate print" on the dashboard while no shop PC is connected
```

**Demo logins** (created by the seed, local only):

| Where | URL | Login |
| --- | --- | --- |
| Customer app | `/s/sharma-photocopy` | none |
| Shop dashboard | `/dashboard` | `9800000000` / `print1234` |
| Admin | `/admin` | `admin@example.com` / `admin-print-1234` |

### Bucket settings

Set these once per bucket in the Cloudflare dashboard (R2 → bucket → Settings):

- **CORS:** allow `PUT` and `GET` with the `content-type` header from each web origin (`http://localhost:3000`, then your production domain). Without it, browser uploads fail.
- **Lifecycle:** delete objects under `orders/` one day after upload, as a backstop to the app's own deletion. Don't apply it to the whole bucket: `shops/` holds the shops' payment QR images.

## Testing

```bash
npm test                                      # unit tests (shared package and worker)
node scripts/flow.mjs                         # API: every payment flow
node --env-file=.env scripts/agent-flow.mjs   # print agent: pairing, routing, jams, reprints
node scripts/e2e-browser.mjs                  # Brave: the whole customer and dashboard flow
node --env-file=.env scripts/e2e-admin.mjs    # Brave: sign-up, approval, staff logins, suspension
```

The print agent builds and tests in the .NET SDK container, so no .NET install is needed:

```bash
agent/dev.sh dotnet test                      # agent Core: claiming, outbox, reprints, print queue watching
node scripts/dotnet-agent-check.mjs           # the .NET agent (pretend printers) against a live server
```

Windows-only parts (printers, print queue, SumatraPDF, DPAPI, the tray app) are tested on a Windows runner by `.github/workflows/agent.yml`, which prints real files to a PDF printer and counts the pages.

The end-to-end scripts run against a local stack started with `ENABLE_DEV_ROUTES=true`. They create test data, so never point them at a production database. Set `BROWSER_PATH` to use a Chromium other than Brave, and `HEADED=1` to watch.

## Deployment

Production runs on one Linux server with Docker Compose. Pushes to `main` that change application code run `.github/workflows/deploy.yml`:

1. CI: build with strict TypeScript, unit tests, and a check that the Prisma schema and migrations match.
2. Build `linux/arm64` images (app, web, backup) and push them to GitHub Container Registry.
3. Over SSH, `infra/deploy.sh <sha>` pulls the images, runs migrations, starts the services, checks health over HTTPS and rolls back to the last good version if the checks fail.

On the server, nginx terminates HTTPS and proxies to the web app and API on localhost (`infra/nginx/qrprint.conf`, `infra/docker-compose.nginx.yml`). Servers without a reverse proxy can use the bundled Caddy setup in `infra/docker-compose.prod.yml` instead. A backup container runs `pg_dump` nightly to R2 and keeps 14 days.

The first admin is created on the server, inside the running API container. The temporary password is printed once and must be changed at the first login:

```bash
docker exec qrprint-prod-api-1 node packages/db/dist/admin.js create-admin you@example.com "Your Name"
```

## Print agent releases

Push a tag `agent-vX.Y.Z` to build, test and publish a GitHub Release with `qrprint-agent-X.Y.Z-win-x64.zip`. Shops unzip it and double-click `install.cmd` (per user, no admin rights); updating the same way keeps the pairing. Every push that changes `agent/` also uploads a CI build as a workflow artifact. Pilot builds are unsigned, so Windows shows a SmartScreen prompt; the Microsoft Store version avoids that.

The same build also makes `qrprint-agent-X.Y.Z-win-x64.msix`, the Microsoft Store upload (`agent/tools/package-msix.ps1`, manifest in `agent/msix/`). CI signs a copy with a throwaway certificate, installs it, starts it and removes it; the Store signs the real one. In the Store build, "Start with Windows" is a startup task that shops can also switch off under Settings, Apps, Startup. To publish it:

1. Register a developer account in [Partner Center](https://partner.microsoft.com/dashboard) (free for individuals) and reserve the app name "QR Print Agent".
2. Copy the three values from the app's Product identity page into the repository variables `STORE_IDENTITY_NAME` (Package/Identity/Name), `STORE_PUBLISHER` (Package/Identity/Publisher) and `STORE_PUBLISHER_DISPLAY_NAME`.
3. Push a new `agent-vX.Y.Z` tag and upload the `.msix` from its release to a Store submission. Use `https://print.kushal.eu.cc/privacy` as the privacy policy, and explain `runFullTrust`: a desktop app that prints through the Windows print spooler. Microsoft reviews it in a few days; later versions update on the shops' PCs by themselves.

To regenerate the icons after changing the drawing: `python3 agent/tools/make-icons.py`.

## Status

- [x] Customer app, shop dashboard, payments, reports
- [x] Print routing across PCs and printers
- [x] Sign-up with approval, admin dashboard, staff logins
- [x] Production stack, backups, CI/CD
- [x] Windows print agent: pairing, printing, offline queue, tray app, pilot installer
- [x] Microsoft Store (MSIX) package, tested install in CI
- [x] Photo layouts: passport-photo sheet, two or four on a page
- [x] ID card copy: front and back straightened onto one page, corners found on the phone
- [x] A3 and Legal paper, priced by the shop; ID card copy with a live preview of the printed page
- [x] Mixed colour: chosen (or detected) pages print on the colour printer, the rest B/W
- [ ] Pilot on real shop PCs (Store submission sent, in certification)
- [ ] Nepali translation
- [ ] Payment gateway integrations (Khalti, eSewa, Fonepay)
