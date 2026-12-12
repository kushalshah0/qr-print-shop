#!/usr/bin/env bash
# Database backups to a separate R2 bucket, kept BACKUP_KEEP_DAYS (default 14) days.
#   backup.sh loop   every night at BACKUP_AT (default 03:00) in BACKUP_TZ (Asia/Kathmandu)
#   backup.sh now    one backup, then exit
#   backup.sh list   show stored backups
#   backup.sh restore <dump name> <database url>   restore into an EMPTY database
# See DEPLOY.md "Backups".
set -euo pipefail

# Dumps go under db/ in this bucket. The uploads bucket works too (its cleanup only touches
# orders/); a separate bucket keeps backups safe from a mistake on the uploads one.
: "${BACKUP_BUCKET:?BACKUP_BUCKET is required (the bucket for db/ dumps)}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
AT="${BACKUP_AT:-03:00}"
export TZ="${BACKUP_TZ:-Asia/Kathmandu}"

# rclone remote "r2" from env, using the backup token (falls back to the app's R2 keys).
export RCLONE_CONFIG_R2_TYPE=s3
export RCLONE_CONFIG_R2_PROVIDER=Cloudflare
export RCLONE_CONFIG_R2_ENDPOINT="${BACKUP_S3_ENDPOINT:-${S3_ENDPOINT:?}}"
export RCLONE_CONFIG_R2_ACCESS_KEY_ID="${BACKUP_S3_ACCESS_KEY_ID:-${S3_ACCESS_KEY_ID:?}}"
export RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="${BACKUP_S3_SECRET_ACCESS_KEY:-${S3_SECRET_ACCESS_KEY:?}}"
export RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
DEST="r2:${BACKUP_BUCKET}/db"

log() { echo "$(date -Is) backup: $*"; }

backup_once() {
  : "${DIRECT_DATABASE_URL:?DIRECT_DATABASE_URL is required}"
  local name
  name="qrprint-$(date +%Y%m%d-%H%M%S).dump"
  log "starting $name"
  local file="/tmp/$name"
  # Custom format is compressed and restores selectively with pg_restore. Dump to a file
  # first, check it reads back, then upload: a broken dump is never stored as good.
  if pg_dump --format=custom --no-owner --no-privileges --file="$file" "$DIRECT_DATABASE_URL" \
    && pg_restore --list "$file" > /dev/null \
    && rclone copyto "$file" "$DEST/$name"; then
    log "stored $name ($(stat -c %s "$file") bytes)"
    rm -f "$file"
  else
    rm -f "$file"
    log "FAILED $name"
    return 1
  fi
  rclone delete --min-age "${KEEP_DAYS}d" "$DEST" && log "removed backups older than ${KEEP_DAYS} days"
}

seconds_until() {
  local now target
  now=$(date +%s)
  target=$(date -d "today $AT" +%s)
  ((target <= now)) && target=$(date -d "tomorrow $AT" +%s)
  echo $((target - now))
}

case "${1:-loop}" in
  now) backup_once ;;
  list) rclone lsl "$DEST" ;;
  restore)
    name="${2:?usage: backup.sh restore <dump name from list> <database url>}"
    target="${3:?usage: backup.sh restore <dump name from list> <database url>}"
    if [ "$(psql -At "$target" -c "select count(*) from information_schema.tables where table_schema = 'public'")" != "0" ]; then
      echo "The target database is not empty. Restore into a new database or Neon branch." >&2
      exit 1
    fi
    rclone copyto "$DEST/$name" "/tmp/$name"
    pg_restore --no-owner --no-privileges --exit-on-error -d "$target" "/tmp/$name"
    rm -f "/tmp/$name"
    log "restored $name; $(psql -At "$target" -c 'select count(*) from orders') orders"
    ;;
  loop)
    log "next backup at $AT $TZ, keeping $KEEP_DAYS days"
    while true; do
      sleep "$(seconds_until)"
      backup_once || log "will retry tomorrow"
    done
    ;;
  *) echo "usage: backup.sh [loop|now|list|restore <name> <url>]" >&2; exit 2 ;;
esac
