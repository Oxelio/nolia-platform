# Setup and runtime

## Prerequisites

- Node.js as pinned in [.nvmrc](../../.nvmrc), or a compatible Node 24 version
  listed in [package.json](../../package.json).
- pnpm as declared by the root `packageManager`.
- Docker Compose >= 2.30 and Linux Engine >= 28 for the integrated HTTPS stack.

From the repository root, install the locked dependencies with
`pnpm install --frozen-lockfile`.

## Start the complete local stack

This candidate implements [installation configuration](installation-configuration.md).
It becomes the effective main workflow only after integration. Existing
installations require the explicit adoption procedure before managed startup.

From a clean source candidate and a shell without managed environment overrides:

```sh
pnpm infra init --dir .nolia/local --project nolia-local --context desktop-linux
pnpm infra up --dir .nolia/local --build
pnpm infra diagnose --dir .nolia/local
```

Choose the actual local Docker context (often `default` on Linux).
The default origin is `https://localhost:5173`, with Swagger at `/docs/` and
Mailpit at `http://localhost:8025`. Issuer and MCP are disabled initially.
Ports, canonical origin, dependency endpoints and mail URLs derive from the
protected installation settings. For port 443 the derived origin is
`https://localhost`. Do not author a separate Web origin or copy application
passwords between environment files.

Initialization persists independent credentials before resource creation.
Managed startup validates existing identities, serializes preparation and checks
HTTPS/runtime readiness. Follow the [Web CA trust procedure](backend-runtime-operations.md#web-certificate-trust)
before enrolling a browser; no command installs trust automatically.
Use [backend operations](backend-runtime-operations.md) for controlled update,
private access, optional MCP and rollback. Source/artifact eligibility limits
continue to apply.

## Debug an isolated application process

```sh
pnpm infra dependencies --dir .nolia/local --build
pnpm infra native api --dir .nolia/local --build --inspect
# Alternatively: native oauth or native worker
```

The native launcher uses only that runtime's projected credentials and loopback
endpoints; the API does not load a stale `.env`. Native OAuth binds loopback.
Stop container application runtimes before native debugging. The launcher holds
the installation lock, keeping managed preparation out while debugging. Restart
after rebuilding a consumed package. Use full Compose for browser journeys;
Vite and standalone Gateway/Protocol executables remain isolated development/test
interfaces, without a new hybrid/private ingress path.

The [configuration guide](installation-configuration.md) covers protected
settings changes, explicit issuer/MCP enrollment, existing-installation adoption,
trusted Docker-only routine operations and recovery. The independent IAM,
manual OAuth and O2 Mailpit fixtures keep their own synthetic inputs and storage.

## Administration

Use the existing API promotion helpers through the installation's native API
projection rather than an independently authored application environment:

```sh
pnpm infra admin email <email> --dir .nolia/local --build
pnpm infra admin id <user-id> --dir .nolia/local
```

These are explicit operator actions; they do not create an account. Destructive
migration/reset commands remain reserved for separately authorized disposable
work. Ordinary restart/stop preserves PostgreSQL, Redis and CA volumes.

## Entry points

- Backend processes start at
  [API main](../../apps/api/src/main.ts), [OAuth main](../../apps/oauth/src/main.ts) and
  [Worker main](../../apps/worker/src/main.ts). Optional MCP processes start at
  [Gateway main](../../apps/mcp-gateway/src/main.ts) and
  [protocol main](../../apps/mcp/src/main.ts).
- Database preparation starts at
  [migrate-up](../../apps/api/src/scripts/migrate-up.ts).
- Web starts at [Web main](../../apps/web/src/main.tsx).
