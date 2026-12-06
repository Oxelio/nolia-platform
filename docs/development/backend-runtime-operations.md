# Backend runtime operations

Use this procedure for the coordinated API, OAuth, Worker and Web release.
The [Worker design](../technical-designs/TD-WORKER-001.md) and
[OAuth design](../technical-designs/TD-OAUTH-001.md) own their respective
processing, isolation and operational requirements.

## Preparation and runtime configuration

Pin the API, OAuth, Worker and Web images to the same source candidate. Reuse the
API image for its one-shot `dist/scripts/migrate-up.mjs` preparation command.
Serialize preparation and operator migration commands for the same database.
Use the existing database owner for an existing volume and keep the volume
in place.

The preparation environment contains database host, port and name, the
preparation login, and the `API_DATABASE_*`, `OAUTH_DATABASE_*` and
`WORKER_DATABASE_*` user/password pairs. Each running service receives its own
restricted credentials. In local Compose, `NOLIA_OAUTH_DATABASE_PASSWORD`
supplies the same OAuth login password to preparation and OAuth. The
[runtime access inventory](../../packages/shared/postgres-runtime/src/runtime-access.ts)
defines the exact grants. OAuth has `UPDATE` on `iam_users.updated_at` to
permit PostgreSQL's account row lock. Its other account capabilities are
narrow reads for eligibility, session version and consent display. OAuth can
finalize an IAM grant and append Outbox facts. The API reads access tokens and
family lineage, with private protocol state accessible only to OAuth.

Supply secret values through the deployment environment and keep them out of
terminal transcripts and logs. Runtime passwords must pass SASLprep and be
distinct after normalization.
Preparation sends salted SCRAM-SHA-256 verifiers to PostgreSQL. Protect any
database logs that capture preparation statements as credential material.

Implementation uses an API pool of up to ten connections, OAuth and Worker
pools of up to four connections per process, and a preparation pool of one. Preparation
checks the runtime logins sequentially after closing its owner pool. Include
reserved and operator connections in the deployment database capacity.
Validate timing and capacity with representative data before increasing the
replica count.

## OAuth configuration and rotation

Set `DELEGATED_OAUTH_ISSUER` to the canonical public HTTPS origin.
API and OAuth receive `DELEGATED_OAUTH_ACCESS_TOKEN_KEYS` as the same JSON
array of canonical base64url-encoded 32-byte keys. When enabled, both receive
the same `MCP_CONFIG` with the issuer origin and `/mcp` as its `resource`.
Set its `trustedProxyAddress` to the actual last-hop address seen by the API.
Only OAuth receives `DELEGATED_OAUTH_CONFIG`, a private JSON object containing
`artifactKeys`, `bindingKeys`, `cookieKeys` and the private ES256 `jwks`.
The issuer origin is supplied separately. OAuth uses `OAUTH_REDIS_HOST` and
`OAUTH_REDIS_PORT` for read-only first-party session resolution.

Each symmetric ring has an active key and optionally one previous key. Writes
use the first key and reads recognize both. Give API and OAuth replicas
`[old, new]` before switching issuer writes to `[new, old]`, then align the API
order. Quiesce affected processes if configuration cannot be rolled out in
that order. Use the same reader-first sequence within the issuer fleet for
private rings. Keep the previous
key until its live artifacts have expired or an authorized transition has
invalidated them. Keep all ring keys distinct.

Web ingress must preserve the issuer's external host and HTTPS scheme. The
local Compose stack can terminate TLS at Web with `NOLIA_TRUST_PROXY=true`,
`NOLIA_COOKIE_SECURE=true` and `NOLIA_WEB_ORIGIN` for a controlled HTTPS
configuration. Mount a read-only Nginx snippet at `/etc/nginx/tls.d/*.conf`
and the matching certificate and key. Configure it to listen on container port
8443 and publish that port in a Compose override. Compose leaves the OAuth
service on the internal network at port 3001. Route the first-party API and
MCP through the existing Web ingress.

## Coordinated cutover

1. Record image and configuration versions, the migration inventory, the
   published IAM policy revision and aggregate queue, IAM business and OAuth
   protocol counts. Keep credentials, destinations and payloads out of the
   record. Verify the Worker provider configuration and enabled channels.
2. Stop the old issuer and all affected application runtimes, quiesce writes
   and hold external deployment automation. Before an authorized populated
   OAuth transition, take and verify a protected recoverable snapshot. Keep
   database volumes and durable queue state intact.
3. Run preparation and check its exit result. It verifies all three runtime
   logins using real connections after migration, IAM bootstrap and grant
   reconciliation. Standard preparation refuses migration 015 when it finds
   populated legacy OAuth protocol state. Investigate the result and obtain
   explicit scope authorization before opting in.
