# Technical Design — Request-bound MCP runtime isolation

**Identifier:** TD-MCP-RUNTIME-001

**Artifact status:** Proposed

**Content status:** Proposed Target (accepted 3C+ structure; technical details pending feasibility; not effective Current Truth)

**Document type:** Technical Design

**Domain:** MCP / IAM / Backend composition / Security

## Work context and authority

[Work #254](https://github.com/Oxelio/nolia-platform/issues/254) — Architecture
Change / Complex / Preparing. Baseline
`bf4e46ae1ba391941b66e8ec63f9456380d68b2b`; adopted Method
`703051af50189a70399d82c82ca0f2b17c35f998`.

[ADR-0016](../architecture/decisions/0016-request-bound-mcp-runtime-isolation.md)
owns accepted structure and rationale. Resolve project constraints through
the [Project Method Profile](../project/project-method-profile.md).
[SF-MCP-001](../specifications/SF-MCP-001.md),
[SF-DELEGATED-AUTHORIZATION-001](../specifications/SF-DELEGATED-AUTHORIZATION-001.md),
[SF-NOTIFICATIONS-001](../specifications/SF-NOTIFICATIONS-001.md),
[SF-SECURITY-AUDIT-001](../specifications/SF-SECURITY-AUDIT-001.md) and
[SF-ACCOUNT-DATA-001](../specifications/SF-ACCOUNT-DATA-001.md) retain
functional ownership. [TD-MCP-001](TD-MCP-001.md) and
[TD-OAUTH-001](TD-OAUTH-001.md) establish the integrated baseline and existing
validation/activation obligations; do not copy their historical placement
as the target.

This document is a preparation candidate for the accepted 3C+ target.
Sections 3–5 refine the design using the published 3C+ feasibility delta.
Section 11 records the evidence and remaining preparation blockers.
The [structural acceptance](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7524782442)
and [scoped private adapter amendment acceptance](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7537996611)
permit preparation, not production implementation or Readiness.
The [P1/P2 functional acceptance](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7557544687)
is incorporated in SF-MCP-001 on this branch. It changes only scoped
compound-error precedence and its Audit consequences when delivered.

## 1. Scope and responsibilities

| Boundary | Owns | Must not own |
| --- | --- | --- |
| Web ingress | Canonical HTTPS routing, last-hop identity | Business admission |
| Gateway (working name `apps/mcp-gateway`) | Trusted credential, original business binding, local admission, application composition, actual outcome and Audit | Complete SDK lifecycle, OAuth issuance, first-party sessions, background processing |
| Isolated protocol host (working name `apps/mcp`) | Runtime composition and lifecycle; SDK negotiation, dispatch and presentation through selected adapter | External bearer custody, SQL identity, OAuth keys, independent business execution |
| API | First-party behavior, IAM administration and resource catalog | Embedded MCP host or ordinary access-token resolution |
| OAuth | Issuer and existing protocol state/maintenance | MCP execution |
| Worker | Existing durable effects | MCP synchronous dispatch |

These are executable composition boundaries, not new bounded contexts.

### Technology and package boundaries

Keep the SDK integration in an application-private protocol adapter inside
`apps/mcp` (candidate `src/adapters/protocol`). It owns SDK registration,
schema adaptation, negotiation, dispatch, MCP-specific resource metadata,
serialization and protocol error mapping. The application composes that
adapter, private Gateway transport and executable lifecycle. The Gateway
owns trusted binding, operation-to-permission policy and execution.
No separate SDK workspace or generic provider abstraction. Keep MCP App
build/presentation dependencies with the protocol host, never Gateway.

Select a minimal technical workspace
`packages/adapters/mcp/execution-contract` (candidate public name
`@architecture/mcp-execution-contract`), adjacent to the existing
`packages/adapters/mcp/resource`. ADR-0009 permits this specialized
integration grouping; it does not make MCP a bounded context. The 3C+
spike exercised real consumers of reference, input and outcome validators
on both sides. Gateway owns the execution interface semantics. The existing
`@architecture/mcp-resource` remains the public descriptor and permission-code
owner.

Export only closed operation names, strict input/result schemas, opaque
reference validation and typed outcomes needed by both consumers.
Reuse the repository's existing Zod validation convention where useful.
Keep trusted parsing, header/metadata projection, permission selection,
SQL, IAM rules, orchestration, HTTP framing and mTLS implementations
outside the contract. No domain entities, general dispatcher or trusted
caller-supplied actor. No private cross-application imports. One root
public export is sufficient; internal organization remains local.

The consume request contains only the opaque reference (strict object).
Gateway retrieves the original operation and arguments. Validate request
and returned outcome at runtime. Operation-specific success is bootstrap
acknowledgement, account summary, preference snapshot or confirmed
preference state. Preserve the existing accountSummary, preferenceState
and preferenceSnapshot semantics from mcp-tool-contract.ts; do not impose
new username or channel constraints from synthetic fixtures. Distinguish
missing/unusable credential, recoverable insufficient permission,
nonrecoverable refusal, expected account-summary unavailability and
unexpected technical/dependency failure, including post-admission failure.
No internal actor IDs, raw exceptions, scope lists, credentials or arbitrary
challenge URLs. A recovery hint must follow the genuine IAM decision for
the bound permission, not an arbitrary supplied string. Developer selects
precise discriminants within these semantics.

Verify module import restrictions, contract exports, transitive runtime
dependency graph and image contents. SDK imports/types stay in private
protocol/presentation adapters and focused tests. Gateway should have no
SDK dependency; any indispensable narrow public validation dependency
needs explicit justification as trusted code. No privileged persistence
or key dependencies in the isolated host. Module/package isolation is not
process/secret/network isolation. SDK replacement requires protocol, App,
OAuth and workload-boundary compatibility evidence.

## 2. Functional baseline and operation catalog

The existing public resource URI, protected-resource metadata, bootstrap
scope, tool names, partial consent, error classification and text/interactive
parity remain governed by SF-MCP-001 and TD-MCP-001.

| Trusted operation | Required permission | Input/result boundary |
| --- | --- | --- |
| Protected bootstrap (`initialize`, `server/discover`) | `notifications.preferences.read` | Admission only; existing negotiation, no business mutation |
| `get_my_account` | `account.read` | Strict empty arguments; username or masked fallback, optional email verification state, creation date |
| `get_notification_preferences` | `notifications.preferences.read` | Strict empty arguments; email/Slack/SMS effective states with enabled defaults, advisory `notifications.preferences.write` result |
| `set_notification_preference` | `notifications.preferences.write` | Exactly one supported channel and desired boolean; confirmed state |

Baseline `handlePost` serves `tools/list`, `resources/list`,
`resources/read`, `ping` and `notifications/initialized` without
business admission, subject to existing ingress and protocol checks.
Protected-resource metadata is public. Preserve those distinctions.
Malformed/unknown tools are rejected by the existing preparation path;
do not turn them into bootstrap admissions. Inspect the actual route
fixtures for exact error precedence and transport semantics.

No additional tool, generic use-case selector, delegated administrator,
machine identity or new step-up policy is included. The Gateway owns
authoritative permission lookup, allowed operations and validated business
arguments; the protocol adapter owns presentation and maps the closed
execution contract to SDK schemas and descriptors. The protocol host cannot
define effective permissions or widen execution. Notifications owns
preference semantics and IAM owns eligibility and account queries.

## 3. Trusted business binding and ordinary protocol validation

Preserve the 32 KiB JSON POST profile, original six-second request budget,
trusted HTTPS proxy, Host/Origin checks, supported stateless legacy/modern
eras and single JSON-RPC message. Normal SDK negotiation, routing,
validation and serialization remain in the private adapter. The
[3C+ delta](https://github.com/Oxelio/nolia-platform/blob/e8e6304aa0eae408e4f2e111ea1675cc5719b71e/scripts/spikes/mcp-runtime-3c-plus/README.md)
demonstrated both eras using SDK 2.4.0, including encoded modern Mcp-Name
and weighted, case-insensitive Accept. Use public SDK interfaces. Do not
copy the obsolete 3D validator or build a second protocol engine.

Gateway captures the original external credential and validates ingress,
raw singleton security-relevant header multiplicity, UTF-8/JSON grammar,
one unambiguous supported operation and immutable strict arguments.
Reject duplicate decoded JSON member names, including escaped spellings,
before binding; enforce size and parser resource bounds without ambiguous
normalization. Use a standard parser and narrowly justified duplicate-
member check, qualified against valid and adversarial JSON. Do not create
a business slot for invalid/unknown tools, public metadata, public
discovery or ping. Protected initialize/server-discover use a distinct
admission-only slot.

Apply approved SF-MCP-001 section 9 and AC-14/AC-15:
- Tool admission occurs only when the normal registered tool callback
  consumes the bound invocation. Otherwise-bindable calls rejected before
  that callback return a sanitized protocol rejection (unsupported legacy
  version: HTTP 400), without IAM admission, OAuth challenge or
  delegated-authorization-denied Audit.
- Repeated Authorization header lines are HTTP 400 before binding/admission,
  without challenge or denial fact. Never select or forward a credential
  from repeated lines. Ordinary single missing/malformed/unusable
  presentations retain existing handling.
- Actual admission preserves 401/403/503 and genuine denial Audit.
  Protected bootstrap retains the admission-only factory path; do not
  generalize tool precedence to malformed bootstrap.

Reconstruct allowed wire fields rather than forward raw headers/body.
Allow normalized Accept/content-type and required MCP routing/version
headers; preserve original protocol correlation and necessary per-method
parameters. For initialization/discovery preserve required version, client
info and capabilities; for tools preserve name and exact bound arguments;
for resource/list preserve required URI/cursor where applicable. Forward
only required standard metadata and MCP App capability information.
Projection must not turn a malformed supported field into a valid one.
Only discard extensions verified irrelevant to the supported profile.
The spike's broad metadata projection is experimental, not an approved
production allowlist. Qualify malformed bootstrap, routing mismatches,
optional metadata, unsupported extensions and header normalization across
Nginx/Node. Enforce P2 at the trusted edge if ingress coalesces repeated
lines; normalized single-value access does not prove uniqueness. Combined
ambiguous credentials must fail closed; additional observable dispositions
outside P1/P2 require owner assessment.

A conforming host must not dispatch after SDK rejection. The accepted
R11 malicious-peer premature-consumption limitation is unchanged.
F1's prior encoded-name and weighted-Accept gaps are demonstrated,
and P1/P2 approved. Remaining focused preparation verification: final
ingress/metadata profile and malformed bootstrap differential. No repeat
of the full 3D or 3C+ spike is required.

## 4. Request-local invocation and private callback

Use Gateway-initiated sanitized request and a separate fixed private
authenticated consume endpoint on the originating Gateway. The SDK's
ordinary tool handler awaits the typed callback result; protected bootstrap
uses the admission-only callback from its normal factory. The 3C+ delta
demonstrated this over loopback mTLS with a separate SDK child and two
distinct Gateway stores and peer identities. Select mTLS for private
exchanges, no peer-supplied destination or mutation retry.

Use a bounded process-local slot store and 256-bit random opaque
references. Store frozen operation and arguments, original credential,
originating instance, peer binding, original local monotonic deadline,
cancellation and consumption state. Callback body is exactly the reference.
Reject unknown, missing, expired, cancelled or consumed slots, unknown
peers and wrong origin. Consume synchronously before admission; no rearming
on refusal or error. Release state after terminal response, timeout or
disconnect; maintain independent execution-count limits until work actually
settles. No distributed invocation store.

```text
Bound -> Consumed -> Admitting -> Executing -> Terminal
  |         |
  +---------+-> Expired / Cancelled / Failed
```

The origin owns immutable intent per slot and at-most-once consumption.
Same-origin malicious peers can observe multiple legitimate live references
and consume them in arbitrary order; no stronger exchange-label or
scheduling guarantee is established. A wrong-instance reference cannot
reach another origin's store through that listener. Workload authentication
is not delegated authority. Reject new admission after original deadline/
cancellation; admitted work may complete under FR-16. Timeout does not imply
rollback. No automatic mutation retry or external exactly-once claim.

Default deployment starts one Gateway and one host. Keep explicit
instance-specific private endpoint and peer-identity configuration.
Additional replicas require distinct workload identities and fixed
authenticated origin-to-callback mappings provisioned before traffic,
not a load-balanced callback service or request-supplied address.
The host chooses the configured origin endpoint from verified Gateway
peer identity. Match service destination certificate identity and allowed
caller identity on each hop. Drain ingress, cease reserving slots, finish
or cancel within shutdown budget, then replace. Stale endpoint, trust
mismatch or lost state fails closed. A replacement must not adopt another
live instance's state or retry a mutation. Qualify actual separate Gateway
processes and restart/drain before relying on multi-instance behavior.

Propagate capped remaining request budget; monotonic clocks are process
local. Gateway enforces original deadline through admission and response;
host enforces its local cap. No held external bearer, cookie, OAuth key,
database secret or raw credential state crosses to host. User-supplied
allowed strings may contain secrets; no automatic detection claim.
Redact and bound diagnostics.

F2 is resolved for the experimental mechanism. Actual deployment endpoints,
certificate, effective network, real IAM and resource qualification
remain evidence governed by sections 6–10.

## 5. Typed outcomes and normal SDK responses

Keep the existing finite stateless profile: SDK-generated legacy SSE and
modern JSON, no independent GET stream, resumability or open-ended
server-initiated session. Current operations and built static App fit a
finite response. The spike demonstrated pinned clients in both tested
eras, ordinary SDK registration/discovery/dispatch and one explicit
Chromium App write. Preserve original correlation and equivalent structured,
text and App results. Additional incremental progress or long-lived
streams require future design if needed.

Select bounded complete-response buffering for the current profile.
The private adapter reads finite SDK responses under a byte/time cap
and defers HTTP header commit until outcome or terminal SDK rejection.
A narrow adapter-local mapping preserves error/challenge behavior.
Successful frames come from the SDK, not a second formatter. Legacy SSE
may yield headers before callback settlement; never commit 200 merely
because of early SSE headers. Maintain the existing admitted legacy
tool failure representation where applicable and modern HTTP 503 technical
mapping. Distinguish admission dependency failure from post-admission
operation failure. No second IAM evaluation or retry to recover a response.

Gateway relays only allowed status, media type, bounded response bytes
and necessary safe headers. Permit an OAuth challenge only for appropriate
401/403 outcomes, with canonical resource metadata and permitted scope/
error forms; no arbitrary challenge destination, redirects, hop-by-hop
headers or generic proxy. This is a bounded transport guard, not independent
wire-result verification. Invalid peer response or pre-commit timeout
becomes sanitized technical failure. After public response commit, do
not change HTTP status or retry; terminate failed transfer. Enforce
backpressure and final socket write/drain within original request budget
and disconnect cleanup. A committed mutation may survive delivery failure.

Initial response cap is 1 MiB per exchange, exercised with the built App
and envelope; source byte size alone is not proof of serialized fit.
Bound private response headers/framing too. Limit concurrent buffers and
copies on both hops; no unbounded arrayBuffer or queue. Qualify maximum
serialized App size, slow/aborted clients, first-response latency, byte
ceiling and concurrent memory before release. If supported hosted clients
require incremental streaming, surface compatibility and revisit policy.

A compromised host may falsify responses, discovery, challenge content
or App presentation within allowed surface and observe permitted data.
Actual effects and authentic Audit remain Gateway-controlled. Future
sensitive actions cannot rely solely on untrusted presentation where
independent proof is required. No claim of external wire truth.

F3 is demonstrated for finite legacy SSE/modern JSON, normal challenges/
failures and the App. Finite buffering policy is selected for preparation;
final profile, response-commit and bound qualification remain tracked.
No second general formatter or 3D integrity guarantee.

## 6. Admission, execution and persistence

Reuse `createOAuthResourceAdmission`, provider-independent token
resolution and existing IAM authority. Resolve opaque credential and family
lineage, evaluate current account, client, grant, scope and effective
entitlements within the existing bounded shared transaction. Preserve
generation/revocation/epoch semantics at their existing owner boundaries;
do not add a competing authority calculation. Admission must be committed
before dispatch. Keep the existing shared/exclusive administrative fence
and FR-16 ordering: an admitted operation may finish after later revocation;
revocation ordered before admission prevents a new operation. No distributed
transaction, no permission caching or new stronger functional atomicity
promise. Technical failures remain separate from expected denials.

Compose only required application operations and adapters. Prefer an
IAM-owned narrow account projection/construction seam; avoid full IAM
composition with dummy password/MFA/session dependencies. Reuse Notifications
preference read/update use cases and repository. Existing IAM Audit bridge
records authentic refusals with verified attribution; no protocol-host-controlled
event topic or payload. Keep unrelated first-party and durable behavior.

## 7. Runtime access and custody

Extend existing preparation/preflight/inventory with a fourth restricted
PostgreSQL login for Gateway, not protocol host. Source-grounded target
inventory uses actual admission, preference and Audit query paths and
the intended narrow IAM account projection.

| Table | Target access / query purpose |
| --- | --- |
| iam_users | SELECT id, status, created_at; eligibility and minimal creation projection |
| iam_login_identities | SELECT user_id, kind, normalized_value, verification_status; username and email presence/verification |
| iam_delegated_clients | SELECT id, public_id, display_name, redirect_uris, enabled, revision, policies; existing reader hydrates client |
| iam_delegated_grants | SELECT id, account_id, client_id, resource_id, authorized_at, permissions, revoked_at |
| iam_delegated_account_epochs | SELECT account_id, epoch |
| iam_delegated_tuple_epochs | SELECT account_id, client_id, resource_id, epoch |
| iam_oauth_families | SELECT id, account_id, client_id, grant_id, authority, expires_at, revoked |
| iam_oauth_access_tokens | SELECT id, account_id, family_id, payload, expires_at |
| iam_security_config_revisions | SELECT existing configurationColumns inventory; published reader currently selects complete revision |
| notification_preferences | SELECT and INSERT user_id, channel, enabled, updated_at; UPDATE enabled, updated_at only |
| messaging_outbox | INSERT existing outboxColumns inventory; SELECT id only for conflict target/technical need; no payload reads, lease/update/delete |
| kysely_migration | SELECT name for existing preflight |
| All other tables and DDL | None |

Use existing inventory symbols and mechanism. KyselyAccessTokenStore
findAccessToken/findActiveFamily, KyselyDelegatedAuthorizationTransaction
read methods and createOAuthResourceAdmission establish the query graph.
The shared boundedTransaction is READ ONLY with shared advisory lock,
and lock/statement/transaction caps 500/2000/4000 ms clamped by deadline.
No IAM UPDATE is justified by this path. Nearby FOR UPDATE is exclusive
lifecycle/consent, not MCP admission.

Current GetCurrentAccount selects all user columns and full identifier
values including email; it cannot operate under the narrow user-column
target unchanged. Establish an IAM-owned narrow read projection and public
construction seam for this existing approved capability, preserving
account summary semantics and not duplicating IAM policy. Retrieve only
username value, email existence/verification and creation date required
by the result. No generic repository framework. Column privileges on
normalized_value still permit a compromised trusted Gateway to read
other identity values; no per-row/per-kind confinement claim.
Reuse Notifications use cases and repository upsert; unchanged
preferences remain no-ops.

For genuine admission denial, compose IamAuditSecurityEventRecorder,
published policy reader, AcceptAuditEntryUseCase and existing Outbox
writer. No direct audit_events writes, generic event API, claim/dispatch
or arbitrary peer-provided Audit fields. Writer inserts outboxColumns
and ON CONFLICT(id) DO NOTHING; confirm actual minimum id SELECT
requirement in restricted-login tests. Purpose-limited application path,
not database topic-level grant: a compromised Gateway with INSERT rights
is not restricted to Audit topic by column privileges alone. Preserve
durable acceptance and explicit event-loss policy.

Verify exact SQL including configuration/preflight queries on candidate
and real restricted roles; this inventory is not executed privilege
evidence. Remove API ordinary token/family reads and key configuration
only after proving no remaining required reads. Preserve its IAM
lifecycle, revocation, erasure, cascades and resource catalog. No protocol
host DB identity. No owner role or inherited broad grants.

OAuth and Gateway alone receive DELEGATED_OAUTH_ACCESS_TOKEN_KEYS.
Keep token format and active/previous ring semantics: provision [old,new]
on readers before issuer writes [new,old], align Gateway order, then
retire old only after expiry or explicitly authorized transition.
OAuth retains private artifact/binding/cookie/signing keys. No reset.
API/OAuth/Gateway share non-secret resource identity as required, separate
from host-specific proxy settings. Host receives only required protocol
config and workload credentials. Neither MCP runtime needs Redis, SMTP
or provider secrets.

## 8. Transport and operations

Preserve one logical public resource and exact metadata path. Web/Nginx
routes only `/mcp` and `/.well-known/oauth-protected-resource/mcp` to
Gateway, never directly to host or private consume route. Preserve API
and OAuth routes, trusted HTTPS last hop, exact Host/Origin and redacted
logging. Keep resource catalog consistency when enabled/disabled;
stop/outage is not grant revocation.

### Private transport and workload identity

Use the fixed per-origin mTLS exchange of section 4. Provision distinct
leaf private keys and workload certificate identities per instance with
explicit allowed peers and endpoint mappings. Verify chain and expected
identity in both directions. Unknown, expired and mismatched identities
fail closed. Keep CA private keys outside runtime containers; mount leaf
keys and trust material read-only using runtime secret provisioning.
Do not share issuer/token keys with host.

Use operator-managed issuance and renewal for this coordinated deployment,
not a new certificate service. Prepare successor trust anchors before
switching leaves; rotate by controlled drain/restart, verify both peers,
then retire old anchors/identities. On suspected compromised identity
remove it from allowed peers, stop affected traffic and reissue credentials;
rotate CA trust if root compromised. No instantaneous revocation claim.
Validate expiry, trust rollover, wrong peer, route loss and replacement.
Exact certificate tooling and validity settings remain release
configuration/runbook preparation work; never commit real keys.

### Network and workload boundary

Use ingress network for Web/Gateway, private exchange network for
Gateway/host, and necessary Gateway/database network. Host joins only
exchange network. Do not put all services on same Compose default
network. Gateway/host have no published host ports in hardened deployment;
no path from host to DB, Redis, API/OAuth private listeners, providers or
host administration. Current docker-compose.yml exposes development
database/Redis/API/Mailpit ports; distinguish local-only overrides and
verify host-gateway bypass paths, not just network names. Avoid unrelated
topology refactoring but block paths defeating MCP isolation.
Non-root, drop capabilities, no-new-privileges, read-only root, bounded
scratch, no host socket/mount or unnecessary egress. Separate image
dependency closures and secrets.

### Initial resource envelope

These are conservative technical starting bounds, not measured capacity.

| Bound | Initial value / policy |
| --- | --- |
| External body | Existing 32 KiB |
| External deadline | Existing six seconds, including final response write/abort |
| Private projected request | 64 KiB including envelope/allowed headers, subject to valid-profile qualification |
| Consume request / typed response | 256 bytes / 16 KiB, validate actual schemas |
| Finite response | 1 MiB per exchange, separate bounded HTTP headers |
| Public exchanges / slots per Gateway | 8 maximum; no unbounded waiting |
| Protocol exchanges per host | 8 total across configured peers |
| DB pool / concurrent trusted execution per Gateway | 4 / at most 4; bounded acquisition within deadline |
| Transaction | Existing shared-fence caps clamped to remaining deadline |
| Shutdown | Drain/cancel within 15-second supervisor budget; 20-second stop grace |
| Container starting envelope | 1 CPU, 512 MiB memory, 128 PIDs each; validate actual workload |

Bound private connections, headers, parsing, body copies, diagnostics and
final socket buffers. At eight exchanges, one 1 MiB copy each is 8 MiB
per component; actual memory includes additional copies, SDK objects
and base runtime, not a heap/RSS estimate. Measure serialization,
slow clients and overload. Return sanitized temporary failure on rejected
capacity without business denial. Keep active execution accounting after
disconnect until work settles. Do not create new business quotas.

Existing DB pools API 10, OAuth 4, Worker 4, plus Gateway 4 give 22
maximum application connections for one of each; include preparation,
reserved/operator connections and replicas. Host has no pool.
Validate acquisition, transaction and post-admission operations within
remaining deadline. Shared fence timeout alone is not a request budget.

### Lifecycle and readiness

Validate configuration, workload keys/certificates, restricted DB identity,
schema/privileges and published policy before Gateway ready. Host verifies
configuration, App artifact and workload credentials. Health probes do not
consume delegated authority. Distinguish local liveness from dependency
readiness; avoid restart storms on peer outage. Disabled MCP must not
prevent Web/API startup. Independent cold existing-token admission with
API/OAuth stopped remains required given ingress, Gateway, host and
PostgreSQL. Worker outage retains durable Outbox effects. Issuance/refresh
keep existing prerequisites; sign-in/consent may need API. Qualify actual
capacity, health, ingress DNS replacement, connection draining and
secret/network isolation before release.

## 9. Cutover and compatibility

Use one coordinated source release and preparation step; no arbitrary
mixed-version support. Include both MCP images in the candidate and retain
the prior coherent image/config/role set for recovery. Provision the
additional login and private identities before starting the pair; quiesce
affected runtimes during privilege/custody reconciliation. Verify all four
privileged logins via preparation/preflight and no host DB identity. Preserve existing token format, resource URI,
grants, family/access-token state, issuer-private state, first-party
sessions, IAM and Outbox data. No reset or destructive data change is
authorized. Inventory and verify a recoverable snapshot and coherent
image/config/role set, quiesce affected runtimes, reconcile privileges,
run preparation/preflight, start target runtimes, verify ingress and
existing-token admission, issuance/refresh, revocation and Worker progress.
Rollback is an operator-controlled coherent deployment/privilege recovery,
not permanent parallel code. Stop new traffic and drain the pair; restore
compatible previous API admission grants and access-token reader config
only for intentional rollback to the old coherent release, restore routing
and verify IAM/credential/Outbox state. Do not restore an older snapshot over
subsequent valid business effects merely to reverse deployment. Any required
data restore needs explicit recovery authorization. No credential reset flag. Remove embedded routes, dependencies, keys,
obsolete embedded compatibility path and unused admission composition from API. Migrate
synthetic OAuth harness and affected tests to actual new boundaries.
Keep current architecture documents unchanged until target effective.

## 10. Validation plan and readiness boundary

Follow [Testing and verification](../development/testing.md), candidate-
bound evidence, and separate Code, Architecture, Functional Compliance
and security reviews. Preserve existing hosted-client limitations and
real-account activation gates. Minimum evidence map:

| Boundary | Evidence |
| --- | --- |
| Pre-Readiness profile closure | Published 3C+ delta and approved P1/P2; close final metadata, malformed bootstrap and trusted ingress header normalization, finite response bounds/commit compatibility and exact query/configuration inventory; targeted evidence only where required |
| Request state | Race consumption, swap/forge/expire/cancel/restart; no repeated effect; bounded memory and time |
| Functional | Existing three tools, partial grants, advisory permission, explicit desired state, approved projections, text/App parity, correct challenge/refusal/failure, P1/P2 including genuine denial Audit |
| Security | Two synthetic accounts; invalid/expired/revoked/wrong audience credentials; current permission generations; both revocation orderings; malicious tool/argument/metadata changes; no held bearer or unapproved private data in protocol-host input/logs; document premature consumption and response forgery as residual |
| Persistence | Real restricted logins and negative privilege tests; no API ordinary access-token reads; no protocol-host SQL/Outbox; erasure, revocation and Audit regression |
| Transport | Actual peers/certificates and distinct Gateway instances, wrong peer/origin, restart/drain and stale route, ingress repeated Authorization, bounded finite response/commit and backpressure, effective network access; no generic proxy |
| Operations | Cold startup with API/OAuth stopped, independently stop/restart/recreate MCP components, disabled mode, bounded overload, dependency loss, clean cutover retaining credentials, no legacy |
| Dependency isolation | SDK-specific types and imports confined to private protocol adapter and focused tests; validate shared contract exports where applicable, no privileged packages in protocol runtime graph/image, no private cross-app imports; focused adapter contract tests |
| Delivery | Workspace build/typechecks/lint/tests/coverage, applicable real integration tests and smoke, documentation links/format, coordinated image/release and architecture owner synchronization |

Run smallest sufficient affected checks during iteration and mandatory
repository CI on exact candidate. Skipped tests are not evidence. Do not
activate real accounts or expose future sensitive operations on synthetic
success.

## 11. Preparation status

The original [3D feasibility report](https://github.com/Oxelio/nolia-platform/blob/d2ad8525fdccf051ed266f8905429b93bbebc904/scripts/spikes/mcp-runtime/README.md)
is historical rationale, not current requirements. The published
[3C+ delta](https://github.com/Oxelio/nolia-platform/tree/e8e6304aa0eae408e4f2e111ea1675cc5719b71e/scripts/spikes/mcp-runtime-3c-plus)
on baseline bf4e46ae1ba391941b66e8ec63f9456380d68b2b, SDK 2.4.0,
records 19 experimental, 15 differential and 27 baseline checks passing.
Reviewed source/output and commit comparison; no independent rerun or
hash recomputation. Two Gateway objects shared a parent process; actual
SDK ran in a child with loopback mTLS. No production isolation claim.

| Blocker | Current disposition |
| --- | --- |
| F1 | PARTIALLY RESOLVED. Mechanism and identified encoded-name/Accept gaps demonstrated; P1/P2 approved. Final ingress/header and metadata profile, malformed bootstrap differential remain. |
| F2 | RESOLVED for experimental mechanism. Fixed authenticated origin callback and one-shot binding demonstrated. Actual multi-instance, IAM/SQL and deployment qualification remain downstream evidence. |
| F3 | PARTIALLY RESOLVED. Finite ordinary SDK responses demonstrated; bounded full buffering selected. Final response commit, limits and compatibility/profile qualification remain. |

Preparation now selects private adapter, minimal contract workspace,
per-origin mTLS, finite buffering, narrow query/grant target and initial
resource envelope. These are technical choices, not new functional or
structural approvals. Before Readiness: close remaining F1/F3 profile
questions with targeted evidence; confirm actual query/preflight inventory
and IAM projection seam; specify concrete listener/peer configuration,
certificate tooling/rotation and capacity configuration; finalize
coordinated cutover/recovery and executable validation plan. Distinguish
design completeness from implementation/validation of actual roles,
images, network and hosted clients. Escalate any new functional or
structural conflict to its owner.

Candidate implementation sequence: closed contract and trusted binding;
narrow IAM/Notifications/Audit composition and exact privilege inventory;
private adapter/runtime and authenticated callback; API removal and
coordinated ingress/config/build/cutover; negative and cross-process
validation plus effective-architecture documentation synchronization.
Not an authorized Task plan. Technical Planner establishes Tasks after
design sufficiency. No Ready or Implementing until preparation blockers
and Readiness Review are satisfied.
