# Technical Design — Request-bound MCP runtime isolation

**Identifier:** TD-MCP-RUNTIME-001

**Artifact status:** Proposed

**Content status:** Proposed Target (not effective Current Truth)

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

This document is a preparation candidate. Sections 3–5 contain a bounded
feasibility question that blocks Readiness. No implementation authorization
or executable evidence is implied.

## 1. Scope and responsibilities

| Boundary | Owns | Must not own |
| --- | --- | --- |
| Web ingress | Canonical HTTPS routing, last-hop identity | Business admission |
| Gateway (working name `apps/mcp-gateway`) | Trusted request, validation, invocation, local admission, application composition, authoritative projection/response | OAuth issuance, first-party sessions, background processing |
| Isolated protocol host (working name `apps/mcp`) | SDK request/transport processing for sanitized input | External bearer custody, SQL identity, app execution, arbitrary response authority |
| API | First-party behavior, IAM administration and resource catalog | Embedded MCP host or ordinary access-token resolution |
| OAuth | Issuer and existing protocol state/maintenance | MCP execution |
| Worker | Existing durable effects | MCP synchronous dispatch |

These are executable composition boundaries, not new bounded contexts.
Retain existing pnpm package ownership and explicit dependency direction.
Shared descriptors and schemas are narrow boundary contracts, not shared
domain models. No private cross-application imports.

## 2. Functional baseline and operation catalog

The existing public resource URI, protected-resource metadata, bootstrap
scope, tool names, partial consent, error classification and text/interactive
parity remain governed by SF-MCP-001 and TD-MCP-001.

| Trusted operation | Required permission | Input/result boundary |
| --- | --- | --- |
| Initialization/discovery bootstrap where currently required | Existing bootstrap permission | Existing protocol negotiation |
| Account summary | `account.read` | No caller subject; identifier/masked fallback, verification state, creation date |
| Preference read | `notifications.preferences.read` | No caller subject; three optional channel states; advisory write permission |
| Preference set | `notifications.preferences.write` | Exactly one supported channel and desired boolean; confirmed state |

Preserve independent permissions and current handling of unauthenticated
metadata, ping, listing, resource and initialized notification methods.
No additional tool, generic use-case selector, delegated administrator,
machine identity or new step-up policy is included. The trusted catalog
owns permission lookup, schemas, mapping and presentation descriptors.
The protocol host cannot define permissions or widen the catalog. Notifications
owns preference semantics and IAM owns eligibility and account queries.

## 3. Trusted request validation

The current API profile uses bounded 32 KiB JSON POSTs, a six-second
request budget, explicit Accept types, canonical Host/Origin and trusted
HTTPS proxy checks, single JSON-RPC messages, and stateless 2025-era and
2026-07-28 handling. Preserve the supported profile and safe errors rather
than equate removal of legacy application code with removal of required
external protocol compatibility.

Source evidence: baseline `apps/api/src/adapters/mcp/mcp.routes.ts`,
`mcp-tool-contract.ts`, `mcp-authorization.ts`, `mcp-tool-policy.ts`,
`mcp-tools.ts` and `mcp.routes.spec.ts`. SDK version 2.4.0 exposes
[public classification](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.4.0/packages/server/src/index.ts),
[request classification](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.4.0/packages/core-internal/src/shared/inboundClassification.ts)
and [request handling](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.4.0/packages/server/src/server/createMcpHandler.ts).
The classifier alone does not establish a dispatchable request. Supported
revision, standard header presence/name agreement, capability and method/
parameter validation have additional stages. The SDK's factory callback
is not proof of completion of all subsequent validation.

Candidate: use supported public SDK parsing/classification/typed validators
where applicable, plus a small explicit validator for the enabled profile
and existing strict tool schemas. No private SDK imports or second general
SDK. Public validation code used in the Gateway becomes trusted code;
the isolated server/transport execution remains separate. Do not claim
containment of defects in shared trusted parser code.

Validate original ingress, header multiplicity, content type, size, Accept,
JSON structure, ambiguity, negotiated era and supported version, method,
envelope/meta, method/name agreement and tool arguments before any effect.
Disallow unknown/unsupported methods or security-relevant features with
no trusted implementation. Avoid two independently interpreted originals:
one trusted normalized invocation owns the operation and typed arguments.
Preserve existing error precedence, sanitized messages, 401/403 challenge
semantics and no challenge on technical failure. A future feature requiring
new protocol or authorization semantics requires its own approved design.

**Feasibility blocker F1:** identify supported public validation APIs and
the smallest complete trusted profile validator; run differential tests
against the pinned SDK and existing route fixtures. In particular establish
header/era checks, malformed meta, parameter and capability checks and
the exact successful callback boundary. A positive classification or
protocol-host acknowledgement cannot waive a missing trusted check.

## 4. Request-local invocation and private channel

Candidate refinement: prefer Gateway-initiated per-request mTLS exchange
and an opaque dispatch receipt returned on that exchange over a separate
protocol-host-initiated callback endpoint. This reduces inbound attack surface,
instance-affinity routing and internal retries. Assess with the actual SDK
before fixing the transport contract. A receipt is an untrusted trigger
for the already validated original request, never evidence of authority.

The Gateway keeps bounded in-memory state for the lifetime of the external
request: random reference, original request correlation, credential context,
closed operation discriminant, immutable validated arguments, monotonic
expiry and consumption state. Generate an unpredictable reference; bind
it to the originating local request and exchange. No caller-supplied actor,
permission, argument overrides, arbitrary URI, use-case name or SQL.

Candidate state progression:

```text
Validated -> Bound -> Consumed -> Admitting -> Executing -> Terminal
              |          |
              +----------+-> Expired / Cancelled / Failed
```

