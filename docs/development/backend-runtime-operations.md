# Backend runtime operations

Use this procedure for the coordinated API, OAuth, Worker, Web, MCP Gateway
and MCP protocol release.
The [Worker design](../technical-designs/TD-WORKER-001.md) and
[OAuth design](../technical-designs/TD-OAUTH-001.md) and
[MCP runtime design](../technical-designs/TD-MCP-RUNTIME-001.md) own their
respective processing, isolation and operational requirements.

## Preparation and runtime configuration

Pin all six images to the same source candidate. Reuse the
API image for its one-shot `dist/scripts/migrate-up.mjs` preparation command.
Serialize preparation and operator migration commands for the same database.
Use the existing database owner for an existing volume and keep the volume
in place.

The preparation environment contains database host, port and name, the
preparation login, and the `API_DATABASE_*`, `OAUTH_DATABASE_*`,
`WORKER_DATABASE_*` and `MCP_GATEWAY_DATABASE_*` user/password pairs.
Each privileged runtime receives its own restricted credentials. In Compose,
`NOLIA_OAUTH_DATABASE_PASSWORD` and `NOLIA_MCP_GATEWAY_DATABASE_PASSWORD`
each supply matching credentials to preparation and the respective runtime. The
[runtime access inventory](../../packages/shared/postgres-runtime/src/runtime-access.ts)
defines the exact grants. OAuth has `UPDATE` on `iam_users.updated_at` to
permit PostgreSQL's account row lock. Its other account capabilities are
narrow reads for eligibility, session version and consent display. OAuth can
finalize an IAM grant and append Outbox facts. The Gateway reads access tokens
and family lineage and uses narrow grants for account summary, preferences and
Audit acceptance. OAuth owns its private protocol state. The protocol image
has no database identity.

Supply secret values through the deployment environment and keep them out of
terminal transcripts and logs. Runtime passwords must pass SASLprep and be
distinct after normalization.
Preparation sends salted SCRAM-SHA-256 verifiers to PostgreSQL. Protect any
database logs that capture preparation statements as credential material.

The API pool uses up to ten connections. OAuth, Worker and Gateway each use up
to four, for 22 application connections in the single-instance topology.
Preparation uses one connection and
checks the runtime logins sequentially after closing its owner pool. Include
reserved and operator connections in the deployment database capacity.
Validate timing and capacity with representative data before increasing the
replica count.

## OAuth configuration and rotation

Set `DELEGATED_OAUTH_ISSUER` to the canonical public HTTPS origin.
OAuth and Gateway receive `DELEGATED_OAUTH_ACCESS_TOKEN_KEYS` as the same
JSON array of canonical base64url-encoded 32-byte keys. API, OAuth and
Gateway use the same resource-only `MCP_CONFIG`. When enabled, its keys are
`enabled: true` and `resource` with the issuer origin followed by `/mcp`.
When disabled, use `{"enabled":false}` or omit the setting consistently.
Only OAuth receives `DELEGATED_OAUTH_CONFIG`, a private JSON object containing
`artifactKeys`, `bindingKeys`, `cookieKeys` and the private ES256 `jwks`.
The issuer origin is supplied separately. OAuth uses `OAUTH_REDIS_HOST` and
`OAUTH_REDIS_PORT` for read-only first-party session resolution.

Each symmetric ring has an active key and optionally one previous key. Writes
use the first key and reads recognize both. Give Gateway readers
`[old, new]` before switching issuer writes to `[new, old]`, then align the Gateway
order. Quiesce affected processes if configuration cannot be rolled out in
that order. Use the same reader-first sequence within the issuer fleet for
private rings. Keep the previous
key until its live artifacts have expired or an authorized transition has
invalidated them. Keep all ring keys distinct.

Set the issuer to the same canonical HTTPS origin used by Web, API email links
and browser requests. Keep existing issuer state and keys when upgrading a
stack. Changing an active issuer requires a planned migration. API and OAuth
accept forwarded requests from the exact Web address on `web-ingress`.
`NOLIA_WEB_ADDRESS` configures that address, with `172.31.252.2` as the
default. Set `NOLIA_WEB_INGRESS_SUBNET` with it when resolving an IPAM
collision. The separate MCP ingress address and workload identities stay in
effect.

## Web certificate trust

The base Compose stack publishes Caddy HTTPS on loopback. Web's root and key
persist in the project-scoped `web-caddy-data` volume. Use a distinct Compose
project for disposable fixtures. Keep existing database, Redis and Web CA
volumes when updating the stack. The Web CA is separate from the MCP workload CA.
When using loopback port 443, set both `NOLIA_WEB_PORT=443` and
`NOLIA_WEB_ORIGIN=https://localhost` so Web and API receive the canonical
origin without the default port suffix.

