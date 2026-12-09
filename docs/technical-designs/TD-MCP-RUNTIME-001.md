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
Sections 3–5 specify the focused feasibility delta (F1–F3 revised below).
The [structural acceptance](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7524782442)
and [scoped private adapter amendment acceptance](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7537996611)
permit preparation, not production implementation or Readiness.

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
serialization and protocol error mapping. `apps/mcp` selects/configures
the adapter and composes private transport (candidate private gateway-client
adapter); it owns executable lifecycle. No separate SDK workspace is
required. Apply the existing module/import conventions and keep local
implementation choices proportional. A future extraction requires a
concrete architectural boundary need, not a technology name alone.
The browser-side MCP App artifact and extension dependencies should remain
in a focused presentation/build boundary with no privileged server imports.
Do not place browser runtime dependencies in Gateway.

The shared public resource descriptor `@architecture/mcp-resource` retains
its existing purpose. A narrow, closed execution contract is required by
the two runtimes. Prefer a minimal shared technical contract workspace
if actual shared schemas and ownership warrant it; determine placement
under ADR-0009 conventions in Preparing, without broadening the shared
resource descriptor. The Gateway owns the execution interface semantics.
The shared contract contains only agreed operation identifiers, runtime
validation schemas, invocation references and typed outcomes necessary
at this boundary. It is not a runtime, application service, shared domain
model or IAM policy owner. TypeScript types alone are not network input
validation. The Gateway owns the authoritative interpretation
and permission mapping; the SDK uses compatible descriptors, never
supplies trusted authority. Prefer one source of truth for shared schemas.
SDK types such as CallToolResult, ToolAnnotations, RequestId and McpServer
must not leak into this execution contract or application APIs. Transport
DTOs and technical failure mapping belong at their adapter boundaries.
Prefer no SDK in Gateway; any indispensable narrow public validation
dependency is explicitly justified and part of the trusted computing base.
No private SDK imports, generic provider interface, alternate SDK or
speculative switching framework. No private cross-application imports.

Verify local module import restrictions, shared contract exports where
applicable, allowed dependency directions, production dependency graph
(including transitive dependencies) and actual image contents. Confine SDK
imports to the private protocol adapter and focused tests, with browser
extension dependencies at their presentation boundary. Protocol host may
not import privileged persistence or key adapters. Module/package isolation
is not process/secret/network isolation; prove the latter separately.
Replacement of the SDK requires protocol and security compatibility tests,
not a change to domain contracts.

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

Preserve the existing public profile (bounded 32 KiB JSON POSTs, six-second
request budget, trusted HTTPS proxy, Host/Origin checks, single JSON-RPC
message and supported stateless legacy/modern eras). The baseline owns
existing compatibility and errors; removal of legacy application code
does not remove approved external protocol compatibility.