Consume exactly once atomically before an admission/dispatch attempt, with
no reset to reusable state on refusal or error. The originating Gateway
alone owns transitions. Cross-request reference swaps, unknown, consumed
or expired references, connection loss, restart and malformed receipts
fail closed. Local monotonic deadlines are not portable across processes.
The Gateway enforces the original deadline and communicates only a capped
remaining budget; the isolated host applies its own bounded timeout.
Do not start a new mutation after expiry or cancellation; an admitted
operation may finish under existing rules. A transport timeout is not
proof that a committed effect was undone. No automatic mutation retries
or claim of external exactly-once execution.

Construct protocol-host input explicitly from validated required protocol fields,
not by forwarding raw HTTP, arbitrary metadata, cookies, Authorization,
query parameters or headers. Use a request-local correlation identifier
rather than reflecting arbitrary external IDs into internal authority.
Project only operation fields permitted for the current tool; unknown or
sensitive future inputs require explicit design. Never send actual bearer
credentials held by the Gateway or raw account/credential state. Do not
claim that an arbitrary string deliberately submitted by a client can be
recognized as a secret merely from its contents.

**Feasibility blocker F2:** demonstrate a complete SDK dispatch/receipt
exchange using the supported profile and no credential forwarding.
Choose the bounded request/receipt contract, transport/certificate
configuration and instance-binding strategy before finalizing this design.

## 5. Authoritative responses and presentation

Do not transparently proxy protocol-host-supplied status, headers, JSON-RPC
result, SSE events, challenge, content or success indicators. The Gateway
owns external correlation, authoritative errors, confirmed business result
and allowed response framing. The protocol host may at most supply bounded
non-authoritative protocol information; it cannot select a different
result or request ID.

Candidate: synthesize the protected response from the trusted outcome
with a narrow JSON/Streamable HTTP framing adapter (or validate and
reconstruct a strictly bounded protocol-host envelope against that outcome).
Prefer the Gateway not sending business results back to the protocol host at all
if the supported wire profile permits it. Preserve structured and text
results and equivalent challenges. No response bytes implying successful
mutation may be emitted before the authoritative use case succeeds.
Reject unexpected streams/events/fields, mismatches and invalid replies
without interpreting them as business refusals.

Non-protected discovery, tool descriptors and static App resource must
also not become a channel for arbitrary protocol-host-supplied tool definitions,
HTML, scripts or links. Derive or verify content from trusted versioned
catalog and build artifact; do not introduce a generic response proxy.
Preserve existing App restrictions and hosted client gates. A malicious
external client or compromised presentation surface may still misrepresent
intent/results outside the authoritative server boundary.

**Feasibility blocker F3:** demonstrate equivalent bootstrap, error,
legacy SSE/modern JSON response behavior and trusted result integrity with
real pinned SDK/client tests. Determine how much framing and static
content verification is actually required. If a substantial second
protocol engine or trusted full server hosting is required, return to
Architecture Design for scoped acceptance rather than silently changing
ADR-0016.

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
owner role. Existing advisory lock does not require arbitrary IAM writes.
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
destination/route, rejects unrelated certificates, protects key custody
and has explicit issuance, rotation, expiry and restart procedure.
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
| F1–F3 pre-Readiness feasibility | Isolated disposable spike on exact SDK 2.4.0; differential matrix against baseline valid/invalid transport fixtures; trusted execution and response proof with deliberately dishonest protocol peer; no production code |
| Request state | Race consumption, swap/forge/expire/cancel/restart; no repeated effect; bounded memory and time |
| Functional | Existing three tools, partial grants, advisory permission, explicit desired state, approved projections, text/App parity, correct challenge/refusal/failure |
| Security | Two synthetic accounts; invalid/expired/revoked/wrong audience credentials; current permission generations; both revocation orderings; malicious tool/argument/response/metadata changes; no token or private data in protocol-host input/logs |
| Persistence | Real restricted logins and negative privilege tests; no API ordinary access-token reads; no protocol-host SQL/Outbox; erasure, revocation and Audit regression |
| Transport | Actual peers/certificates, invalid peer, bounded response, effective network access; no generic proxy |
| Operations | Cold startup with API/OAuth stopped, independently stop/restart/recreate MCP components, disabled mode, bounded overload, dependency loss, clean cutover retaining credentials, no legacy |
| Delivery | Workspace build/typechecks/lint/tests/coverage, applicable real integration tests and smoke, documentation links/format, coordinated image/release and architecture owner synchronization |

Run smallest sufficient affected checks during iteration and mandatory
repository CI on exact candidate. Skipped tests are not evidence. Do not
activate real accounts or expose future sensitive operations on synthetic
success.

## 11. Preparation status

Source inspection identifies a viable candidate direction but not proven
feasibility. The connected environment cannot install the pinned SDK:
npm registry DNS lookup fails and no usable cached package was found.
No SDK spike, compatibility run, real container or database validation
has been executed. F1–F3 remain blockers owned by Software Architect
(Technical Design/Feasibility); if structural revision is necessary,
return to Architecture Design and obtain acceptance. Exact privilege,
certificate/provisioning, resource budget and cutover details follow
the successful feasibility result.

Candidate implementation sequence after design closure: trusted contract
and validation/response boundary; targeted IAM/Notifications/Audit
composition and privilege inventory; isolated protocol host and private
transport; API removal and coordinated ingress/config/build/cutover;
negative and cross-process validation plus documentation synchronization.
This is not an authorized Task plan. Technical Planner establishes native
Tasks only when upstream design is sufficient. Do not enter Ready or
Implementing while F1–F3 or other design blockers remain unresolved.
