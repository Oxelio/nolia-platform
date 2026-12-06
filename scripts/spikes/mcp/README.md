# Work #214 MCP feasibility probe

This standalone probe mounts an experimental MCP route on the real API
composition and runs the OAuth issuer in a separate process. It uses a temporary
TLS identity, loopback PostgreSQL and Redis, and synthetic accounts and client
registrations. The repo's normal API startup and production resource catalog
remain independent of this directory.

## Reproduce

Use a Node version supported by the pinned Inspector CLI, such as Node 26.13.1,
along with the repository's pnpm, npm, Docker Compose, OpenSSL and a Chromium
browser for the Apps test. These commands run from the repository root in
PowerShell. Set the two executable paths to your local installations.

```powershell
pnpm install --frozen-lockfile
pnpm --filter api... build
npm --prefix scripts/spikes/mcp ci --ignore-scripts
npm --prefix scripts/spikes/mcp run typecheck
$env:VITE_API_BASE_URL = '/v1'
pnpm --filter web exec vite build --outDir ../../.env.mcp-pilot/web --emptyOutDir
Remove-Item Env:VITE_API_BASE_URL

$env:MCP_SPIKE_PG_PASSWORD = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
docker compose -f scripts/spikes/mcp/compose.yml up -d --wait
$env:MCP_SPIKE_PG_PORT = ((docker compose -f scripts/spikes/mcp/compose.yml port postgres 5432) -split ':')[-1]
$env:MCP_SPIKE_REDIS_PORT = ((docker compose -f scripts/spikes/mcp/compose.yml port redis 6379) -split ':')[-1]
$env:MCP_SPIKE_OPENSSL = 'C:/Program Files/Git/usr/bin/openssl.exe'
$env:MCP_SPIKE_BROWSER = 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe'

try {
  npm --prefix scripts/spikes/mcp test
} finally {
  docker compose -f scripts/spikes/mcp/compose.yml down --volumes
  Remove-Item Env:MCP_SPIKE_PG_PASSWORD, Env:MCP_SPIKE_PG_PORT, Env:MCP_SPIKE_REDIS_PORT, Env:MCP_SPIKE_OPENSSL, Env:MCP_SPIKE_BROWSER
}
```

If OpenSSL is available on `PATH`, omit `MCP_SPIKE_OPENSSL`. If
`MCP_SPIKE_BROWSER` is unset, Node runs the server and Inspector checks without
the Chromium subtests. Containers are scoped to this Compose project and
bind dynamic ports on loopback. PostgreSQL and Redis use disposable storage.
The probe starts a transient loopback HTTPS endpoint. It uses process-local
certificate trust and cleans up the certificate and Inspector session files.
The [repository validation workflow](../../../.github/workflows/repository-validation.yml)
records native Node and source-mapped Chromium LCOV for SonarCloud. The
spike source remains in analysis and the `.test.mts` files are classified as
tests.

## Evidence boundaries

| Probe                                         | Evidence                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Real runtime journey](feasibility.test.mts)  | Stateless JSON Streamable HTTP, exact protected-resource discovery, public S256 clients, success and denial callback issuer binding, partial consent, later extension, refresh rotation, final per-tool resource and grant checks, independent scopes, synchronous revocation, user isolation and dependency timeout. |
| [Inspector CLI subtest](feasibility.test.mts) | A pinned independent text client negotiates, lists and calls a protected tool using an already-authorized synthetic credential.                                                                                                                                                                                       |
| [Chromium subtest](feasibility.test.mts)      | The SDK host message bridge loads the React Apps resource in a sandboxed iframe. A partial grant yields read-only preferences. A click executes one explicit desired-state change and a text call reads the confirmed state.                                                                                          |
| [Pilot Web subtest](feasibility.test.mts)     | Chromium completes the real first-party sign-in and partial-consent screens. A controlled SDK callback exchanges the code and reads preferences. Public signup is unavailable through the pilot listener.                                                                                                             |

The revised clean-fixture run on 2026-11-29 applied the repository migrations
and passed all four Node test results, including Inspector, Brave Apps, and the
first-party Web sign-in and consent smoke test. The SDK performed discovery,
S256, code exchange and refresh. The write-only diagnostic client authorizes
under a separately seeded policy with an explicit write request. It does not
define the shared pilot's initial-linking metadata. After optional withdrawal, the old token could
still read and was denied write with the operation-specific upgrade hint.
Both LCOV reports passed normalization and source checks. The inherited
dependency review remains part of the activation obligations.

The current regression uses the pinned client transport and OAuth provider
interface with no client scope override. It verifies metadata-only fallback,
HTTP initialization, real browser consent, code exchange, a protected read,
and the authorization request generated from a targeted step-up challenge.

The [pilot guide](pilot.md) provides the isolated HTTPS launcher and manual
scenario matrix. A hosted private ChatGPT run needs authorized reachability
and a configured predefined client. The local probe is independent of the
hosted walkthrough.
The [Technical Design](../../../docs/technical-designs/TD-MCP-001.md#required-human-validation)
records those scenarios and the deferred activation obligations. The spike
admission helper exercises the design seam with IAM's existing authority. It is
not an implementation contract for a new grant store or HTTP authentication
mode.
