# Disposable browser fixture

Run from the repository root in a clean, trusted candidate checkout. This
runner targets non-root Linux, a local Docker Engine on its default socket,
system-wide Compose with `!override` / `!reset`, isolated bridge gateway mode,
NSS `certutil`, and sandbox-capable Chromium. Do not mount Docker credentials,
set a remote context, pass an origin, or reuse a development stack. No native
Windows or Docker Desktop rehearsal is implied. Use a disposable Linux host
without other users, credentials or sensitive files.

```sh
pnpm install --frozen-lockfile
pnpm --filter @architecture/browser-e2e exec playwright install chromium
pnpm test:e2e:runner
node tests/e2e/run.ts fixture
```

The last command alone builds and probes the real fixture, including browser
trust. It is not journey evidence. It requires public dependency downloads
for the normal release builds. The running services have no published ports
or external network. The only listener for the product is an ephemeral IPv4
loopback tunnel to Caddy; it passes TLS bytes unchanged. The runner imports
that project's Caddy root only in a temporary home. It verifies the expected
authority and wrong-port rejection, a supported synthetic IAM registration,
Mailpit verification and session notification, and a Secure HttpOnly cookie.
The OAuth process runs in its normal disabled-issuer mode. MCP stays off.

- `pnpm test:e2e` and `pnpm test:e2e:headed` run Chromium. Missing journeys
  or evidence groups fail; the fixture smoke does not substitute for them.
- `pnpm test:e2e:ui` opens local UI mode; `pnpm test:e2e:codegen` opens
  Playwright Inspector (select Record, then Resume to finish). A graphical
  display is required. Never upload local diagnostics or recorded credentials.
- `pnpm test:e2e:matrix` also needs Firefox and WebKit installed through the
  same pinned CLI. Engine trust may differ; a certificate error is a failure,
  not permission to disable validation. `pnpm test:e2e:report` reads only
  the minimized local summary. Interactive sessions do not generate evidence.

Use `newMailbox()` per account and `waitForMail(address, subject)` from
`mailbox.ts` inside the runner. Messages stay on the private network and in
memory; never log, attach or persist returned text. Use fresh browser contexts
and assert the origin and route before following any synthetic link.

## Interruption and recovery

Build and service setup share a ten-minute budget. The outer deadline is
27 minutes, with a separate 90-second Docker cleanup budget. SIGINT / SIGTERM
stop the active run; teardown failure also fails the command. Test an
interruption separately while setup and the runner are active and verify the
inventory below is empty after each, including after a failed run.

If the host is killed, recover **only** the exact generated project identifier
from that run's output (`nolia-e2e-` followed by 24 lowercase hex characters).
First confirm the runner has stopped, then inspect without dumping secrets:

```sh
# Set P to that exact identifier, never a prefix.
docker ps -a --filter "label=com.docker.compose.project=$P" --format '{{.ID}} {{.Names}} {{.Label "nolia.e2e"}}'
docker network ls --filter "label=com.docker.compose.project=$P" --format '{{.ID}} {{.Name}} {{.Label "nolia.e2e"}}'
docker image ls --filter "label=nolia.e2e=$P" --format '{{.Repository}}:{{.Tag}}'
docker volume ls --filter "label=com.docker.compose.project=$P"
```

Match both labels and the exact names. Expect only the eight services in
`compose.yml`, the project's default and web-ingress networks, no volumes,
and `architecture-web-{api,oauth,worker,web}` images tagged with that exact
identifier. Stop on any mismatch. Remove only verified container IDs with
`docker rm -f`, then verified network IDs with `docker network rm`, then
the exact tagged references with `docker image rm`. Recheck all lists.
Remove only the matching run's private temporary directory after verifying
its path, owner and suffix. Never prune Docker or remove shared build caches.