Use the actual pinned SDK 2.4.0 and public APIs for normal negotiation,
envelope/parameter validation, method routing, dispatch and serialization.
Do not recreate the full SDK in Gateway. Its factory callback is not
evidence of completion of all SDK checks. Baseline sources include
`apps/api/src/adapters/mcp/mcp.routes.ts`, `mcp-tool-contract.ts`,
`mcp-authorization.ts`, `mcp-tool-policy.ts`, `mcp-tools.ts` and
`mcp.routes.spec.ts`. See the exact
[3D spike report](https://github.com/Oxelio/nolia-platform/blob/d2ad8525fdccf051ed266f8905429b93bbebc904/scripts/spikes/mcp-runtime/README.md)
for installed SDK source and compatibility findings.

Gateway performs trusted ingress/size/media and security-relevant header
multiplicity checks, captures the presented credential without forwarding
it, and parses the original bounded request to an unambiguous supported
business operation and immutable strictly validated arguments. Reject
ambiguous/unsupported business requests for execution; do not treat a
peer assertion or ambiguous JSON as trusted intent. Define a duplicate
member policy and confirm actual parser behavior before binding. Bind
only a valid closed intent; never create a mutation slot for discovery,
ping or an unrecognized tool. Keep protected bootstrap admission-only,
with its existing permission, and public metadata/discovery handling
according to the baseline. Use normal SDK validation for remaining
protocol revision, negotiation, routing-header/name encoding, capabilities
and method-specific wire rules. Keep the two interpretations of business
arguments consistent by shared closed schemas and differential tests.
The Gateway is not required to reproduce every SDK-only protocol check
under the accepted threat model.

A conforming host must not dispatch a business mutation after SDK rejection.
A compromised host may prematurely consume a live bound intent whose
remaining SDK-only checks would reject it; this is the accepted R11
residual, not normal behavior or permission to weaken trusted binding.
The original spike identified valid encoded Mcp-Name and weighted Accept
cases rejected by its closed validator. Do not import that validator as
production code. Establish these cases with normal SDK handling. Examine
baseline factory-stage admission preceding legacy transport rejection:
compare valid/malformed requests with absent, invalid and insufficient
credentials, challenge precedence, genuine Audit attribution and mutation
counts. Resolve differences with the relevant functional owner when
observable behavior would change; do not fabricate admission or Audit
to reproduce an incidental implementation detail.

**F1 revised — business binding and honest SDK compatibility:** executable
differential proof for the bounded trusted parser, operation/argument
mapping, sanitized request reconstruction and normal SDK callback/boot
path, including malformed/ambiguous inputs and the two identified gaps.
No full independent SDK validator requirement remains.

## 4. Request-local invocation and private callback

Gateway initiates the sanitized protocol exchange. The normal registered
SDK tool handler invokes a fixed, private authenticated callback to the
originating Gateway and awaits a typed outcome. Bootstrap uses a closed
admission-only contract where required; a discovery-only operation
cannot be promoted into a mutation. Callback input has no arbitrary
destination, actor, permission or argument override. Select and verify
the actual callback topology and origin-instance routing in the spike;
mTLS is the candidate, not proof of request affinity. The previous
receipt-only experiment did not exercise this round trip.

The Gateway keeps bounded in-memory state for the lifetime of the external
request: cryptographically unpredictable reference (candidate 256 bits),
originating instance/exchange, original correlation, credential context,
closed operation discriminant, immutable validated arguments, monotonic
expiry and consumption state. An opaque reference is not reusable user
authority. Bind each reference to the correct live invocation and private
peer context; do not use externally supplied request IDs or peer-provided
operation fields as authority. A callback for another reference, wrong
peer, wrong request context, missing or expired state, or an already
consumed slot must fail closed. Explicitly analyze how exchange binding
is enforced with concurrent requests and multiple Gateway instances.
A malicious host that observes multiple legitimate live slots may attempt
to consume each; no claim that its internal scheduling or request labels
can be trusted. The guarantee is the immutable original intent per slot
and at-most-once consumption, not that a compromised host obeys callback
timing.

Candidate state progression:

```text
Bound -> Consumed -> Admitting -> Executing -> Terminal
  |         |
  +---------+-> Expired / Cancelled / Failed
```

Consume atomically before an admission/dispatch attempt, without an
intervening asynchronous step and without rearming on failure. Clear
state on completion/disconnect/expiry; bounded memory, request concurrency
and deadlines. The originating Gateway alone owns transitions. Local
monotonic clocks are not portable across processes; propagate only capped
remaining budget and enforce the original deadline at Gateway. Reject
new admissions after expiry/cancellation; admitted operations follow
existing FR-16 ordering. A timeout does not prove rollback. No automatic
mutation retries, durable invocation store or external exactly-once claim.

Explicitly reconstruct protocol-host input from allowed necessary
transport fields, normalized envelope/arguments and permitted metadata.
Never forward raw Authorization, cookies, OAuth keys, unrelated headers,
arbitrary callback URLs or raw credential state. Retain needed wire
semantics and correlation without treating JSON-RPC identifiers as
internal authority. No claim to identify arbitrary strings containing
secrets. Check header/metadata sanitization and logs. A future operation
with sensitive inputs or results needs its own approved confidentiality
and confirmation design.

**F2 revised — real callback:** extend the proven synthetic one-shot
mechanism to the normal SDK handler awaiting a typed Gateway outcome
over an authenticated private exchange. Demonstrate origin affinity,
reference substitution and concurrent races, duplicate, expiry,
cancellation, lost state, wrong peer, bounded budgets and no held external
bearer forwarding. Use synthetic data, not production IAM. If exchange
binding cannot meet the accepted target without a structural change,
return to Architecture Design.

## 5. Typed outcomes and normal SDK responses

Gateway is authoritative for admission, actual business effect, minimal
result, authentic refusal and technical failure. A closed discriminated
contract conveys only permitted operation-specific data, denial category
and sanitized failure information (no raw exception, account internals,
credentials or arbitrary event payload). The SDK adapter maps that
outcome to existing protocol results, status, challenges and text/App
representation, preserving correlation, error classification and normal
JSON/SSE behavior. The exact mapping must be demonstrated in F3, not
assumed possible from the callback alone.

Do not construct a second general response formatter in Gateway. Bound
the permitted outbound HTTP response, status/header surface, response
size, stream duration and connection budget; never allow an arbitrary
network proxy, internal redirect or hop-by-hop header forwarding. For
conforming execution, report confirmed committed effects only and preserve
the existing 401/403 challenge semantics, no authentication challenge on
technical failure, and text/interactive equivalence. Determine whether
the SDK supports the required status/challenge path from a callback or
whether a narrow adapter-owned transport hook is required; avoid a
general wire engine. Static catalog and App use versioned approved
descriptors/artifact and existing sandbox restrictions in normal execution.

A compromised host can falsify success/refusal, challenges, metadata,
resource or presentation and disclose permitted results. A false success
does not create a real business effect or authentic Audit record. Gateway
does not claim externally authoritative wire integrity under host
compromise. Future sensitive actions requiring independent confirmation
or proof of result must establish it outside the compromised presentation.

**F3 revised — ordinary SDK response integration:** pinned clients in both
supported eras exercise actual callback outcomes (success, authorization
denials, invalid input and technical errors), bootstrap, list/read and
built App parity; verify bounded transport and error/Audit ordering.
Demonstrate dishonest presentation as an accepted limitation rather than
claiming it is prevented. If correct behavior requires a second protocol
engine or unacceptable trusted SDK expansion, return to Architecture Design.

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

Extend existing PostgreSQL preparation/preflight/inventory for a fourth
runtime identity for Gateway (not protocol host). Candidate inventory,
subject to exact query verification before final design:

| Data | Necessary access |
| --- | --- |
| Account and identity projection | Select only account/status/creation and identity kind, verification, username and necessary predicates; no password/MFA |
| Delegated clients, grants, relevant account/tuple epochs | Read necessary policy/authority columns; no writes |
| OAuth families/access tokens | Read necessary lineage and existing encrypted record columns; no writes |
| Published configuration | Read needed configuration for startup and audit |
| Notification preferences | Read, insert relevant columns; update desired state/timestamp only |
| Outbox | Existing narrow Audit append capability and technical returned identifier |
| Migration inventory | Read required migration names |
| Other data, issuer-private artifacts, pending interactions, DDL | None |

Use explicit column projections where current adapters select all and the
trusted boundary needs less. Confirm exact queries and privileges, including
configuration-reader and Outbox requirements; do not grant full API or
owner role. Verify actual transaction-bound reads and lock modes; PostgreSQL row-locking
queries can require a narrow UPDATE privilege (the existing OAuth role's
`iam_users.updated_at` exception is precedent for a justified technical
permission, not authority to grant writes speculatively). Distinguish shared
advisory-fence coordination from any row-lock permission. Establish the exact
minimal grant set in Preparing and validate with real restricted logins.
Retain API revocation/erasure and cascade behavior, remove ordinary token/
family reads only once verified with real restricted roles. No SQL login
for protocol host; no claim that Gateway compromise is confined per account
merely by a column allowlist.

Only OAuth and Gateway receive access-token key ring. OAuth retains private
artifact/binding/cookie/signing keys. API/OAuth/Gateway share resource
catalog identity/URI/permissions as needed, separate from host-specific
transport configuration; protocol host receives only necessary non-secret
catalog and internal workload credential. No Redis, SMTP or provider
secrets for either MCP component under current capability graph. Reconcile
reader-first key rotation and API credential removal with operations.

## 8. Transport and operations

Preserve one logical public resource and exact metadata path. Web routes
them to Gateway, never directly to protocol host. Candidate private mTLS
uses distinct service identities, verifies both peers and expected
fixed destination/route in each required direction, rejects unrelated
certificates, protects key custody and has explicit issuance, rotation,
expiry and restart procedure. The private callback route must never be
exposed through the public ingress or accept a peer-supplied destination.
Specify instance affinity and bounded concurrent exchanges after the spike.
Workload authentication is not delegated permission. No generic forwarding
or private network proxy.

Use separate ingress, protocol exchange and database/internal networks as
needed. The isolated host joins only its required exchange network. Review
actual Compose bridge membership, default networks, published local ports
and host reachability; a network name or internal flag alone is insufficient
evidence of segmentation. In the standard deployment no host port for
Gateway/protocol host, and no direct reachability to DB, Redis, API/OAuth
private listeners, provider interfaces or host administration from isolated
host. Keep local development overrides explicit and distinct from hardened
deployment claims. Non-root, drop capabilities, no-new-privileges, read-only
root filesystem, bounded scratch, no host socket/mount, no unnecessary
egress; explicit CPU/memory/PIDs, request/concurrency/connection and output
limits. Gateway has its own bounded DB pool, candidate four connections
per instance subject to total capacity; isolated host has none. Account
for API, OAuth, Worker, preparation and operator connection budgets.

Fail closed on invalid config, missing secrets, mismatched peer, expiry,
dependency loss and preflight failure. Keep the Web/API available when
MCP is not configured or stopped; absence/outage is not grant revocation.
Use runtime-specific health/lifecycle and actual DNS/ingress replacement
verification. Existing-token MCP operations must work without API or
OAuth processes, if Gateway, protocol host, PostgreSQL and ingress prerequisites
are available. Issuance/refresh retain their existing prerequisites;
interactive sign-in and consent may need API. Worker outage must not
destroy durable effects. Redact logs, errors and diagnostics.

## 9. Cutover and compatibility

Use one coordinated source release and preparation step; no arbitrary
mixed-version support. Preserve existing token format, resource URI,
grants, family/access-token state, issuer-private state, first-party
sessions, IAM and Outbox data. No reset or destructive data change is
authorized. Inventory and verify a recoverable snapshot and coherent
image/config/role set, quiesce affected runtimes, reconcile privileges,
run preparation/preflight, start target runtimes, verify ingress and
existing-token admission, issuance/refresh, revocation and Worker progress.
Rollback is an operator-controlled coherent deployment/privilege recovery,
not permanent parallel code. Remove embedded routes, dependencies, keys,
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
| Revised F1–F3 pre-Readiness feasibility | Focused delta on exact SDK 2.4.0; ordinary SDK validation and response lifecycle, real authenticated callback, immutable binding, baseline compatibility and explicit residual-risk demonstration; no production code |
| Request state | Race consumption, swap/forge/expire/cancel/restart; no repeated effect; bounded memory and time |
| Functional | Existing three tools, partial grants, advisory permission, explicit desired state, approved projections, text/App parity, correct challenge/refusal/failure |
| Security | Two synthetic accounts; invalid/expired/revoked/wrong audience credentials; current permission generations; both revocation orderings; malicious tool/argument/metadata changes; no held bearer or unapproved private data in protocol-host input/logs; document premature consumption and response forgery as residual |
| Persistence | Real restricted logins and negative privilege tests; no API ordinary access-token reads; no protocol-host SQL/Outbox; erasure, revocation and Audit regression |
| Transport | Actual peers/certificates, invalid peer, bounded response, effective network access; no generic proxy |
| Operations | Cold startup with API/OAuth stopped, independently stop/restart/recreate MCP components, disabled mode, bounded overload, dependency loss, clean cutover retaining credentials, no legacy |
| Dependency isolation | SDK-specific types and imports confined to private protocol adapter and focused tests; validate shared contract exports where applicable, no privileged packages in protocol runtime graph/image, no private cross-app imports; focused adapter contract tests |
| Delivery | Workspace build/typechecks/lint/tests/coverage, applicable real integration tests and smoke, documentation links/format, coordinated image/release and architecture owner synchronization |

Run smallest sufficient affected checks during iteration and mandatory
repository CI on exact candidate. Skipped tests are not evidence. Do not
activate real accounts or expose future sensitive operations on synthetic
success.

## 11. Preparation status

The prior [published feasibility report](https://github.com/Oxelio/nolia-platform/blob/d2ad8525fdccf051ed266f8905429b93bbebc904/scripts/spikes/mcp-runtime/README.md)
reports 110 successful checks, of which 83 are directly captured in
evidence.txt and 27 reported in the report. It used tested baseline
`eaaae28140d63ca8d737ba857c209e4926c7b325` (main differs only by an
ADR-0015 correction), SDK 2.4.0, synthetic credentials and operations.
F2 was resolved for the request-local mechanism, F1/F3 partially resolved
for 3D; the review did not rerun tests. The receipt-only TLS and separate
process evidence is not end-to-end evidence of 3C+. Retain it as
historical rationale, not a second authoritative design.

The new blockers are revised F1–F3 as defined in sections 3–5. Execute a
focused disposable delta using the pinned SDK and existing fixtures,
rather than repeat the obsolete full independent validator/formatter
experiment. No new executable 3C+ evidence has been produced by this
document revision. Resolve exact privileges, callback/affinity, certificate
lifecycle, capacity, migration/recovery and validation details after the
feasibility result. If structural revision is necessary, return to
Architecture Design and obtain acceptance.

Candidate implementation sequence after design closure: SDK-independent
contract and trusted binding; targeted IAM/Notifications/Audit composition
and exact privilege inventory; private protocol adapter and runtime with
private authenticated callback; API removal and coordinated ingress/config/
build/cutover; negative and cross-process validation plus documentation
synchronization. This is not an authorized Task plan. Technical Planner
establishes native Tasks only after upstream design is sufficient.
Do not enter Ready or Implementing while revised F1–F3 or other design
blockers remain unresolved.
