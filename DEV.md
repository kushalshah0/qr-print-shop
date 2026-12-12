# Running the dev server

Everything runs from the repo root. `.env` (Neon + R2) and `apps/web/.env.local` must exist; see `.env.example`.

| What | URL |
| --- | --- |
| Customer app | http://localhost:3000/s/sharma-photocopy |
| Shop dashboard | http://localhost:3000/dashboard (phone `9800000000`, password `print1234`) |
| API | http://localhost:4000/api/health |

Pick **one** way below. They all use ports 3000 and 4000, so stop one before starting another.

## A. Docker (closest to production)

```bash
docker compose -f infra/docker-compose.yml up -d --build   # start (migrates + seeds first)
docker compose -f infra/docker-compose.yml logs -f api worker
docker compose -f infra/docker-compose.yml down            # stop
```

Rebuild with `--build` after code changes.

## B. Watch mode (for coding: reloads on save)

Three terminals. Load `.env` into each terminal before the command:

```bash
set -a; . ./.env; set +a; npm run dev:api      # terminal 1
set -a; . ./.env; set +a; npm run dev:worker   # terminal 2
npm run dev:web                                # terminal 3
```

First time, or after changing `packages/shared` or `packages/db`:

```bash
npm install
npm run build -w @qrprint/shared -w @qrprint/db
```

After changing `packages/db/prisma/schema.prisma`:

```bash
cd packages/db && set -a; . ../../.env; set +a; npx prisma migrate dev --name <what-changed>
```

## C. Background, production builds (quick check)

```bash
npm run build
scripts/dev-up.sh     # logs in /tmp/qrp/*.log
scripts/dev-down.sh
```

## Check it works

```bash
node scripts/smoke.mjs                 # upload + page count + pricing
node scripts/flow.mjs                  # all payment flows
HEADED=1 node scripts/e2e-browser.mjs  # watch the whole flow in Brave
node --env-file=.env scripts/agent-flow.mjs   # print agent server side, with fake agents (incl. two PCs, printer routing)
HEADED=1 node scripts/e2e-dashboard-pc.mjs    # watch Add PC, a jam, Reprint, Reprint on… and printer roles in Brave
HEADED=1 node scripts/e2e-settings.mjs        # settings, open hours, prices, payment QR, reports + CSV
node --env-file=.env scripts/maintenance-flow.mjs   # order expiry and nightly cleanup
node scripts/push-flow.mjs                    # "ready" alert through a local push service (see below)
node scripts/dev-clean.mjs                    # afterwards: remove test PCs, close leftover orders
npm test                               # unit tests
```

Leave a minute between `agent-flow.mjs` and `e2e-dashboard-pc.mjs`: pairing is limited to 5 a minute.

**Push alerts locally.** `.env` needs `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (see `.env.example`). Browsers only allow push on `https` or `http://localhost`, so test the button on localhost. `push-flow.mjs` needs no browser, but the API must trust its test certificate: the commands are in the script's header (`NODE_EXTRA_CA_CERTS=...` when starting the API).

**Error reports locally.** Set `SENTRY_DSN` and call `curl -X POST localhost:4000/api/dev/crash`.

**Admin.** http://localhost:3000/admin, logging in as `admin@example.com` / `admin-print-1234` (made by the seed; `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` change it). New shops sign up at http://localhost:3000/signup and wait there for approval. Sign-ups are limited to 3 per 10 minutes per IP, so for repeated tests start the API with `LIMIT_SIGNUPS_PER_IP=50` on the command line (`node --env-file=.env scripts/admin-flow.mjs` and `scripts/e2e-admin.mjs` sign up a shop each run).

**Shops from the command line.** `node packages/db/dist/admin.js list` (with `.env` loaded) lists shops, logins and admins; `create-shop`, `add-user`, `reset-password`, `create-admin` and `reset-admin-password` are in [DEPLOY.md](DEPLOY.md).

**Old logins.** Tokens issued before the accounts change have no version and are refused: log in again.

Until the Windows agent exists, orders reach Ready either through the dashboard's **Simulate print** button (shown only while no PC is online) or through the fake agent:

```bash
# Dashboard → Add PC shows a code, then:
node scripts/fake-agent.mjs pair 123456     # saves the device token
node scripts/fake-agent.mjs run             # prints every job; --fail jams the first, --print-ms 5000 slows it
```

## When something's off

| Symptom | Fix |
| --- | --- |
| `EADDRINUSE` on 3000 or 4000 | Another setup is running. Stop it (`docker compose ... down` or `scripts/dev-down.sh`). |
| Files stuck on "Counting pages" | The worker isn't running or hasn't started yet. Check its logs. |
| "The upload stopped" in the browser | The R2 bucket's CORS rule must allow your web origin (see README). |
| `Can't reach database server` on the first start | Neon was asleep. Run the command again. |
| Dashboard says "Reconnecting" | The API is down or restarting. |
| "Tell me when it's ready" missing | Push is off (no VAPID keys), the browser doesn't support it, or notifications were blocked for the site. |
| Shop page says "Opens …" while you test | Opening hours are set: Settings → Opening hours → No schedule. |
| 429 "too many orders" in tests | Per-IP limit (10 a minute): wait a minute. Per-shop caps are in `.env.example` (`LIMIT_*`). |
| Orders wait with a PC online | No online printer takes that colour mode. The PC chip says **Check printers**: set roles. |
| "Simulate print" missing or 404 | Needs `ENABLE_DEV_ROUTES=true` in `.env`, `NEXT_PUBLIC_DEV_TOOLS=true` in `apps/web/.env.local`, and a non-production API. |
