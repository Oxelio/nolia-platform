# Setup and runtime

## Prerequisites

- Node.js as pinned in [.nvmrc](../../.nvmrc), or a compatible Node 24 version
  listed in [package.json](../../package.json).
- pnpm as declared by the root `packageManager`.
- Docker Compose for the integrated HTTPS development stack.

From the repository root, install the locked dependencies with
`pnpm install --frozen-lockfile`.

## Start the complete local stack

```sh
docker compose up -d --build
docker compose cp web:/data/caddy/pki/authorities/local/root.crt ./nolia-web-root.crt
curl --cacert ./nolia-web-root.crt https://localhost:5173/
```

Compose runs the PostgreSQL preparation service before starting the API,
OAuth and Worker. Each backend uses a separate restricted database login
and checks schema, published policy and privileges before starting.
See the [backend operations guide](backend-runtime-operations.md) when
upgrading a database that contains existing data.

Web serves `https://localhost:5173` on loopback. Use
`https://localhost:5173/docs/` for Swagger UI and the same origin for API
requests. Follow the [Web CA trust procedure](backend-runtime-operations.md#web-certificate-trust)
before installing the root on a browser device. Mailpit remains available
at `http://localhost:8025`. The default stack leaves delegated authorization,
MCP and the Cloudflare connector disabled.

Set `NOLIA_WEB_PORT` to change the loopback HTTPS port. If you also set
`NOLIA_WEB_ORIGIN`, it must match the published origin exactly. For port 443,
set both `NOLIA_WEB_PORT=443` and `NOLIA_WEB_ORIGIN=https://localhost`.
The canonical HTTPS origin omits the default port. Rebuild and recreate an affected service with
`docker compose up -d --build <service>`.

## Debug an isolated application process

1. Copy each example to `.env` in the same directory for the
   [API](../../apps/api/.env.example), [OAuth](../../apps/oauth/.env.example)
   and [Worker](../../apps/worker/.env.example). Copy the
   [preparation example](../../apps/api/.env.preparation.example) to
   `.env.preparation` in the API directory. The database and login values
   match the local Compose fixture. Use deployment-managed values outside
   local development.
2. Run `docker compose up -d --wait postgres redis mailpit`.
3. Run `pnpm build`, then `pnpm migrate:up` from the repository root.
4. Run the relevant `pnpm dev:api`, `pnpm dev:oauth`, or `pnpm dev:worker`
   command. Restart the process after rebuilding a workspace library consumed
   from its compiled exports. Use the complete HTTPS Compose stack for browser
   journeys.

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
of existing MFA secrets.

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