4. Verify the business, first-party session, Audit and Outbox state is
   preserved. An authorized reset removes the old protocol credentials,
   families and pending interactions. Clients must authorize again with
   explicit consent. Check old-token rejection and fresh code exchange.
5. Start OAuth, API and Worker with their release-specific credentials. Check
   the public issuer and discovery, first-party login/consent, token exchange
   and refresh, existing-token MCP admission and Worker settlement. Verify
   independent restarts behind Web ingress before handing over traffic.

For fresh or empty protocol state, these local Compose commands stage
preparation and startup after quiescence:

```bash
docker compose build api oauth worker web
docker compose up -d --wait postgres redis mailpit
docker compose up --force-recreate --no-deps --exit-code-from migrate migrate
docker compose up -d --no-deps worker oauth api web
```

For the authorized non-production reset rehearsal on populated disposable
state, use this one-off preparation command in place of the ordinary migration
command above. Keep the flag out of persistent service configuration.

```bash
docker compose run --rm -e OAUTH_ALLOW_PROTOCOL_RESET=true migrate
```

Run all commands under the same Compose project and release configuration.

## OAuth and ingress recovery

OAuth checks PostgreSQL schema, identity, privileges and published policy
before it registers issuer routes. It polls protocol expiry every 60 seconds.
The protocol request budget is six seconds, with a transaction cap of four
seconds and a first-party session-read cap of two seconds.
On shutdown it stops polling and accepting HTTP work, waits for in-flight
work and closes Redis and PostgreSQL within its 15-second supervisor budget.
Inspect the `oauth.startup_failed` prerequisite or redacted maintenance and
shutdown diagnostics when the runtime fails.

When API is down, token exchange and refresh remain available to clients with
valid credentials. First-party sign-in and new consent may need API and
Redis. When OAuth is down, API can admit existing MCP access tokens and serve
its first-party routes. Web can keep serving its static application and
reconnect to a restarted backend. A PostgreSQL outage cannot yield a newly
issued credential or an authorized resource operation. Check the ingress
path and runtime-specific readiness after each restart.

## Progress and incident recovery

Inspect the Worker process and its structured `worker.heartbeat` and
`worker.progress` events. Use `docker compose ps worker` and
`docker compose logs --since 5m worker` for the local Compose profile.
Compare actual publication, send and withholding counts with due work,
expired claims and oldest outstanding ages. A polled iteration may finish
after recording a retry. Count `worker.attempt_failed` per loop across Worker
replicas. Each event represents a failed attempt accepted at fenced
finalization, including an exhausted attempt. The `awaitingRetry` gauge counts
rows in retry backoff or due for retry. `recordedAttempts` sums attempts on
retained rows, including successful attempts. Observe unresolved eligibility
checks, expired claims and any increase in dead letters separately.

Run the following check from the active Compose project under local
supervision. It exits unsuccessfully if the Worker service is absent, any
replica is stopped, or any running replica has emitted no heartbeat in its
current run in the last 90 seconds.

```bash
(
  set -e -o pipefail
  ids=$(docker compose ps -aq worker)
  test -n "$ids"
  for id in $ids; do
    state=$(docker inspect --format '{{.State.Running}} {{.State.StartedAt}}' "$id")
    read -r running started <<< "$state"
    test "$running" = true
    docker logs --since 90s --timestamps "$id" 2>&1 |
      awk -v started="$started" '
        $1 >= started && $2 ~ /^\{"event":"worker\.heartbeat"/ { found = 1 }
        END { exit !found }
      '
  done
)
```

Alert on a missing heartbeat for 90 seconds, no completed processing
iteration for five minutes while due work exists, actionable or repeatedly
retried work older than five minutes without resolution, or no successful
Audit purge for two hours. Check provider or database errors using the
release configuration and minimised diagnostics. Redis availability affects
interactive API and OAuth flows. Worker progress uses PostgreSQL.

Stop via the process supervisor so the Worker can stop accepting claims and
settle active work. The Worker has 60 seconds for drain and cleanup and the
Compose container grants 75 seconds before forced termination. A provider
handoff interrupted by termination can have an unknown outcome. Allow
lease recovery and its existing attempt budget to govern subsequent work.

## Rollback decision

Migration 015 changes the migration inventory and credential representation.
The previous images require their previous PostgreSQL schema and grants.
While writes remain quiesced before activation, recover only by restoring the
protected pre-cutover snapshot and its coherent image, key and role set.
Confirm the restored issuer and Worker own their respective paths before
restoring traffic.

After activation or new writes, preserve live IAM state, Outbox facts and
provider outcomes and repair forward. A snapshot restore could discard new
business data or resurrect invalidated credentials. Keep uncertain deliveries
under the existing lease and attempt policy. Record both candidate identities,
relevant aggregate counts, commands and observed results during rehearsal.
