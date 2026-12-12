#!/usr/bin/env bash
# Deploys one image tag on the server (called by .github/workflows/deploy.yml over SSH, or by hand).
#
#   infra/deploy.sh <tag>          e.g. infra/deploy.sh 3f2a9c1   (the commit's short SHA)
#   infra/deploy.sh --rollback     back to the tag before the last good one
#
# Needs: <root>/.env.production (with DOMAIN and IMAGE_PREFIX, e.g. ghcr.io/owner/qrprint), the
# images pullable (the workflow logs in with a short-lived token), nginx in front (infra/nginx).
# Steps: pull -> migrate -> start -> health checks over HTTPS -> remember the tag. If the new
# version doesn't come up healthy, the previous good tag is started again. Migrations are not
# rolled back, so they must stay backwards compatible (add columns; drop them a release later).
set -euo pipefail

root="${QRPRINT_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
env_file="$root/.env.production"
last_good_file="$root/.last_good_tag"
previous_good_file="$root/.previous_good_tag"
compose_files=(-f "$root/infra/docker-compose.prod.yml" -f "$root/infra/docker-compose.nginx.yml")
services=(api worker web backup)

log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
die() { printf '[deploy] %s\n' "$*" >&2; exit 1; }
env_value() { awk -F= -v k="$1" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' "$env_file"; }

[[ -r "$env_file" ]] || die "Missing $env_file (see DEPLOY.md)."
domain="$(env_value DOMAIN)"
export IMAGE_PREFIX="${IMAGE_PREFIX:-$(env_value IMAGE_PREFIX)}"
[[ -n "$domain" ]] || die "DOMAIN is not set in $env_file."
[[ -n "$IMAGE_PREFIX" ]] || die "IMAGE_PREFIX is not set (e.g. ghcr.io/owner/qrprint)."

tag="${1:-}"
if [[ "$tag" == "--rollback" ]]; then
  tag="$(cat "$previous_good_file" 2>/dev/null || true)"
  [[ -n "$tag" ]] || die "No previous good tag to roll back to."
  log "rolling back to $tag"
fi
[[ "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$ ]] || die "Usage: $0 <image-tag> | --rollback"
previous_tag="$(cat "$last_good_file" 2>/dev/null || true)"

compose() { TAG="$1" docker compose --env-file "$env_file" "${compose_files[@]}" "${@:2}"; }

healthy() {
  local path status
  for path in /api/health /privacy /admin/login; do
    status=''
    for _ in $(seq 1 30); do
      status="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 5 \
        --resolve "${domain}:443:127.0.0.1" "https://${domain}${path}" || true)"
      [[ "$status" == 200 ]] && break
      sleep 2
    done
    if [[ "$status" != 200 ]]; then
      log "health check failed: https://${domain}${path} -> HTTP ${status:-no response}"
      return 1
    fi
  done
  log "health checks passed (/api/health, /privacy, /admin/login)"
}

start() {
  compose "$1" up --detach --no-build --no-deps --wait --wait-timeout 180 "${services[@]}"
}

rollback() {
  if [[ -n "$previous_tag" && "$previous_tag" != "$tag" ]]; then
    log "deployment of $tag failed; starting $previous_tag again"
    start "$previous_tag" && healthy || log "rollback to $previous_tag is unhealthy too: check 'docker compose logs'"
  else
    log "deployment of $tag failed and there is no earlier good tag to go back to"
  fi
}

have_images() { docker image inspect "${IMAGE_PREFIX}-app:$1" "${IMAGE_PREFIX}-web:$1" "${IMAGE_PREFIX}-backup:$1" >/dev/null 2>&1; }

log "deploying $tag ($IMAGE_PREFIX-*) to $domain"
if [[ "${1:-}" != "--rollback" ]] || ! have_images "$tag"; then
  compose "$tag" pull --quiet migrate "${services[@]}"
fi
# The version to fall back to must be on the server too (it may have been pruned): fetch it
# now, while registry access is available, rather than discovering it's missing mid-rollback.
if [[ -n "$previous_tag" && "$previous_tag" != "$tag" ]] && ! have_images "$previous_tag"; then
  log "fetching rollback images for $previous_tag"
  compose "$previous_tag" pull --quiet migrate "${services[@]}" || log "could not fetch $previous_tag: rollback unavailable"
fi

log "running database migrations"
compose "$tag" run --rm --no-deps migrate || die "migrations failed; the running version is untouched"

log "starting ${services[*]}"
if ! start "$tag" || ! healthy; then
  rollback
  exit 1
fi

if [[ -n "$previous_tag" && "$previous_tag" != "$tag" ]]; then
  printf '%s\n' "$previous_tag" > "$previous_good_file"
fi
tmp="$(mktemp "$root/.last_good_tag.XXXXXX")"
printf '%s\n' "$tag" > "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$last_good_file"

# Keep the current and previous images; remove older QR Print ones to save disk.
keep="$tag ${previous_tag:-}"
docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E "^${IMAGE_PREFIX}-(app|web|backup):" | while read -r image; do
  [[ " $keep " == *" ${image##*:} "* ]] || docker image rm "$image" >/dev/null 2>&1 || true
done

log "deployment $tag is healthy: https://$domain"
