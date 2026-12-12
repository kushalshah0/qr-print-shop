# Deploying

One small Linux server runs everything with Docker Compose: Caddy (HTTPS) in front of the web app and the API on one domain, the worker, and a nightly database backup. The database is Neon (or Postgres on the same server) and files live in Cloudflare R2.

```text
phone / dashboard / shop PC ──HTTPS──> Caddy ─┬─ /api/*, /socket.io/* ──> api :4000
                                              └─ everything else ───────> web :3000
worker ── pg-boss jobs (file checks, expiry every minute, cleanup 02:00)
backup ── pg_dump 03:00 ──> R2 backup bucket (14 days)
```

Two ways to run it:

- **Automatic (current production):** GitHub Actions builds the images and deploys them on every push to `main`, behind an nginx that the server already runs. See [9. GitHub Actions pipeline](#9-github-actions-pipeline).
- **By hand:** build on the server with Caddy in front, steps 1–3 below.

## 1. Before the first deploy

1. **Server:** any VM with 1 GB RAM or more, Docker and Docker Compose, ports 80 and 443 open. Put it in the same region as the database: every query crosses the network, and from Nepal to US East each one takes about 270 ms.
2. **Database:** a Neon project in Singapore (`ap-southeast-1`), or Postgres on the server (step 5). Copy its pooled and direct URLs.
3. **R2**, in the Cloudflare dashboard:
   - A production uploads bucket, separate from the dev one. Set its CORS rule with `https://<DOMAIN>` as the origin and the `orders/` lifecycle rule (1 day); see the README, "R2 bucket settings".
   - A backups bucket, e.g. `qr-print-shop-backups`, with a lifecycle rule deleting objects after 15 days.
   - An API token with Object Read & Write on both (or one per bucket; see `BACKUP_S3_*`).
4. **DNS:** an A record for the domain to the server. With Cloudflare's proxy (orange cloud) on, set SSL/TLS to **Full (strict)**; Caddy still gets its own certificate.
5. **Keys:**

   ```bash
   openssl rand -hex 32                                              # JWT_SECRET
   node -e 'console.log(require("web-push").generateVAPIDKeys())'   # VAPID keys (from the repo, after npm install)
   ```

   Keep the VAPID keys once set: changing them breaks alerts customers already asked for.
6. **Error reports (optional):** a Sentry project (platform Node.js); copy its DSN.

## 2. Configure

On the server, in the repo:

```bash
cp .env.example .env.production   # never commit it (.gitignore covers it)
```

Fill in the same variables as `.env` plus the production block at the end of `.env.example`. In particular:

| Variable | Production value |
| --- | --- |
| `DOMAIN` | `print.example.com` |
| `NODE_ENV` | `production` |
| `ENABLE_DEV_ROUTES` | `false` |
| `WEB_ORIGIN`, `WEB_URL` | `https://print.example.com` |
| `S3_BUCKET` | the production uploads bucket |
| `BACKUP_BUCKET` | the backups bucket |
| `VAPID_*`, `SENTRY_DSN` | from step 1 |

`NEXT_PUBLIC_API_URL` is set by the compose file to `https://<DOMAIN>`.

## 3. Start

```bash
docker compose -f infra/docker-compose.prod.yml --env-file .env.production up -d --build
docker compose -f infra/docker-compose.prod.yml --env-file .env.production ps
docker compose -f infra/docker-compose.prod.yml --env-file .env.production logs -f api worker
```

`migrate` applies database migrations and exits; the API waits for it. Production is never seeded. Check `https://<DOMAIN>/api/health` and `https://<DOMAIN>/privacy`.

To update: `git pull`, then the same `up -d --build`. Migrations run first; the API and worker restart after them.

## 4. The first admin, then shops

Production is never seeded, so create the first admin from the server. Its temporary password is printed once; it must be changed at the first login on `https://<DOMAIN>/admin`. Add other admins from **Admins** in the admin pages.

```bash
alias qadmin='docker compose -f infra/docker-compose.prod.yml --env-file .env.production run --rm api node packages/db/dist/admin.js'
qadmin create-admin you@example.com "Your Name"
qadmin reset-admin-password you@example.com      # if you are locked out
```

Shops sign up at `https://<DOMAIN>/signup` and wait for approval under **Shops → Waiting**. Approving starts the 30-day trial. Sign-ups are limited to 3 per 10 minutes per IP (`LIMIT_SIGNUPS_PER_IP`).

A shop can also be created directly, already active (for example while sitting with the owner):

```bash
qadmin create-shop sharma-photocopy "Sharma Photocopy" 98XXXXXXXX "Ram Sharma"
qadmin add-user sharma-photocopy 98YYYYYYYY "Counter staff"     # add --owner for a second owner
qadmin reset-password 98XXXXXXXX
qadmin list
```

CLI passwords are random, printed once and must be changed at the first login; hand them over in person. A new shop starts with the default prices and **closed for orders**. With the owner: log in at `https://<DOMAIN>/dashboard`, check **Settings → Prices**, upload the payment QR under **Settings → Payment**, set opening hours, pair the shop PC (**Add PC**), print the **QR poster**, then switch on **Taking orders**.

## 5. Postgres on the server instead of Neon (optional)

Cheaper once Neon's free compute runs out (the API's LISTEN connection keeps it awake). In `.env.production`:

