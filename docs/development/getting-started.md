# Setup and runtime

## Prerequisites

- Node.js as pinned in [.nvmrc](../../.nvmrc), or a compatible Node 24 version
  listed in [package.json](../../package.json).
- pnpm as declared by the root `packageManager`.
- Docker Compose for PostgreSQL, Redis and Mailpit.

From the repository root, install the locked dependencies with
`pnpm install --frozen-lockfile`.

## Start the complete local stack

```bash
docker compose up --build
```

Compose runs the PostgreSQL preparation service before starting the API,
OAuth and Worker. Each backend uses a separate restricted database login
and checks schema, published policy and privileges before starting.
See the [backend operations guide](backend-runtime-operations.md) when
upgrading a database that contains existing data.

The Web runs on `http://localhost:5173`, the API on `http://localhost:3000`,
Swagger UI on `http://localhost:3000/docs` and Mailpit on
`http://localhost:8025`. The Worker has no HTTP listener. The OAuth service
listens on the Compose network, where Web ingress can reach it. The default
stack starts with delegated authorization disabled. See the
[backend operations guide](backend-runtime-operations.md#oauth-configuration-and-rotation)
for the HTTPS configuration.

## Run the application processes locally

1. Copy each example to `.env` in the same directory for the
   [API](../../apps/api/.env.example), [OAuth](../../apps/oauth/.env.example)
   and [Worker](../../apps/worker/.env.example). Copy the
   [preparation example](../../apps/api/.env.preparation.example) to
   `.env.preparation` in the API directory. The database and login values
   match the local Compose fixture. Use deployment-managed values outside
   local development.
2. Run `docker compose up -d --wait postgres redis mailpit`.
3. Run `pnpm build`, then `pnpm migrate:up` from the repository root.
4. Run `pnpm dev:api`, `pnpm dev:oauth`, `pnpm dev:worker` and `pnpm dev:web`
   in separate terminals. Restart the affected process after rebuilding a
   workspace library consumed from its compiled exports.

Stop the corresponding Compose application services before running their
local equivalents. Keep the PostgreSQL, Redis and Mailpit services
available to the processes that use them.

The API owns the Web origin, cookie/proxy settings and direct IAM mail URLs.
API, OAuth and MCP Gateway share the public issuer and resource declarations
where enabled. Supply access-token keys to OAuth and Gateway. Keep
issuer-private configuration in OAuth. For Gateway and protocol hosting,
follow the [backend operations configuration](backend-runtime-operations.md).
Use the Compose `mcp` profile with the workload certificates and fixed network
addresses from that guide. The `pnpm dev:mcp-gateway` and `pnpm dev:mcp` commands
start the two source executables with their corresponding environment files.
Supply a random `SECURITY_ENCRYPTION_KEY`
of at least 32 characters. Rotating that key requires a controlled migration
of existing MFA secrets. The web client defaults to
`http://localhost:3000/v1`. Set `VITE_API_BASE_URL` to override it.

The Worker's `WORKER_NOTIFICATION_CHANNELS` includes `email` and may include
`slack` and `sms` with their corresponding webhook URLs. Its SMTP settings
configure delivery for existing Notifications. The preparation command
reads only PostgreSQL settings and login credentials from its own file or
environment.

## Administration

```bash
pnpm --filter api promote:admin <email>
pnpm --filter api promote:admin:id <user-id>
```

The migration reset command recreates the schema and is reserved for
disposable databases. Coordinated deployment uses the preparation command
and preserves existing policy, queue and account state. See
[backend operations](backend-runtime-operations.md) for rollback.

## Entry points

- Backend processes start at
  [API main](../../apps/api/src/main.ts), [OAuth main](../../apps/oauth/src/main.ts) and
  [Worker main](../../apps/worker/src/main.ts). Optional MCP processes start at
  [Gateway main](../../apps/mcp-gateway/src/main.ts) and
  [protocol main](../../apps/mcp/src/main.ts).
- Database preparation starts at
  [migrate-up](../../apps/api/src/scripts/migrate-up.ts).
- Web starts at [Web main](../../apps/web/src/main.tsx).
