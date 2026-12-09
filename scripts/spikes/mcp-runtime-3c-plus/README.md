# Work #254 — 3C+ technical feasibility delta

## A. Verified context

**Recommendation.** Continue Technical Design in Preparing. The 3C+ split is
feasible for the tested finite request profile with the application-private
SDK adapter. The remaining decision is whether and how to preserve admission
precedence for some rejected legacy requests. The experiment also leaves open
streaming and ingress qualification.

| Blocker                                           | Disposition            | Result                                                                                                                                                                                                                                                           |
| ------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 — Trusted binding and honest SDK compatibility | **PARTIALLY RESOLVED** | The closed binding and ordinary dispatch worked in both eras. Callback-only admission changes challenge and denial Audit behavior for unsupported legacy versions. Header multiplicity and the final supported metadata profile also need a disposition.         |
| F2 — Real authenticated callback                  | **RESOLVED**           | A real SDK handler in another process awaited a typed outcome over mTLS. The synthetic fixture proved per-origin state, one-shot consumption and immutable business intent under the tested conditions.                                                          |
| F3 — Ordinary SDK responses                       | **PARTIALLY RESOLVED** | Pinned clients consumed SDK-generated legacy SSE, modern JSON and the actual built App. An adapter-local HTTP mapping preserved ordinary challenges and failures. The spike buffers finite responses and leaves streaming policy and the F1 precedence gap open. |