Export only the Web root certificate from the intended running project.

```sh
docker compose cp web:/data/caddy/pki/authorities/local/root.crt ./nolia-web-root.crt
openssl x509 -in ./nolia-web-root.crt -noout -fingerprint -sha256
```

Verify the fingerprint against the operator's trusted record before
installing the root on an intended device. A command-line client can use the
exported certificate directly with `curl --cacert ./nolia-web-root.crt`.
On Windows, the operator can import the verified root into their user trust
store with `certutil -user -addstore Root .\nolia-web-root.crt`. Keep normal
chain, hostname and expiry validation enabled. Back up the CA volume through
restricted operator storage. Routine leaf renewal uses the same root. For a CA
replacement, verify the new root and client trust before removing the old root
from each enrolled device. Never export the CA private key to a client.

## Private development access

Use the existing remotely managed `nolia-local` tunnel and the owner-only
WARP/Access policy for `nolia-web.internal` on TCP 443. The private overlay
removes the Web host publication and Swagger. Cloudflared shares only the
dedicated `tunnel-ingress` network with Web. Set
`NOLIA_WEB_ORIGIN=https://nolia-web.internal`. Keep the existing token in
the operator-restricted repository-root `.env` as `CLOUDFLARE_TUNNEL_TOKEN`.
Docker Compose places the value at `/run/secrets/tunnel_token`, owned by root
with mode `0444` in the connector container. Cloudflared reads it through
`--token-file`. The environment-sourced secret requires a writable container
filesystem so Compose can install the file. Cloudflared runs as non-root,
with no Linux capabilities, and has read-only access to the secret. Recreate
the connector to replace the container copy. Keep the token and trust material
out of source, transcripts and CI, and keep the connector out of container
commits or exports.

The [ADR-0017 D26 decision](../architecture/decisions/0017-single-web-ingress-and-private-access.md)
limits the selected connector artifact to the assessed Linux/amd64 build and
the approved private development scope. Cloudflared binds its diagnostics to
`127.0.0.1:20241` inside the connector container. Compose publishes no connector
ports. Verify that diagnostics respond in the connector's network namespace
and cannot be reached from a peer on `tunnel-ingress`. Include remote diagnostic
denial in the separately authorized WARP/Access checks.

Before a cutover, inspect the route binding, WARP enrollment and profile,
Access policy, and Gateway policy order. The eligible client is the approved
owner identity on an approved enrolled device, using the exact private
hostname and TCP 443 with TLS inspection disabled for that destination.
Confirm device eligibility explicitly. An email allow rule alone does not
establish which devices are eligible. The default private-traffic deny setting
is currently disabled. Establish effective denial outside the approved hostname
and port with narrowly scoped controls and origin isolation. Any account-wide
deny change requires separate operator authorization. Configuration inspection
is preparation for the live allow and deny checks.

After isolated candidate validation, obtain approval for the maintenance window
and the exact connector, route and client trust changes. Record the previous
deployment and the corresponding rollback configuration. Stop the former
connector before changing its configuration. Use the same Compose project and
file set for startup, certificate export, restart and stop. Start Web and
validate its certificate and backend topology before starting the connector.
Install only the verified Web root on the approved device, with explicit
authorization for trust-store changes.

```sh
docker compose -f docker-compose.yml -f compose.private.yml up -d --build web api oauth worker mailpit
docker compose -f docker-compose.yml -f compose.private.yml up -d cloudflared
```

With operator authorization, exercise HTTPS from the approved enrolled device
with normal certificate validation. Record actual denial from outside the
approved identity or device scope and for destinations outside the approved
hostname and port. Verify that API, OAuth and MCP workloads have no direct
remote exposure. Use
`docker compose -f docker-compose.yml -f compose.private.yml stop cloudflared`
to verify loss of access, then start the connector and verify access returns.
If qualification fails, stop the replacement connector and restore the previous
validated deployment and matching origin, credentials and authorized routes.
Preserve business data and the active Web and workload CA storage.

After qualification and explicit operator approval, retire remote TCP 8080
and verify it is unreachable through alternate routes. Identify the obsolete
experimental connector, volumes and CA trust entries before removing them.
Handle route removal, device trust removal and CA cleanup as separate authorized
actions. Keep active and rollback resources until their dependencies are cleared.
To rotate the token, use the existing tunnel, update the protected `.env`, and
recreate the connector.

