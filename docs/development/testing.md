# Tests and verification

## Strategy

Workspace tests are colocated with code and run with Vitest. Root repository
script tests use native Node `node:test` and do not require a transpiler.

- Foundation tests domain primitives.
- IAM core tests entities, value objects, use cases, and its factory.
- Each adapter tests behavior and conversions for its technology.
- The API tests helpers and controllers with non-trivial access or mapping.
- IAM security tests cover policy snapshots, recovery, MFA, configuration administration, export failures, HTTP ownership, and Node cryptographic/archive adapters.
- The web has targeted unit tests. Critical Web/API journeys also have
  [browser end-to-end coverage](#browser-end-to-end-tests).

A use case **MUST** be tested without real infrastructure through port doubles.
An adapter **SHOULD** test technology-specific behavior and invalid data. A
non-trivial HTTP mapping or authorization change **SHOULD** have an API test.

Package production builds exclude colocated tests from their JavaScript and
declaration output. A package's `tsconfig.test.json` includes those tests
without emitting files. `pnpm typecheck:test` runs these package checks.
Root tooling sources and tests are checked together by `pnpm typecheck:scripts`,
which is included in `pnpm typecheck`.

For paginated reads, distribute evidence by responsibility: core tests defaults,
bounds, authorization, and metadata; the adapter tests filters, count, order,
and `limit`/`offset`; the API tests the public envelope; the web tests criterion
serialization. Current Kysely tests use query-builder doubles and do not replace
PostgreSQL plan measurements on representative data.

The API PostgreSQL/Redis security integration tests are opt-in and require both integration URLs. The PostgreSQL preparation and Worker suites require the PostgreSQL URL alone. A skipped run does not validate concurrency or transaction guarantees. SMTP delivery, legal-retention completeness and deployment scheduling still require their own evidence.

The [repository CI](continuous-integration.md) supplies both integration URLs to
disposable services for its primary PR/post-merge suite and release validation.
The Node 24 compatibility job runs unit tests without these services. Successful
primary/release runs therefore provide the existing database-boundary evidence;
skipped local/compatibility runs still do not.

## Browser end-to-end tests

`pnpm test:e2e` runs headless Chromium against a fresh, disposable HTTPS
fixture with synthetic accounts. The [browser fixture guide](../../tests/e2e/README.md)
owns Linux prerequisites, local headed/UI/codegen/report commands and the
optional compatibility matrix. Browser results do not contribute to Vitest
coverage or LCOV. The [CI pilot](continuous-integration.md#informational-chromium-pilot)
runs on full validation candidates without adding a required check.

## Root commands

```bash
pnpm build
pnpm typecheck
pnpm typecheck:test
pnpm lint
pnpm test
pnpm test:coverage
pnpm ci:test
pnpm ci:test:integration
pnpm ci:test:tooling
pnpm format:check
pnpm docs:links
pnpm docs:links:test
```

For a shorter loop:

```bash
pnpm --filter @architecture/iam test
pnpm --filter api test
pnpm --filter web test
```

The core package is named `@architecture/iam`, not
`@architecture/iam-core`.

### Isolated Messaging unit tests

Messaging's Vitest configuration resolves its internal `#...` aliases to `src`,
following the IAM package convention. Its unit tests do not require Messaging's
own `dist` output. Excluding `dist` from test discovery alone does not prevent an
import from loading stale compiled code.

Public imports from other workspace packages still use their compiled exports.
Build those dependencies from the current candidate before an isolated run:

```bash
pnpm --filter '@architecture/messaging^...' build
pnpm --filter @architecture/messaging test
```

Workspace and API integration tests consume public package exports; run
`pnpm build` first so compiled dependencies represent the candidate under
validation. The API test configuration resolves the IAM, Audit and Notifications
persistence public entrypoints to their current sources and includes those
external executable files in coverage. This attributes real PostgreSQL tests to
the adapters they exercise instead of leaving their source coverage at zero.
Pure type-only persistence schemas are excluded from executable coverage.
IAM's internal event alias also resolves to source during unit tests.
Outbox and administrator-only delivery claims count toward their attempt
budgets. For affected-user and mixed-basis deliveries, a claim reserves an
eligibility check. A fresh favorable IAM decision can admit a provider attempt
under the current claim. Conclusive eligibility results release the check
reservation, and unresolved or abandoned checks consume the separate
eligibility budget. The tenth unresolved check closes the delivery as
eligibility unverified. The tenth failed or abandoned provider attempt reaches
`dead_letter`. Finalization does not increment either counter. See the
[delivery eligibility design](../architecture/delivery-eligibility-after-account-erasure.md).

## Public HTTP contract pilot

The [opt-in producer/consumer pilot](../../tests/public-contract/README.md) compares
selected serialized HTTP responses with real Web readers across two pinned revisions.
It does not replace browser journeys, workspace checks, coverage or a CI gate.

## Proportional verification

The Developer runs the smallest set of local checks that makes the candidate
credible. Expand it when the Work, risk or missing CI coverage requires earlier
or additional evidence.

- Documentation only: check [relative links](#markdown-links) and referenced
  paths, run Prettier on affected files or `pnpm format:check`, then
  `git diff --check`.
- Code: run affected tests, typechecks, lint, formatting and builds. For a
  business change include the affected core, adapters and consuming apps.
  Run targeted integration and other checks for the boundaries at risk.
- Port or public contract changes, including public exports, require
  full-workspace validation. Current-candidate CI can supply it instead of a
  duplicate local run only when CI covers the relevant boundaries and a full
  run is not needed earlier to deliver a safe candidate.

Normally leave coverage aggregation, the broad compatibility matrix and remote
checks to CI. Identify outstanding evidence at handoff. Obtain additional local
or manual evidence for uncovered risks before acceptance. Skipped or unavailable
checks are not passes; this allocation does not change either
[required check](../project/delivery-pipeline.md#required-checks-on-main).

## Candidate-bound validation evidence

Under the maintainer-accepted Work #58 policy, automated validation is sufficient
pre-merge evidence when it covers the changed boundaries and risks. A human
validator does not have to rerun successful automated checks. This authority is
established by project policy, not by the existence of a green check alone.

Validation evidence MUST record:

- the workflow/run identity or human validator identity;
- the exact candidate commit SHA and relevant Pull Request or ref;
- the commands or checks executed;
- the result of each command or check;
- environment or tooling notes when they materially affect interpretation.

Validation evidence is candidate-bound. Evidence for one commit SHA does not
implicitly validate a later candidate SHA. When the candidate changes, rerun the
checks whose evidence could have been invalidated by that change, proportional
to the affected boundaries and risks. Before merge, confirm that accepted
validation evidence applies to the current candidate SHA.

The repository validation workflow supplies build, application and test
typechecks, lint, tests, formatting, documentation-link checks and checker tests.
Accept its successful result only for the current candidate SHA, with a run URL
and the executed commands/results available in the logs. Failed, cancelled,
missing or stale results are insufficient. Skipped optional integration tests
provide no evidence for their boundaries; changes requiring database or other
external-system validation still need that evidence, automated or human.

The responsible review and validation activities assess scope, findings and
candidate-bound evidence before native integration. Record established results
in the owning Work or PR. Approvals, review acceptance, merge authority, Work
State and completion are governed by the
[delivery profile](../project/delivery-pipeline.md#native-work-integration).
After integration, assess required post-integration evidence against the
integrated SHA under the [completion policy](../project/delivery-pipeline.md#completed-work).

## Markdown links

Run `pnpm docs:links` to validate repository-relative Markdown links in
`README.md`, `AGENTS.md`, and `docs/**/*.md`. The checker resolves targets from
the source document, removes query strings and fragments before checking file
existence, decodes URI paths, ignores external URLs and standalone anchors, and
fails when a target is missing or escapes the repository root. Anchor existence
itself is not validated.

The removed legacy `docs/method/` tree is explicitly rejected. References to the
adopted Software Engineering Method under `external/software-engineering-method/`
are checked against the initialized submodule and fail closed when that target is
unavailable.

Before local validation, initialize the Method submodule when needed:

```bash
git submodule update --init --recursive
pnpm docs:links
```

A CI job that executes `pnpm docs:links` MUST checkout the Method submodule first.
With `actions/checkout`, configure recursive submodule checkout or perform an
equivalent explicit initialization before running the command.

Run `pnpm docs:links:test` for the controlled checker tests. They cover a valid
relative link, a nonexistent target, an explicitly forbidden `docs/method/`
regression, and a missing Method submodule target. The negative cases must return
validation errors, demonstrating fail-closed behavior without adding an external
service, credential, action, or runtime dependency.

## Coverage

Vitest uses V8 and writes text, HTML, and LCOV reports to each package's
`coverage` directory. No global minimum threshold is configured, so a
percentage cannot replace tests of important business behavior.

`pnpm ci:test` runs all declared test workspaces with coverage and a result
summary, rejecting missing coverage commands, execution reports and zero tests.
It clears generated reports before execution. `pnpm ci:test:integration` uses the
same runner with the disposable PostgreSQL/Redis environment and the explicitly opted-in [private project qualification](private-project-qualification.md), including cleanup
on failure. Run these commands through pnpm so child commands use its exact CLI.

Run `pnpm ci:test:tooling` after workspace coverage and before
`node scripts/merge-coverage.ts`. The native Node test runner collects V8
coverage and emits `coverage/scripts/lcov.info`, including tested CLI child
processes. Both supported Node lines exercise this collection. The merger
combines that repository-relative report with all workspace reports to prepare
`coverage/lcov.info`. A valid nonempty LCOV report is required from every expected
test workspace and all declared CI-script sources; partial coverage,
malformed records/counters, duplicate sources and missing/escaping sources are
rejected. Workspace execution counts and native coverage are separate evidence:
passing tests alone do not establish coverage import. `pnpm ci:test:tooling` verifies runner/service failures, required
check outcomes and coverage handling. The [CI guide](continuous-integration.md)
describes shared validation and same-run artifact transfer. The Actions job
`SonarQube Cloud analysis` retains `continue-on-error: true`; the separate external
`SonarCloud Code Analysis` check is required for merge into `main` under the
[delivery profile](../project/delivery-pipeline.md#required-checks-on-main).
Verify the current candidate's external result as well as `Quality checks`;
a tolerated job failure, skipped analysis or missing result does not satisfy
that merge requirement. The CI guide documents failure handling and the current
fork/Dependabot analysis limitation. Applicable reviews and authority gates
retain their own evidence requirements under the native integration policy.

## Pull request validation tooling

The native quality-gate tests are explicitly included in `ci:test:tooling`, which
both supported Node validation jobs execute. They cover PR event routing,
effective-input/checkout identity records, original-run provenance, attempt and
retention failures, API errors, and live title/candidate changes. Workflow
contract tests verify their pipeline inclusion and credential boundaries.
The [CI guide](continuous-integration.md#metadata-evidence-and-recovery) specifies
the mandatory real GitHub concurrency scenario and recovery procedure; local
mocks alone do not satisfy that acceptance criterion.

Run `pnpm --filter @architecture/delivery-automation test` to verify the three
retained workflows, candidate routing, credential boundaries and release behavior
locally. Live CI and SonarCloud evidence remain subject to the current candidate
requirements above.

## Isolated IAM PostgreSQL/Redis integration

Use the dedicated disposable Compose project, which has no application volumes:

```powershell
docker compose -p iam-refactor-tests -f compose.iam-test.yml up -d --wait
$env:IAM_INTEGRATION_DATABASE_URL = 'postgresql://iam_test:iam_test@127.0.0.1:55432/iam_refactor_test'
$env:IAM_INTEGRATION_REDIS_URL = 'redis://127.0.0.1:56379/15'
pnpm --filter api test src/adapters/iam/iam-security.integration.spec.ts src/adapters/iam/delegated-authorization.integration.spec.ts
pnpm --filter oauth test src/adapters/oauth-provider.integration.spec.ts
pnpm --filter worker test src/iam-events.integration.spec.ts src/worker-process.integration.spec.ts
pnpm --filter @architecture/postgres-runtime test src/preparation.integration.spec.ts
docker compose -p iam-refactor-tests -f compose.iam-test.yml down
```

The database name must start with `iam_refactor_test`. The security and event
suites create and migrate their own schemas, then remove only those schemas.
Redis uses generated test-account/session identifiers and clears only its owned
keys. Both variables are required together for these suites. These checks cover
publication races, single-use recovery, Outbox rollback, session-version
protection after cleanup failure, MFA attempts and backup-code consumption,
single archive download, last-administrator deletion and policy snapshots.

The delegated authorization suite creates, migrates, and drops a uniquely named
disposable database on the same PostgreSQL server. Advisory locks are shared
across schemas in one database, so this isolates bulk revocation from the other
suites' timed lock probes while exercising the production lock key. The Compose
test role can create this database.

The OAuth suite exercises the pinned provider against real PostgreSQL and
Redis, including consent, access-token issuance, refresh rotation, replay
containment and rollback on commit failure. It can start a peer issuer process
against the same isolated database. The shared preparation suite verifies
restricted API, OAuth and Worker logins and the guarded migration with
disposable database state. Run both through `pnpm ci:test:integration` for
the candidate-bound suite. Follow the [manual OAuth guide](../guides/manual-oauth-validation.md)
for the real Web sign-in and consent walkthrough.

The IAM correction extends the isolated suite with stale credential saves (including MFA), identity-bound recovery issuance in both orderings, stale MFA generations, unsafe publication/restoration, mixed administrator mutations, a real pre-refactor database upgrade, and publication inside actual registration/sign-in workflows. Fixtures use only their generated schemas and owned Redis keys. These scenarios must execute with both integration URLs; ordinary skipped runs provide no database evidence.

The event suite uses a disposable PostgreSQL database so its IAM advisory locks
are isolated from concurrent suites' contention tests. It exercises real
`SKIP LOCKED` behavior, distinct concurrent claims, expired/replaced-owner
finalization in both success/failure orderings, ten abandoned attempts,
independent notification channel updates, acknowledgement/archive preservation,
concurrent replay, partial Audit/Notifications dispatch, version rejection and
aggregate/outbox rollback followed by fresh-state retry. It never resets an
application schema. The Worker suite uses PostgreSQL alone. Its process fixtures exercise the
compiled Worker, restricted roles, independent liveness, concurrent claims
and crash recovery through a loopback provider. The API security suite
supplies Redis-boundary evidence.

## Coordinated OAuth and MCP runtimes

Run `pnpm ci:test:oauth-runtime` with Docker Compose that supports `!reset`
and `!override`, and with OpenSSL on `PATH`. Set `OAUTH_SMOKE_OPENSSL` to use
a specific executable. The suite builds the API, OAuth, Worker, Web, MCP Gateway
and MCP protocol images, generates disposable TLS and OAuth material,
binds fixture ports to loopback
and removes its Compose project and volumes on exit. Through Web HTTPS, it
checks sign-in and consent, token exchange and refresh while API is stopped,
and MCP tool admission while OAuth is stopped. The pinned MCP SDK discovers
the protected resource and issuer, requests minimal preference-read consent,
and extends access only for the challenged account-read permission. The suite
also checks valid unknown-length
MCP POSTs and sanitized rejection when the Gateway receives a Cookie trailer.
It also checks bounded failures
and recovery during Redis and PostgreSQL outages, and verifies that Worker
publishes a committed IAM fact.

Run the Caddy regression fixture against a built Web image with
`node apps/web/test/caddy-ingress.test.mjs <web-image> <absolute-docker-path>`.
It uses disposable upstreams
and the Web image's own TLS root to check routing, HTTP/1.1 and HTTP/2,
forwarding, request limits, backend replacement, and access and runtime logs.

`pnpm --filter mcp-gateway test` exercises the shared binding, request
accounting and HTTP relay. The Gateway's execution integration test uses
the restricted PostgreSQL fixtures described above. Run
`pnpm --filter mcp test` for the pinned SDK profile and response tests. Set
`MCP_APP_BROWSER` and `MCP_WORKLOAD_OPENSSL` to the Chromium and OpenSSL
executables for the App and loopback workload identity tests. Use
`pnpm --filter mcp build` to verify the serialized App response budget for
both supported protocol eras.

## Automatic release verification

Release-boundary validation is automated under the accepted [delivery policy](../project/delivery-pipeline.md). Pre-merge Work validation may also use the sufficient candidate-bound automated evidence described above. The release suite checks Conventional Commit rules, first-stable authority, isolated release-it generation, deterministic source archives, a real temporary bare Git remote, partial publication and checksum conflicts. Run `pnpm --filter @architecture/delivery-automation test src/release` for the targeted suite. A passing fixture does not prove live GitHub activation.

## Installation configuration and operations

Run `pnpm infra:test` for resolver, protected identity lifecycle, atomic authorities,
credential refusal and preparation-admission tests. The file/protection cases run
on the host OS; Linux requires a non-root operator. The optional actual merged
model/raw-environment and fixture-isolation checks use
`TEST_INSTALLATION_DOCKER=1 pnpm infra:test` (PowerShell: set the environment
variable before running the command). They use synthetic inputs and a disposable
network-isolated container, not installation credentials.

Use the existing coordinated OAuth/MCP runtime smoke for affected runtime, peer
and network isolation. Installation startup/update/native rehearsals must use
uniquely named disposable projects and protected synthetic state, preserving
ciphertext, role credentials, issuer/key/resource and CA identity across the
operation. Record source/image identity, exact commands, results and unavailable
platform/qualification evidence. Follow
[TD-INFRA-CONFIG-001 §5](../technical-designs/TD-INFRA-CONFIG-001.md#5-execution-boundaries-and-evidence);
unit and model tests do not establish managed state preservation or live private access.

The full disposable installation rehearsal is opt-in:
`RUN_INSTALLATION_REHEARSAL=1 pnpm exec node --test scripts/installation-rehearsal.test.ts`
(PowerShell: set the environment variable separately). It builds the coherent
images, checks fresh/repeated startup, populated MFA ciphertext preservation,
missing-secret refusal, native operation, synthetic private configuration,
issuer/MCP enrollment, collision refusal and restart. It creates a new database for
snapshot recovery and retains its uniquely named stopped project/storage and
protected evidence for inspection. It never starts a private connector.

## On-demand architecture evidence

The [advisory architecture report](../../scripts/spikes/architecture-report/README.md) compares product source and built library imports and checks literal package exports. Run it from a clean candidate after the ordinary library build. Its frozen install, analyzer-backed witnesses and full graph scan stay opt-in. The existing native tooling coverage command checks the report’s offline contracts against small fixtures without installing or starting the analyzer. These unit tests are not evidence of a repository graph scan.
