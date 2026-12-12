#!/usr/bin/env bash
# Start API, worker and web (production builds) in the background for local testing.
# Logs and PIDs go to /tmp/qrp. Stop with scripts/dev-down.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p /tmp/qrp
set -a; . ./.env; set +a
nohup node apps/api/dist/main.js > /tmp/qrp/api.log 2>&1 & echo $! > /tmp/qrp/api.pid
nohup node apps/worker/dist/main.js > /tmp/qrp/worker.log 2>&1 & echo $! > /tmp/qrp/worker.pid
# exec so the PID is next's own and no shell keeps a caller's pipe (| tail) open.
(cd apps/web && exec nohup node ../../node_modules/next/dist/bin/next start -p 3000 > /tmp/qrp/web.log 2>&1 < /dev/null) & echo $! > /tmp/qrp/web.pid
for i in $(seq 1 60); do
  curl -sf -o /dev/null localhost:4000/api/health && curl -sf -o /dev/null localhost:3000/ && { echo "up: api :4000, web :3000"; exit 0; }
  sleep 1
done
echo "not up after 60 s; see /tmp/qrp/*.log" >&2
exit 1