This is Technical Design / Technical Feasibility by the Software Architect.
The maintainer directed the Work #254 feasibility handoff, including
disposable Developer experiments and independent QA and security
perspectives. The permitted scope was preparation of accepted 3C+ and its
private adapter amendment. The native item in [Oxelio Project #3](https://github.com/users/Oxelio/projects/3)
was read as **Architecture Change / Complex / Preparing** (item
`322542229`, native `Status`). The open [Work Issue](https://github.com/Oxelio/nolia-platform/issues/254)
owns operational context. The accepted [3C+ decisions](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7524782442)
and [private adapter amendment](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7537996611)
are reflected in the design branch.

| Context                             | Verified source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main and executed source            | `bf4e46ae1ba391941b66e8ec63f9456380d68b2b`. The branch was created and the definitive tests were run on this baseline.                                                                                                                                                                                                                                                                                                                                                                                                     |
| Design head                         | `54ca3d601d5ccb7ae5c000fba8259914554cb2d2`, seven commits ahead of main. The diff comprises ADR-0016, its index and TD-MCP-RUNTIME-001. [Accepted structural target](https://github.com/Oxelio/nolia-platform/blob/54ca3d601d5ccb7ae5c000fba8259914554cb2d2/docs/architecture/decisions/0016-request-bound-mcp-runtime-isolation.md) · [Proposed Technical Design](https://github.com/Oxelio/nolia-platform/blob/54ca3d601d5ccb7ae5c000fba8259914554cb2d2/docs/technical-designs/TD-MCP-RUNTIME-001.md)                    |
| Adopted Method                      | Gitlink `703051af50189a70399d82c82ca0f2b17c35f998` on both revisions. Used the adopted lifecycle, Role, Context Manifest and Readiness rules. The installed Method skill helped locate the applicable material.                                                                                                                                                                                                                                                                                                            |
| Governance and current architecture | [AGENTS.md](../../../AGENTS.md), [Project Method Profile](../../../docs/project/project-method-profile.md), [Delivery Pipeline](../../../docs/project/delivery-pipeline.md), [architecture principles](../../../docs/project/architecture-principles.md), [overview](../../../docs/architecture/overview.md), [dependency rules](../../../docs/architecture/dependency-rules.md), [packages](../../../docs/architecture/packages.md), ADR-0009 and ADR-0013–0015.                                                          |
| Approved behavior                   | [SF-MCP-001](../../../docs/specifications/SF-MCP-001.md), [SF-DELEGATED-AUTHORIZATION-001](../../../docs/specifications/SF-DELEGATED-AUTHORIZATION-001.md) including FR-16, and the IAM account data, Notifications and Security Audit owners referenced by them. [TD-MCP-001](../../../docs/technical-designs/TD-MCP-001.md), [TD-OAUTH-001](../../../docs/technical-designs/TD-OAUTH-001.md) and [Testing and verification](../../../docs/development/testing.md) supply baseline implementation and validation context. |
| Dependencies                        | `@modelcontextprotocol/server`, `client` and `core` 2.4.0, `ext-apps` 2.0.4, Fastify 5.12.8, Zod 4.4.3 and Vitest 4.1.10. Main [lockfile](../../../pnpm-lock.yaml) Git blob `48e1a244520af144f6be8098aa141aebee439d14`.                                                                                                                                                                                                                                                                                                    |
| Environment and tools               | Windows PowerShell, Node 26.13.1, pnpm 12.21.0, OpenSSL 3.5.4 and local headless Chromium. GitHub and Project Management supplied live identity and status. Context7 supplied [versioned SDK HTTP documentation](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.4.0/docs/serving/http.md), cross-checked against the installed package and the executable fixtures. Git, loopback and browser testing used the approved local execution path. These experiments used no SonarQube gate.                    |

## B. Previous evidence reuse

The [previous spike](https://github.com/Oxelio/nolia-platform/tree/d2ad8525fdccf051ed266f8905429b93bbebc904/scripts/spikes/mcp-runtime)
is a single evidence-only commit on
`eaaae28140d63ca8d737ba857c209e4926c7b325`. Its report, harness and
captured output supplied the baseline contrast, the synthetic one-shot
store, the separate-process design, the TLS fixture pattern and negative
test categories. The reported 110 checks include 83 visible in the historical
output and 27 summarized in its report. The change to tested main is confined
to the ADR-0015 applicability correction. Application, test, Method and
dependency sources relevant to the old evidence are identical.

The previous F2 demonstrated one-shot claim and a TLS receipt. These
mechanisms informed the new harness. This run uses the actual SDK tool
handler to await the Gateway result. It reproduces encoded name and weighted
Accept compatibility without importing the old closed SDK classifier or
finite response formatter.

## C. Experiments and reproduction

The parent process serves two loopback Gateway instances with separate
identity, callback listener and invocation store. It starts a child process
for the private protocol adapter. The child authenticates the originating
Gateway and uses a fixed map of private callback endpoints configured at
startup. The Gateway runs synthetic admission and operations. The
Fastify/Vitest differential also invokes the repository's actual admission
adapter with a synthetic credential authority, transaction, mutation and
Audit sink. Local Chromium mounts the actual built MCP App with the official
App bridge in a sandboxed iframe and blocks external requests.

| Run                                              | Result                         | Evidence                                                                      |
| ------------------------------------------------ | ------------------------------ | ----------------------------------------------------------------------------- |
| Candidate SDK, mTLS and App                      | 19 passed, 0 failed, 0 skipped | [Executable suite](delta.test.mjs) · [Captured output](delta-evidence.txt)    |
| Actual route and resource admission differential | 15 passed, 0 failed, 0 skipped | [Fixture](baseline-route.test.mjs) · [Captured matrix](baseline-evidence.txt) |
| Existing route, server and Chromium fixtures     | 27 passed, 0 failed, 0 skipped | [Captured totals](delta-evidence.txt)                                         |

Run from the root of the evidence checkout with Node 26, the pinned pnpm
toolchain, local loopback access, OpenSSL and a Chromium executable. Change
only the executable paths for the current host. In the baseline browser
run the local Brave executable was used, and the candidate used local
Google Chrome. The candidate browser check is explicitly skipped when
`MCP_APP_BROWSER` is absent.

```powershell
git rev-parse HEAD^
pnpm install --frozen-lockfile
pnpm --filter 'api^...' build
$env:MCP_SPIKE_OPENSSL = 'C:/Program Files/Git/mingw64/bin/openssl.exe'
$env:MCP_APP_BROWSER = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
node --test --test-timeout=15000 --test-reporter=spec scripts/spikes/mcp-runtime-3c-plus/delta.test.mjs
$env:NO_COLOR = '1'
node node_modules/vitest/vitest.mjs run --config scripts/spikes/mcp-runtime-3c-plus/baseline-vitest.config.mjs --reporter=verbose --silent=false
Push-Location apps/api
node node_modules/vitest/vitest.mjs run --config vitest.config.ts src/adapters/mcp/mcp.routes.spec.ts src/server-mcp.spec.ts src/adapters/mcp/mcp-app.browser.spec.ts --reporter=dot
Pop-Location
```

The first offline install lacked the cached `sparse-bitfield@3.0.3`
tarball. The frozen install with registry access succeeded. The existing
suites initially could not resolve unbuilt workspace exports. Building the
API and its dependencies fixed resolution. A source-equivalent baseline run
in the default sandbox passed 22 of 26 route/server tests with four loopback
connection or disconnect failures. The definitive loopback-enabled run
includes the 26 and the existing browser test.

The first end-to-end attempt passed 16 of 17. The legacy transport returned
an SSE response before the awaited callback had produced a denial, so one
expected 401 appeared as HTTP 200. Delaying the HTTP commit until a bounded
first outcome or terminal SDK response fixed the tested case.

## D. SDK lifecycle findings

**F1 — PARTIALLY RESOLVED.** The trusted slice needs the bounded original
body, JSON-RPC method and correlation, supported operation identity, strict
operation arguments and the original credential presentation. It checks
security-relevant singleton headers on their separate wire lines. JSON
grammar comes from the runtime parser. The additional token scan detects
repeated decoded member names within each object, including escaped
spellings. The scanner has the same 32 KiB input budget. Empty read
arguments, the closed channel enum and a boolean desired state are checked
in the Gateway. The SDK performs its own input validation in the adapter.
The SDK version does not enter the execution contract.

The candidate rebuilds a new envelope and header set carrying the original
correlation, operation data, necessary routing headers and projected
negotiation metadata. The baseline normalizes case-insensitive weighted
Accept to canonical dual media types before legacy SDK handling. The
candidate reproduces this behavior and lets the modern SDK interpret
encoded `Mcp-Name` and check its consistency against the body. Public
metadata, tool/resource discovery and ping create no mutation reference.
Protected initialization and modern discovery call the bootstrap-only
admission path from the supported SDK factory. An honest SDK rejection
prevents the mutation callback in the tested cases.

| Unsupported legacy version with otherwise valid arguments | Existing route                                                         | Callback-only candidate                      |
| --------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------- |
| Admitted credential                                       | 400, one attempted admission, zero mutations, zero denial Audit        | 400, zero admission, mutations and Audit     |
| Missing or unusable credential                            | 401 and the respective bootstrap challenge, one anonymous denial Audit | 400, zero admission, mutations and Audit     |
| Recoverably insufficient permission                       | 403 with the write scope, one attributed denial Audit                  | 400, zero admission, mutations and Audit     |
| Admission dependency unavailable                          | 503 without challenge, zero denial Audit                               | 400, zero admission, mutations and Audit     |
| Legacy routing mismatch (all tested credentials)          | 400 before admission, zero mutations and Audit                         | 400 before admission for the tested mismatch |

The [existing route](../../../apps/api/src/adapters/mcp/mcp.routes.ts)
admits in the SDK factory. Some legacy transport validation follows it.
The [resource admission adapter](../../../packages/adapters/iam/persistence-kysely/src/oauth/resource-admission.ts)
records a real denial outcome after the transaction if the admission made
one. A supported unauthenticated operation must be challenged. The approved
functional owners require distinguishable authentication, permissions and
technical failures, and recording of attributable denial decisions.
The compound case still needs owner assessment. The candidate creates no
Audit fact for a protocol rejection before admission. The current route
classifies repeated Authorization as an unusable presented credential when
admission is reached, while the candidate rejects repeated singleton fields
at ingress. This is a separate observable disposition. Deployment ingress
header normalization, the production metadata projection and malformed
bootstrap differential coverage are still open.

**F3 — PARTIALLY RESOLVED.** The SDK in the child handled routing,
registration, dispatch, discovery, success serialization and resource
delivery. The two actual SDK clients tested legacy
`2025-11-25` SSE and modern `2026-07-28` JSON. Both read the unchanged built
App and consumed account, preference read and preference update projections
with corresponding text. Chromium confirmed one explicit keyboard write
through the App bridge, the real child handler and the Gateway callback.
Partial permission allowed a preference read with `canChange: false`.

The adapter needs a narrow HTTP mapping for trusted denial and
pre-response technical outcomes. It carries the original error correlation,
minimal bootstrap scope, `invalid_token` where appropriate and the exact
recoverable operation scope. A nonrecoverable 403 has no upgrade hint.
The fixture produces a sanitized legacy in-stream tool failure for a
dependency failure after admission and HTTP 503 for the corresponding
modern case. Acquisition failures and internal errors have no challenge.
There is a specific mapping for bounded SDK negotiation errors. Successful
frames come directly from the SDK and the Gateway relays permitted HTTP
status and headers. Actual forwarding tests cover finite response byte and
time ceilings, cancellation, and rejection of unrelated headers.

The finite SSE response is buffered to decide HTTP status and enforce
limits. This demonstrates downstream parsing and correlation. Incremental
delivery, backpressure, first-frame latency and compatibility for open or
longer-lived streams still require a production decision and qualification.
The overlapping F1 precedence gap affects F3 error parity.

## E. Security findings

**F2 — RESOLVED for the experimental mechanism.** The tested callback body
is exactly `{reference}`. The private listener has one consume route.
Gateway ownership is demonstrated with separate local stores and pinned
mTLS peer identities on both hops. The host chooses the configured
destination from the authenticated originating peer. The 256-bit random
reference indexes frozen operation and arguments plus the Gateway's
credential, local monotonic deadline and cancellation signal. The state
transition to consumed is synchronous before admission. The outcome is
validated on each side and a refusal or technical failure leaves the
reference consumed until cleanup. Requests have no mutation retry.

The suite exercised unknown refs, wrong Gateway instance, wrong peer,
missing certificate, wrong destination identity, unexpected routes and
rejection of operation, argument, actor and permission override fields.
Concurrent claims of the same reference admitted once. Two live refs could
both be consumed by the allowed host in an arbitrary order. Their
original intents were the only resulting effects. Same-origin host
request labels establish no stronger exchange binding. A different
Gateway cannot reach the first Gateway's process-local state by presenting
its reference to its own listener. The test uses two independent Gateway
objects in the same parent process and simulates state loss by clearing the
origin's store. Running two deployed Gateway processes and testing
replacement and draining remains production validation.

Expired, cancelled and lost refs failed closed. Local slot count, active
execution count, request size, private byte limits, response size and
duration were bounded in the fixture. The explicit cancellation test
interrupts an artificial pending operation. An actual business operation
admitted or committed before a disconnect may still complete. There is no
general replay prevention and no exactly-once execution claim. A
production IAM transaction must apply the original Gateway deadline and
existing FR-16 admission-before-dispatch and revocation ordering.

The normal child request, allowed projected metadata, callback body and
captured diagnostics contain no held bearer. This is tested with synthetic
markers. Arbitrary strings in allowed user/client fields can still contain
secrets. The child receives only its ephemeral workload key, CA
certificate, safe fixture App path and per-origin callback ports. The
experiment uses the same host and user for both processes, with no OS or
network sandbox assertion.

R11 allows early consumption of a live ref, arbitrary consumption order
for observed live refs, observation of allowed data, manipulation of
presentation and denial of service. The faulty-response fixture sent a
false SDK-style success while producing zero trusted admission, effect or
Audit facts. Immutable business intent belongs to the Gateway. Trusted
human intent and external presentation integrity are separate properties.

## F. Technology-boundary findings

[The contract](contract.mjs), [Gateway](gateway.mjs) and [private protocol
adapter](protocol.mjs) exercise a closed SDK-independent boundary with
runtime validation. The adapter alone selects `McpServer`, registration,
SDK schemas and presentation. A test additionally uses the client and App
extension. No SDK result, annotation, request ID or application entity
appears in the callback schemas. The JSON-RPC correlation is in the
sanitized protocol input, outside the execution callback and its authority.

The repeated use of reference and outcome schemas across two executables
justifies evaluating a minimal technical workspace under an MCP-specific
boundary in the TD. Gateway owns the semantic contract. Export the closed
reference, outcome discriminants, operation-specific projections and
runtime validators as the actual consumers require. Keep input parsing,
permission mapping, issuer resource description, transport, configuration
and data-access logic in their owners. Preserve
`@architecture/mcp-resource` for the public descriptor. Prefer
one version of each shared wire schema and explicit compatibility policy
for coordinated releases. The spike shares small modules in its artifact
directory. It adds no production workspace.

Use export rules and targeted lint fixtures to restrict SDK imports to the
private protocol adapter and its tests, and prohibit private imports between
applications. Check the transitive production dependency closure and final
image SBOM and contents for database, OAuth key, Redis, SMTP and generic
Outbox dependencies. Verify runtime environment, mounts, account
privileges and allowed network paths separately. A replacement SDK would
need protocol, App, OAuth and workload-boundary compatibility evidence.

## G. Recommended Technical Design changes

1. In sections 3 and 5, record the minimum trusted slice, finite supported
   metadata profile, raw singleton checks, encoded name behavior, weighted
   Accept normalization, success framing and the adapter-local HTTP
   outcome boundary. Specify how the production first outcome or terminal
   SDK rejection commits HTTP headers and how the allowed SSE budget is
   enforced. Include dependency failures before and after the response
   begins.
2. Record legacy precedence and duplicate Authorization as explicit
   compatibility decisions with the functional and Audit owners. A second
   bounded experiment could preserve factory-time legacy admission with a
   single retained, authenticated admission result and a separate one-shot
   execution transition in the ordinary handler. Establish that method
   rejection cannot execute, and prove no second IAM decision, expiry
   extension or FR-16 regression. Treat the current transport-first
   behavior as a candidate only if the behavior owners agree. Produce Audit
   solely for actual admission decisions.
3. In section 4, specify instance-specific private endpoints, authenticated
   workload identities, fixed destination routing, deadlines, cancellation
   and what cross-request scheduling remains possible under R11. Verify
   restart, drain, stale routing and fail-closed behavior before relying on
   production affinity. Keep the original deadline authoritative through
   transport and admission.
4. In sections 6–10, record restricted SQL and Audit paths, certificate and
   token key custody, dependency checks, transport resource budgets and
   coordinated cutover/rollback tests. Keep the current architecture and
   approved behavior owners in force.

These are refinements within 3C+ while the SDK remains private and outside
the trusted execution boundary. If the required compatibility or affinity
property entails moving the full SDK into Gateway, weakening approved
assurances, or adding a materially different distributed execution design,
return to Architecture Design for explicit human acceptance. A change to
approved observable behavior requires the corresponding functional-owner
decision.

## H. Remaining preparation blockers

| Topic                                   | Before Readiness                                                                                                                                                                                                                                              | Implementation and validation evidence                                                                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Callback topology and instance affinity | Choose routable per-instance private addresses, peer identity policy, callback channel lifecycle, bounded retries for infrastructure only where semantically safe, and what happens on drain or replacement. Define the allowed residual scheduling behavior. | Exercise actual Gateway replicas and workload identities, restart/drain with in-flight refs, instance substitution, missing state and effective egress rules.                                |
| Runtime configuration and capacity      | Specify activation, listener/peer configuration, health signals, body and stream limits, per-instance admission/concurrency quotas and dependency budgets. Determine streaming posture and overload behavior.                                                 | Prove absence of privileged secrets in MCP runtime, enforce limits under load, establish resource isolation and redact diagnostics from both hops.                                           |
| PostgreSQL privilege inventory          | Map each actual query and transaction to role/table/column privileges, including any independently justified lock requirements. Define how trusted Audit acceptance writes its allowed Outbox entry.                                                          | Validate under real restricted identities, including denial of direct SQL for protocol host, unrelated writes and inherited privileges.                                                      |
| Key and certificate lifecycle           | Define OAuth/Gateway access-token keys, issuer-only keys, peer identity format, issuance, trust anchors, rotation, expiry, revocation and startup failure posture.                                                                                            | Exercise rotation and wrong peer/certificates against deployed identities. Verify actual process credentials and artifacts.                                                                  |
| Network isolation and cutover           | Choose ingress routing for the unchanged logical MCP resource, effective segmentation, coordinated migration and operator recovery. Identify API ordinary token/read custody removal and ongoing IAM lifecycle paths.                                         | Prove cold existing-token operation without API/OAuth under target conditions, isolation from outages, revocation, Outbox continuity, clean removal of embedded MCP and recoverable release. |
| Validation and hosted clients           | Resolve the legacy error precedence, confirm supported header/metadata and streaming profiles, and specify real IAM/SQL, App and hosted-client release evidence and activation gates.                                                                         | Rerun both FR-16 orderings, real Audit path, local UI, complete compatibility matrix, and authorized hosted-client qualification with existing activation restrictions.                      |
| Task Planning and Readiness Review      | Close the applicable Technical Design blockers, then let Technical Planner establish work boundaries. Conduct Readiness Review on the complete prepared context.                                                                                              | Implementation begins only after the method-valid handoff.                                                                                                                                   |

The current SQL inventory starts with provider-independent token and family
lookup, account/client/grant eligibility and effective permission reads.
The [admission adapter](../../../packages/adapters/iam/persistence-kysely/src/oauth/resource-admission.ts)
uses a bounded read-only transaction and shared advisory lock via the
[delegated authorization adapter](../../../packages/adapters/iam/persistence-kysely/src/adapters/kysely-delegated-authorization.adapter.ts).
Nearby `FOR UPDATE` queries belong to exclusive lifecycle/consent paths.
They provide no privilege rationale for shared MCP admission. The actual
account lookup selects the account row and identifiers, so permission
inventory must reflect the effective query or a justified narrower
projection. Preference reads query `notification_preferences` and updates
use a bounded insert/upsert of explicit desired state. The Notifications
use case suppresses unchanged writes.

Admission denial Audit goes through the IAM Audit bridge and the Audit
acceptance use case, with a policy read and an `audit.entry-accepted`
Outbox append. Worker materializes Audit entries later. The general HTTP
Audit hook excludes MCP. Determine a purpose-limited permission for the
existing append path and validate genuine attribution. This evidence
supports neither direct `audit_events` writes nor generic Outbox read,
lease or dispatch. The spike does not exercise production PostgreSQL,
network segmentation, hosted clients or real delegated credentials.

## I. Next Method Activity

Continue **Technical Design / Technical Feasibility** with the Software
Architect. Close the legacy precedence and ingress compatibility decisions,
and choose the production response-commit and stream budget strategy.
Proceed to Task Planning and Readiness Review after the remaining
preparation blockers have evidence. Work #254 remains **Preparing**.