```bash
POSTGRES_PASSWORD=<openssl rand -hex 16>
DATABASE_URL=postgresql://qrprint:<password>@postgres:5432/qrprint
DIRECT_DATABASE_URL=postgresql://qrprint:<password>@postgres:5432/qrprint
```

and add `--profile local-db` to every `docker compose` command. The data lives in the `pg-data` volume; the nightly backup covers it the same way.

## 6. Backups

The `backup` service dumps the database every night at 03:00 Kathmandu time (`BACKUP_AT`, `BACKUP_TZ`) to `<BACKUP_BUCKET>/db/qrprint-<date>.dump`. It checks that each dump reads back before uploading, and deletes dumps older than `BACKUP_KEEP_DAYS` (14).

```bash
alias qbackup='docker compose -f infra/docker-compose.prod.yml --env-file .env.production run --rm backup'
qbackup now     # one backup now
qbackup list    # what is stored
```

Uploaded files are not backed up: they are deleted within 24 hours by design. Payment QR images (`shops/` in the uploads bucket) are not either; shops can upload them again.

### Restore a backup

Restore into a new, empty database (a new Neon branch or database), check it, then point `DATABASE_URL` and `DIRECT_DATABASE_URL` at it.

```bash
qbackup list
qbackup restore qrprint-20270101-030000.dump "<new database URL>"
```

It refuses a database that already has tables, so it can't overwrite the live one by mistake. Then update the two URLs in `.env.production` and run `up -d` again. Orders that were mid-print when the backup ran show their state at 03:00; the shop's PCs re-sync on reconnect.

## 7. Watching it

- `docker compose ... logs -f api`: slow requests (over 3 s) are logged as `Slow`, with the path.
- With `SENTRY_DSN` set, unexpected errors from the API (5xx), the worker (failed jobs, with the queue name) and the web server (failed page renders) go to Sentry. Reports carry the error, method and path only: no request bodies, cookies, query strings, IPs or file contents. Browser errors are not reported (the browser SDK would push customer pages over the 200 KB budget).
- Health checks restart a stuck API or web container; Caddy waits for the web app to be healthy.
- Logs rotate at 10 MB × 5 files per container.

## 8. Limits to know

- **One API process.** Rate limits, per-shop caps, open-stream counts and the print dispatcher are in memory. Running two API containers needs those moved to Postgres or Redis first.
- **Per-IP limits and mobile networks.** Phones on the same carrier can share one public IP. Order creation is 10 a minute per IP; if pilot shops near a college hit it, raise it in `orders.controller.ts`. The per-shop caps (`LIMIT_*` in `.env.example`) stop a flood spread over many IPs.
- **Cloudflare IP ranges** in `infra/Caddyfile` decide whose `CF-Connecting-IP` header is trusted. Check them against https://www.cloudflare.com/ips/ once a year.

## 9. GitHub Actions pipeline

Production runs on a shared Oracle ARM VM (`129.146.67.185`, US West) whose nginx already owns ports 80 and 443 for other sites. So there is no Caddy there: nginx proxies `print.kushal.eu.cc` to the web app (`127.0.0.1:3200`) and the API (`127.0.0.1:4100`), and certbot handles the certificate.

