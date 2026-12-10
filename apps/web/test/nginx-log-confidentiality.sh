#!/usr/bin/env bash
# Validate the actual built Web image and all configured Nginx HTTP log sinks.
set -Eeuo pipefail

image="$1"
network="http-log-canary-network-$$"
api="http-log-canary-api-$$"
oauth="http-log-canary-oauth-$$"
replacement="http-log-canary-oauth-replacement-$$"
gateway="http-log-canary-mcp-gateway-$$"
gateway_replacement="http-log-canary-mcp-gateway-replacement-$$"
web="http-log-canary-web-$$"
scratch="$(mktemp -d)"

cleanup() {
  docker rm -f "$web" "$api" "$oauth" "$replacement" "$gateway" "$gateway_replacement" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT
diagnose_failure() {
  local exit_code="$?"
  printf 'Nginx smoke aborted at line %s, exit code %s\n' "${BASH_LINENO[0]}" "$exit_code" >&2
  docker inspect --format '{{.Name}} running={{.State.Running}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' "$api" "$oauth" "$replacement" "$gateway" "$gateway_replacement" "$web" >&2 || true
}
trap diagnose_failure ERR

echo "Nginx smoke: start Web on an isolated network with all upstreams absent"
docker network create "$network" >/dev/null
docker run --detach --name "$web" --network "$network" \
  --publish 127.0.0.1::8080 "$image" >/dev/null

start_mock() {
  local name="$1" alias="$2" config
  config="$(cat)"
  docker run --detach --name "$name" --network "$network" \
    --network-alias "$alias" --entrypoint sh "$image" \
    -c 'printf "%s\n" "$1" > /tmp/mock-nginx.conf; nginx -c /tmp/mock-nginx.conf && exec sleep 3600' \
    sh "$config" >/dev/null
}

start_api() {
  start_mock "$api" api <<'NGINX'
pid /tmp/mock-nginx.pid;
error_log /dev/null crit;
events {}
http {
    access_log off;
    server {
        listen 3000;
        location = /api/health { return 204; }
        location = /v1/iam/me { return 401; }
        location / { return 404; }
    }
}
NGINX
}

start_gateway() {
  local name="$1"
  start_mock "$name" mcp-gateway <<'NGINX'
pid /tmp/mock-nginx.pid;
error_log /dev/null crit;
events {}
http {
    access_log off;
    server {
        listen 3002;
        location = /mcp {
            if ($http_host != "issuer.example.test:8443") { return 412; }
            if ($http_x_forwarded_proto != "http") { return 412; }
            return 204;
        }
        location = /.well-known/oauth-protected-resource/mcp { return 204; }
        location = /consume { return 418; }
        location = /protocol { return 418; }
        location / { return 404; }
    }
}
NGINX
}

start_oauth() {
  local name="$1"
  start_mock "$name" oauth <<'NGINX'
pid /tmp/mock-nginx.pid;
error_log /dev/null crit;
events {}
http {
    access_log off;
    server {
        listen 3001;
        if ($http_host != "issuer.example.test:8443") { return 412; }
        if ($http_x_forwarded_proto != "http") { return 412; }
        location = /.well-known/oauth-authorization-server { return 204; }
        location = /auth { return 204; }
        location ~ ^/auth/[a-zA-Z0-9_-]+$ { return 204; }
        location = /token {
            if ($request_method != POST) { return 405; }
            return 204;
        }
        location ~ ^/oauth/consent/[a-zA-Z0-9_-]+/decision$ { return 204; }
        location / { return 404; }
    }
}
NGINX
}

echo "Nginx smoke: validate config and output sinks"
docker exec "$web" nginx -t >"$scratch/config-test.stdout" 2>"$scratch/config-test.stderr"
docker exec "$web" sh -c \
  'test ! -e /tmp/nginx_access.log && test ! -e /tmp/nginx_error.log'

port="$(docker port "$web" 8080/tcp | head -n1 | awk -F: '{print $NF}')"
base="http://127.0.0.1:$port"
canary="SYNTHETIC_NGINX_CANARY_145"

request_status() {
  local path="$1"
  shift
  curl --silent --path-as-is --max-time 5 --connect-timeout 2 \
    --output /dev/null --write-out '%{http_code}' \
    --header "Host: issuer.example.test:8443" \
    --header "X-Forwarded-Proto: https" \
    --header "Authorization: Bearer $canary" \
    --header "Cookie: session=$canary" "$@" "$base$path" 2>"$scratch/curl.stderr"
}

wait_for_status() {
  local expected="$1" path="$2" deadline=$((SECONDS + 12))
  while (( SECONDS < deadline )); do
    if [[ "$(request_status "$path")" == "$expected" ]]; then
      return 0
    fi
    sleep 0.2
  done
  printf 'Nginx smoke: backend failed to reach HTTP %s\n' "$expected" >&2
  return 1
}

probe_index=0
check() {
  probe_index=$((probe_index + 1))
  printf 'Nginx smoke: probe %s\n' "$probe_index"
  local expected="$1" path="$2" status
  shift 2
  if ! status="$(request_status "$path" "$@")"; then
    printf "Nginx smoke: probe %s connection failed or timed out\n" "$probe_index" >&2
    return 1
  fi
  if [[ "$status" != "$expected" ]]; then
    printf 'Unexpected HTTP status: expected %s, got %s\n' "$expected" "$status" >&2
    exit 1
  fi
}

discovery="/.well-known/oauth-authorization-server"
mcp_metadata="/.well-known/oauth-protected-resource/mcp"
wait_for_status 200 "/"
check 502 "/api/health?token=$canary"
check 502 "$discovery"
start_api
wait_for_status 204 "/api/health"
check 502 "$discovery"
check 502 "/mcp"
check 502 "$mcp_metadata"
check 400 "/mcp" --header "aUtHoRiZaTiOn: Bearer $canary-duplicate" --data '{}'
check 400 "$mcp_metadata" --header "Authorization: Bearer $canary"
start_oauth "$oauth"
wait_for_status 204 "$discovery"
start_gateway "$gateway"
wait_for_status 204 "$mcp_metadata"

echo "Nginx smoke: exercise ordinary and upstream HTTP requests"
check 200 "/verify?token=$canary"
check 200 "/recovery?token=$canary"
check 200 "/cancel-deletion?token=$canary"
check 200 "/unknown/$canary?token=$canary"
# An absent static asset must retain the configured SPA fallback without logging its URL.
check 200 "/assets/missing-$canary.js?token=$canary"
check 204 "/api/health?token=$canary"
# The API status distinguishes this path from the SPA fallback.
check 401 "/v1/iam/me?token=$canary"
check 200 "/oauth/consent/$canary" --dump-header "$scratch/consent.headers"
grep --ignore-case --quiet '^Cache-Control: no-store' "$scratch/consent.headers"
grep --ignore-case --quiet '^Referrer-Policy: no-referrer' "$scratch/consent.headers"
check 204 "$discovery"
check 204 "/auth?state=$canary"
check 204 "/auth/$canary"
check 204 "/oauth/consent/$canary/decision"
check 204 "/oauth/consent/$canary/decision" --data "consent=$canary"
check 204 "/token" --data "code=$canary"
check 200 "/token/$canary"
check 204 "/mcp?token=$canary"
check 204 "$mcp_metadata"
check 200 "/mcp/$canary"
check 200 "/consume"
check 200 "/protocol"
# POST payloads are visible to the proxy but must not enter its access/error logs.
check 204 "/api/health?token=$canary" --data "password=$canary"
check 404 "/api/missing/$canary?token=$canary"

echo "Nginx smoke: isolate upstream outages and recover after DNS replacement"
docker exec "$oauth" sh -c 'kill -TERM "$(cat /tmp/mock-nginx.pid)"'
wait_for_status 502 "$discovery"
check 204 "/mcp"
check 200 "/"
# Create the replacement before removing the old container so it gets a different IP.
start_oauth "$replacement"
docker rm -f "$oauth" >/dev/null
wait_for_status 204 "$discovery"
check 204 "/auth"
docker exec "$api" sh -c 'kill -TERM "$(cat /tmp/mock-nginx.pid)"'
wait_for_status 502 "/api/health?token=$canary"
check 204 "$discovery"
check 204 "$mcp_metadata"
check 200 "/"
docker exec "$gateway" sh -c 'kill -TERM "$(cat /tmp/mock-nginx.pid)"'
wait_for_status 502 "$mcp_metadata"
check 502 "/mcp" --data '{}'
check 204 "$discovery"
start_gateway "$gateway_replacement"
docker rm -f "$gateway" >/dev/null
wait_for_status 204 "$mcp_metadata"
check 204 "/mcp"

echo "Nginx smoke: exercise malformed early-parser requests"
# Raw TCP deliberately reaches Nginx's early HTTP parser rather than curl's parser.
python3 - "$port" "$canary" <<'PY'
import socket
import sys

port = int(sys.argv[1])
token = sys.argv[2]
requests = [
    f"GET /broken-{token} HTTP/1.1\r\nHost: localhost\r\nBad Header\r\n\r\n",
    f"GET /{token}{'X' * 20000} HTTP/1.1\r\nHost: localhost\r\n\r\n",
    f"GET /test HTTP/1.1\r\nHost: localhost\r\nCookie: {token}{'X' * 20000}\r\n\r\n",
    f"{token} /verify?token={token} HTTP/1.1\r\nHost: localhost\r\n\r\n",
]
for request in requests:
    with socket.create_connection(("127.0.0.1", port), timeout=3) as connection:
        connection.sendall(request.encode("ascii"))
        try:
            connection.recv(4096)
        except (ConnectionResetError, TimeoutError):
            pass
PY

echo "Nginx smoke: inspect all Nginx log sinks"
sleep 1
docker logs "$web" >"$scratch/stdout" 2>"$scratch/stderr"
for sink in "$scratch/stdout" "$scratch/stderr" \
  "$scratch/config-test.stdout" "$scratch/config-test.stderr"; do
  if grep --fixed-strings --quiet "$canary" "$sink"; then
    echo "FAIL: synthetic credential reached an Nginx output sink" >&2
    exit 1
  fi
done

python3 - "$scratch/stdout" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf8") as stream:
    records = [json.loads(line) for line in stream if line.lstrip().startswith("{")]
required = {
    "time", "request_id", "group", "method", "status", "duration",
    "upstream_status", "upstream_connect_time", "upstream_response_time",
}
assert len(records) >= 7, "Missing access diagnostics"
assert all(set(record) == required for record in records), "Unexpected access field"
assert all(record["group"] in {"api", "web"} for record in records)
assert all(record["method"] in {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "OTHER"} for record in records)
assert {"204", "404", "502"}.issubset({record["status"] for record in records})
assert all(record["request_id"] and record["duration"] for record in records)
assert any(record["group"] == "api" and record["upstream_status"] == "502" for record in records)
assert any(record["group"] == "api" and record["status"] == "401" and record["upstream_status"] == "401" for record in records), "Missing /v1/ upstream diagnostic"
assert any(record["status"] == "400" and record["upstream_status"] in {"", "-"} for record in records), "Missing early parser rejection"
PY
printf '%s\n' 'PASS: Nginx access/error logs contain no synthetic credential'
