#!/bin/sh
set -eu

fail() {
  printf '%s\n' 'Invalid Web ingress mode, hostname, port or canonical HTTPS origin' >&2
  exit 1
}

case "${NOLIA_WEB_MODE:-local}" in
  local)
    port=${NOLIA_WEB_PORT:-5173}
    case "$port" in
      ''|0*|*[!0-9]*) fail ;;
      *) ;;
    esac
    [ "${#port}" -le 5 ] && [ "$port" -le 65535 ] || fail
    NOLIA_WEB_HOST=localhost
    origin=https://localhost
    if [ "$port" != 443 ]; then
      origin="$origin:$port"
    fi
    ;;
  private)
    NOLIA_WEB_HOST=${NOLIA_PRIVATE_HOSTNAME:-}
    [ "${#NOLIA_WEB_HOST}" -le 253 ] || fail
    printf '%s\n' "$NOLIA_WEB_HOST" |
      grep -Eq '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$' || fail
    case "$NOLIA_WEB_HOST" in
      *[!a-z0-9.-]*) fail ;;
      *) ;;
    esac
    [ "${NOLIA_LOCAL_SWAGGER:-false}" = false ] || fail
    origin="https://$NOLIA_WEB_HOST"
    ;;
  *) fail ;;
esac

NOLIA_WEB_ORIGIN=${NOLIA_WEB_ORIGIN:-$origin}
[ "$NOLIA_WEB_ORIGIN" = "$origin" ] || fail
export NOLIA_WEB_HOST NOLIA_WEB_ORIGIN

# Only one validated base64url field is projected. Never expose the process environment.
unset NOLIA_STATIC_ROOT
if [ -n "${NOLIA_MANAGED_DESCRIPTOR:-}" ]; then
  NOLIA_STATIC_ROOT=/config/managed-site
  /usr/local/lib/nolia-project-managed-index "$NOLIA_MANAGED_DESCRIPTOR" /srv/web "$NOLIA_STATIC_ROOT"
  export NOLIA_STATIC_ROOT
fi
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
