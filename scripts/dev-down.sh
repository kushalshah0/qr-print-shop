#!/usr/bin/env bash
# Stop what scripts/dev-up.sh started.
for name in api worker web; do
  f=/tmp/qrp/$name.pid
  [ -f "$f" ] && { pkill -P "$(cat "$f")" 2>/dev/null; kill "$(cat "$f")" 2>/dev/null; rm -f "$f"; }
done
echo stopped