[ADR-0017](../architecture/decisions/0017-single-web-ingress-and-private-access.md)
limits the pinned Caddy artifact to local development, synthetic validation
and the approved owner-only private development environment. The accepted
temporary availability risks GO-2026-6859 and GO-2026-7051 remain open.
[Work #309](https://github.com/Oxelio/nolia-platform/issues/309) tracks
production eligibility and remediation.

## MCP network and workload configuration

The Compose profile `mcp` includes the Gateway and protocol services.
Enable the matching resource declarations and stage workload configuration and
certificates before starting the profile. With the profile omitted, Web, API
and OAuth can run without the MCP services.

For the default Compose IPAM, use the following private addresses and JSON
objects. The JSON can be serialized as one line for each environment setting.

```json
{
  "trustedProxyAddress": "172.31.254.2",
  "publicListen": { "address": "172.31.254.3", "port": 3002 },
  "privateListen": { "address": "172.31.253.2", "port": 3003 },
  "tls": {
    "caFile": "/run/mcp-tls/ca.pem",
    "certFile": "/run/mcp-tls/cert.pem",
    "keyFile": "/run/mcp-tls/key.pem"
  },
  "peer": {
    "identity": "mcp-protocol-1",
    "endpoint": "https://mcp-protocol-1:3004/protocol"
  }
}
```

Set that object as `MCP_GATEWAY_CONFIG`. The public listener must bind its
ingress interface, and the private listener its exchange interface. Align the
trusted proxy address with Web's fixed IP on the ingress network. The
protocol container joins the internal exchange network only. The Gateway
reaches PostgreSQL on its own database network. The two MCP services publish
no host ports. Compose publishes the existing development database, Redis and
Mailpit ports on loopback. Web provides HTTPS access to API routes, and Compose
does not publish the API port directly.

The `MCP_PROTOCOL_CONFIG` object for the same pair is

```json
{
  "issuer": "https://nolia.example.test",
  "listen": { "address": "172.31.253.3", "port": 3004 },
  "tls": {
    "caFile": "/run/mcp-tls/ca.pem",
    "certFile": "/run/mcp-tls/cert.pem",
    "keyFile": "/run/mcp-tls/key.pem"
  },
  "origins": [
    {
      "identity": "mcp-gateway-1",
      "endpoint": "https://mcp-gateway-1:3003/consume"
    }
  ]
}
```

Set the issuer to the same canonical HTTPS origin as OAuth and Gateway.
Reserve non-overlapping subnets via `NOLIA_MCP_INGRESS_SUBNET` and
`NOLIA_MCP_EXCHANGE_SUBNET` if deployment IPAM requires a change. Set the
corresponding `NOLIA_MCP_WEB_IP`, `NOLIA_MCP_GATEWAY_PUBLIC_IP`,
`NOLIA_MCP_GATEWAY_PRIVATE_IP` and `NOLIA_MCP_PROTOCOL_PRIVATE_IP`, and
update the runtime JSON settings together. Use a Docker Engine with isolated
bridge gateway mode for the exchange network. Before admitting production
traffic, verify the protocol container cannot reach PostgreSQL, Redis,
other application listeners, provider interfaces or host administration.

### Workload certificate issuance and rotation

Provision distinct P-256 key pairs and leaf certificates for the two peers.
Their DNS SANs must match the configured identities exactly. Use a private CA.
Keep its signing key in the operator's controlled signing environment.
In that environment, the following commands generate and sign a Gateway leaf.
Run the same sequence for `mcp-protocol-1` with a separate generated key.

```bash
set -eu
umask 077
name=mcp-gateway-1
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
  -noenc -subj "/CN=$name" -keyout "$name-key.pem" -out "$name.csr"
cat > "$name.ext" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=clientAuth,serverAuth
subjectAltName=DNS:$name
EOF
openssl x509 -req -in "$name.csr" -CA workload-ca.pem -CAkey workload-ca-key.pem \
  -set_serial "0x$(openssl rand -hex 16)" -days 90 -extfile "$name.ext" \
  -out "$name-cert.pem"
openssl verify -CAfile workload-ca.pem -verify_hostname "$name" "$name-cert.pem"
```

Stage each workload's `ca.pem`, `cert.pem` and `key.pem` in its own protected
directory, readable by that container's non-root identity. Set
`NOLIA_MCP_GATEWAY_TLS_DIR` and `NOLIA_MCP_PROTOCOL_TLS_DIR` to those
directories. Compose mounts them read-only at `/run/mcp-tls` separately.

Renew at least 30 days before expiry. Check each leaf with
`openssl x509 -in cert.pem -noout -checkend 2592000`. For CA rollover,
deploy bundles containing both trusted CA certificates, drain and recreate
each process using its successor leaf, then verify both directions and retire
the superseded trust anchor. Keep the previous valid coherent configuration
available during the controlled transition. Remove a compromised identity
from allowed peers, stop affected traffic and reissue it. Rotate trust if the
CA signing key is compromised. Capacity and rollout verification use the
actual candidate, including expired and wrong-identity peers, restart,
backpressure and peer outage.

## Coordinated cutover

1. Record image and configuration versions, the migration inventory, the
   published IAM policy revision and aggregate queue, IAM business and OAuth
   protocol counts. Keep credentials, destinations and payloads out of the
   record. Verify the Worker provider configuration and enabled channels.
2. Verify a protected, recoverable snapshot and stage the prior image, key
   and privilege configuration. Provision the Gateway PostgreSQL login and
   both MCP workload certificates. Quiesce affected runtimes and hold
   external deployment automation during privilege and ingress changes.
3. Run preparation and check its exit result. It verifies all four runtime
   logins using real connections after migration, IAM bootstrap and grant
   reconciliation. Preserve the existing schema, live OAuth credentials,
   resource identifier, grants, first-party sessions and pending state in
   the MCP transition.
4. Start the new coherent runtime set. Verify first-party login and
   consent, token exchange and refresh, existing-token MCP admission,
   revocation and Worker settlement. Compare IAM, Audit and Outbox state.
   Verify independent restarts behind Web ingress before restoring traffic.

These local Compose commands stage an enabled MCP deployment after
quiescence and configuration:

```bash
docker compose --profile mcp build api oauth worker web mcp-gateway mcp
docker compose up -d --wait postgres redis mailpit
docker compose up --force-recreate --no-deps --exit-code-from migrate migrate
docker compose --profile mcp up -d --no-deps worker oauth api web mcp-gateway mcp
```

Run all commands under the same Compose project and release configuration.

### Historical OAuth storage migration

Migration 015 is part of the earlier OAuth credential storage change.
Standard preparation refuses the migration on a database with populated
legacy OAuth protocol state. A separately authorized migration rehearsal on
populated disposable legacy state uses the following one-off preparation
command. The reset removes legacy credentials, families and pending
interactions and requires explicit client consent again.

```bash
docker compose run --rm -e OAUTH_ALLOW_PROTOCOL_RESET=true migrate
```

## OAuth, MCP and ingress recovery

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
Redis. The Gateway and protocol process can serve existing MCP credentials
while API and OAuth are stopped, once ingress and PostgreSQL are available.
Web can keep serving its static application and
reconnect to a restarted backend. A PostgreSQL outage cannot yield a newly
issued credential or an authorized resource operation. Check the ingress
path and runtime-specific readiness after each restart.

Gateway requires valid workload configuration, restricted PostgreSQL
preflight and published policy before opening listeners. Check `/live` from
the trusted ingress network for a responding Gateway listener. Gateway
`/ready` returns 200 after startup checks and while accepting exchanges, and
503 when drain starts and the listener can still answer. The protocol runtime
checks the App artifact and workload certificate before listening. Its private
`GET /ready` returns 204 to an authenticated Gateway while accepting requests,
and 503 during drain if the listener can still answer. These local probes do
not poll dependencies, measure available exchange slots or attest a usable
end-to-end service after startup.

For a bounded service check, send an unauthenticated MCP `ping` through Web
with the supported protocol headers. Check PostgreSQL readiness separately
on the private database network during diagnosis. A successful `ping`
exercises Web routing, Gateway and private mTLS without invoking delegated
admission or checking PostgreSQL. A PostgreSQL readiness check only establishes
that the server accepts connections. Gateway's restricted-role schema,
privileges and published policy are verified at startup. Diagnose failed peer
or database checks separately from process restart policy.

Each MCP process has a 15-second supervisor shutdown budget and Compose
allows 20 seconds to stop. Drain external ingress before changing the pair.
Do not replay a failed MCP mutation. Its response can fail after admission or
after a committed change. Verify existing authorization and resulting state
after the replacement. Check Web's DNS refresh and private peer routing.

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

For an MCP-only rollback, stop new MCP traffic and drain the affected
processes. Restore the previous coherent images, routing, configuration,
and compatible PostgreSQL privileges together. The former API image
requires its ordinary token and family read grants and reader key ring for
the intentional rollback window. Reconcile those grants with the prior
preparation image before admitting traffic. Disable login for the retired
Gateway role after its database sessions drain. Re-enable its login explicitly
before a subsequent forward preparation. Preserve existing token,
issuer, IAM and Outbox state and verify admission, renewal, revocation
and Worker progress on the restored release.

The earlier OAuth storage migration has a separate recovery boundary.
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
