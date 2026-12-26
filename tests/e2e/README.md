# Disposable browser fixture

Run from the repository root in a clean, trusted candidate checkout. This
runner targets non-root Linux, a local Docker Engine on its default socket,
system-wide Compose with `!override` / `!reset`, isolated bridge gateway mode,
NSS `certutil`, and sandbox-capable Chromium. Fixture launches also require
Python 3.9+ (standard library only), Linux child subreaper support and readable
`/proc/self/task/<pid>/children`. These are checked before any Docker action.
The fixture does not change application images or required CI checks. Do not mount Docker credentials,
set a remote context, pass an origin, or reuse a development stack. No native
Windows or Docker Desktop rehearsal is implied. Use a disposable Linux host
without other users, credentials or sensitive files.

```sh
pnpm install --frozen-lockfile
pnpm --filter @architecture/browser-e2e exec playwright install chromium
pnpm test:e2e:runner
python3 -I -B tests/e2e/supervisor.test.py -v
node tests/e2e/run.ts fixture
```

The offline tests use a synthetic merged model and synthetic children. On a
minimal kernel the supervisor test explicitly substitutes only its own known
test PIDs for the missing child list; this does not qualify procfs enumeration.
The fixture itself has no such fallback.

The last command alone builds and probes the real fixture, including browser
trust. It is not journey evidence. It requires public dependency downloads
for the normal release builds. The running services have no published ports
or external network. The only listener for the product is an ephemeral IPv4
loopback tunnel to Caddy; it passes TLS bytes unchanged. The runner imports
that project's Caddy root only in a temporary home. It verifies the expected
authority and wrong-port rejection, a supported synthetic IAM registration,
Mailpit verification and session notification, and a Secure HttpOnly cookie.
On the public password-policy path, expect 200 via Caddy and 403 on a plain
request by the private worker directly to the API. This tests the direct
request as a whole; it does not isolate individual forwarding checks.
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

## Critical journeys

`pnpm test:e2e` builds one fresh fixture. Run it again for an independent
rehearsal. The runner projects disposable, restricted service files using
the installation contract under the private run directory, checks the
effective model, and removes these files before launching the browser.
No persistent installation or credentials are loaded. The scenarios use
separate contexts, synthetic mailboxes and the public English UI. They
observe HTTPS responses and make fresh same-origin requests for protected
access. Never paste recovery URLs, session identifiers or enrollment data
into reports. Keep only the runner's evidence-group summary.

See [TD-E2E-001 §5](../../docs/technical-designs/TD-E2E-001.md) for the group
definitions. The following references identify test oracles, not new policy:

- 01–03: [email verification](../../docs/specifications/SF-EMAIL-VERIFICATION-001.md),
  registration, inert fragment, intentional confirmation and single use.
- 04–08 and 15: effective SignInPage, ProfilePage and IAM sign-in, sign-out,
  current-user and session routes. Check each actor's own session list and
  continued access independently; do not infer server denial from navigation.
  For 08, wait for the targeted session deletion and profile confirmation.
  For 15, change one account’s email preference via NotificationsPage and
  check fresh preference responses and checkbox states for both accounts.
- 09–11: [MFA](../../docs/specifications/SF-MFA-001.md), enrollment, other
  session invalidation, second-factor challenge and single-use backup code.
  The authenticator waits for a new time step within the scenario budget.
- 12–14: [account recovery](../../docs/specifications/SF-ACCOUNT-RECOVERY-001.md),
  the same generic 202 JSON envelope and UI feedback for both request cases,
  reset, invalidation of two active sessions and
  rejection of consumed links. The recovery token uses a query, not a fragment.

Only a completed product run demonstrates the exercised behavior. Discovery,
runner tests, the HTTPS probe and interruption checks are not journey evidence.
The [informational CI pilot](../../docs/development/continuous-integration.md#informational-chromium-pilot)
uses the same headless runner with `CI=true`, publishes only minimized output
and does not persist the local report. Metadata-only runs do not execute the
pilot. A failure remains visible without changing the existing required jobs.
On an MFA or account-isolation failure, a `checkpoint` line identifies the
last phase entered, not the failed assertion or a passed evidence group. It
appears once per failed or timed-out case that reached a marked phase, not
once per group. Only fixed
phase names are published; test errors, step arguments and user data are not.
`preferences-redirect-signin` means the main frame navigated to the exact local
sign-in path while waiting for the preferences response. No URL is emitted.
For the first MFA backup-code attempt, separate checkpoints identify sign-out,
challenge, form input, verification, profile navigation and the session read.
An unexpected verification response reports only its fixed category (denied,
limited, server error or unexpected), never its body or request data.

Inside that first sign-out, `mfa-backup` precedes the click and response;
`mfa-signout-http-unexpected` means the POST did not return 204.
`mfa-signout-navigation` waits for sign-in after the 204;
`mfa-signout-session-read` starts a fresh protected GET after that URL through
the same browser context's request client. This keeps the actor's cookie state
without depending on the outgoing page document. A 2xx response reports
`mfa-signout-session-accepted`; any other HTTP response that does not match the
signed-out contract (401, expected error code, no data) reports
`mfa-signout-session-mismatch`. The probe does not follow redirects or retry.

## Interruption and recovery

Build and service setup share a ten-minute budget. The outer deadline is
27 minutes, with a separate 90-second Docker cleanup budget. SIGINT / SIGTERM
stop the active run. A separate supervisor adopts orphaned browser processes
even across sessions. It gives children two seconds to stop gracefully before
escalating, with five seconds total for reaping and an eight-second outer
shutdown bound. No private profile is removed without confirmed exit of
the supervised tree. If confirmation is missing, verify no processes from
that run remain before manual recovery, or discard the disposable host.

Cleanup removes verified resources individually, leaves unknown resources
untouched and fails the run on leftovers or a failed removal. Test an
interruption separately while setup and the runner are active and verify the
inventory below is empty after each, including after a failed run.

For a repeatable **browser-phase** interruption, first run the offline
checks. Then use the full, independently verified candidate commit from the
PR on the disposable host (not a branch name or a SHA inferred from the
current checkout):

```sh
python3 -I -B tests/e2e/interrupt.test.py -v
python3 -I -B tests/e2e/interrupt.py "$EXPECTED_SHA"
```

The rehearsal checks the clean checkout before and after the run. It
creates a fresh fixture and waits for a sandboxed Chromium page to confirm
HTTPS 200 on that fixture's origin. It sends SIGINT only to its own fixture
child, not to the terminal or other browsers. Do not press Ctrl+C yourself.
A pass requires the interrupted exit, supervisor drain within eight seconds,
profile removal and fixture exit within 98 seconds, then an empty scoped
Docker inventory. An inconclusive run is not a pass. This does not cover
setup interruption or any product journey. Retain only the minimized result.

If the host is killed, recover **only** the exact generated project identifier
from that run's output (`nolia-e2e-` followed by 24 lowercase hex characters).
First confirm the runner has stopped, then inspect without dumping secrets:

```sh
# Set P to that exact identifier, never a prefix.
docker ps -a --filter "label=com.docker.compose.project=$P" --format '{{.ID}} {{.Names}} {{.Label "com.docker.compose.service"}} {{.Label "nolia.e2e"}}'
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

- E2E-16: a signed-in person copies a common profile into a private draft, activates it, explicitly loads the catalogue and confirms the fifth configuration in the existing router. The original task stays in the browser. Archiving removes the profile from the next load.