```text
push to main ──> CI (build, unit tests, schema check) ──> images (linux/arm64) ──> ghcr.io ──> SSH: infra/deploy.sh <sha>
                 .github/workflows/ci.yml                  qrprint-app, -web, -backup              pull, migrate, start, check, or roll back
```

- **`.github/workflows/deploy.yml`** runs on every push to `main` and by hand (Actions → Deploy → Run workflow). One deploy at a time.
- **Images:** `ghcr.io/<owner>/qrprint-app|web|backup`, tagged with the first 12 characters of the commit SHA and `main`. Built on GitHub's ARM runners (`ubuntu-24.04-arm`). If those aren't available to the repository, set the variable `BUILD_RUNNER=ubuntu-latest` and QEMU emulates arm64 (slower).
- **The server never builds.** It holds only `~/qrprint/infra/` (copied by each deploy) and `~/qrprint/.env.production`. The workflow's short-lived token pulls the images through a throwaway Docker config, so no registry password stays on the server.
- **`infra/deploy.sh <tag>`:** pulls, runs migrations, starts `api worker web backup` (`docker-compose.prod.yml` + `docker-compose.nginx.yml`), then checks `/api/health`, `/privacy` and `/admin/login` over HTTPS on the server. If they fail, it starts the last good tag again. It keeps the current and previous images and deletes older ones. **Migrations are not rolled back**, so keep them backwards compatible: add a column in one release, drop the old one in a later release.
- **Roll back by hand:** `ssh vm 'bash ~/qrprint/infra/deploy.sh --rollback'`, or run the Deploy workflow on an older commit.
- **Logs and state:** `cd ~/qrprint && TAG=$(cat .last_good_tag) docker compose --env-file .env.production -f infra/docker-compose.prod.yml -f infra/docker-compose.nginx.yml logs -f api worker`

### One-time setup

**Server** (done on 12 Dec 2026):

1. `~/qrprint/.env.production`: same variables as `.env` plus the production block in `.env.example`, and `IMAGE_PREFIX=ghcr.io/<owner>/qrprint`. Mode 600.
2. nginx site: `infra/nginx/qrprint.conf` copied to `/etc/nginx/sites-available/qrprint.conf`, linked into `sites-enabled`, then `sudo certbot --nginx -d print.kushal.eu.cc --redirect`. Certbot edited the installed copy to add HTTPS, so deploys don't overwrite it; change the server's copy by hand if the routes change.
3. DNS: `A print → 129.146.67.185`, DNS only (grey cloud).
4. R2 bucket CORS: add `https://print.kushal.eu.cc` to `AllowedOrigins`. Lifecycle: `orders/`, delete after 1 day.

**A deploy key for GitHub** (on your machine):

```bash
ssh-keygen -t ed25519 -N "" -C qrprint-github-deploy -f ~/.ssh/qrprint_deploy
ssh-copy-id -i ~/.ssh/qrprint_deploy.pub vm          # or append the .pub to ~/.ssh/authorized_keys on the server
```

**GitHub repository** (Settings → Environments → New environment `production`, then Secrets and variables → Actions):

| Kind | Name | Value |
| --- | --- | --- |
| Variable | `DOMAIN` | `print.kushal.eu.cc` |
| Environment secret | `VM_HOST` | `129.146.67.185` |
| Environment secret | `VM_USER` | `ubuntu` |
| Environment secret | `VM_SSH_KEY` | the contents of `~/.ssh/qrprint_deploy` (private key) |
| Environment secret | `VM_KNOWN_HOSTS` | `ssh-keyscan -t ed25519 129.146.67.185` output (fingerprint `SHA256:EiOPNW5q+C4YdrCQTyj89b23/eX/6HvxVzB5RWuUeFU`) |
| Variable (optional) | `BUILD_RUNNER` | `ubuntu-latest` if ARM runners aren't available |
| Variable (optional) | `DEPLOY_PATH` | default `qrprint` (relative to the SSH user's home) |

With the `gh` CLI: `gh variable set DOMAIN -b print.kushal.eu.cc`, `gh secret set VM_SSH_KEY -e production < ~/.ssh/qrprint_deploy`, and so on. Optionally add yourself as a required reviewer on the `production` environment to approve each deploy.

The first push to `main` creates the `qrprint-*` packages on ghcr.io as private packages linked to the repository; the workflow's token can read them.
