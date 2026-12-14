# Technical Design — Request-bound MCP runtime isolation

**Identifier:** TD-MCP-RUNTIME-001

**Artifact status:** Proposed

**Content status:** Proposed Target (retained implementation design; integrated source architecture owned by current architecture documentation)

**Document type:** Technical Design

**Domain:** MCP / IAM / Backend composition / Security

## Preparation context and authority

[Work #254](https://github.com/Oxelio/nolia-platform/issues/254) — Architecture
Change / Complex. Preparation baseline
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

This is the implementation-oriented Technical Design for the accepted 3C+
target. Sections 3–5 incorporate the published feasibility and supplemental
qualification; section 11 records their scope and downstream evidence.
Task Planning and Readiness were completed before implementation.
[PR #301](https://github.com/Oxelio/nolia-platform/pull/301) integrated the
accepted scope. This design retains the preparation context and is not the
owner of current architecture. See the [architecture overview](../architecture/overview.md)
for integrated source composition. Hosted-client qualification and deployed
activation remain separate in [Work #302](https://github.com/Oxelio/nolia-platform/issues/302).
The [structural acceptance](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7524782442)
and [scoped private adapter amendment acceptance](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7537996611)
permit preparation, not production implementation or Readiness.
The [P1/P2 functional acceptance](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7557544687)
was incorporated in SF-MCP-001 and integrated with PR #301. It changes only
scoped compound-error precedence and its Audit consequences.

### Integrated scoped replacement — Work #304

[TD-WEB-INGRESS-001](TD-WEB-INGRESS-001.md), under accepted
[ADR-0017](../architecture/decisions/0017-single-web-ingress-and-private-access.md),
owns the integrated replacement of the Nginx-specific ingress, forwarding,
request-buffering and public reception/accounting choices for Work #304.
It preserves the approved protocol rejection, private workload isolation,
request-bound invocation, resource and cancellation/no-replay guarantees
of this Work. The selected target separates bounded public reception
from trusted exchange/invocation accounting in the existing Gateway.
Under ADR-0017 D23–D24, the replacement excludes ordinary Cookie
headers from the MCP upstream request and treats any received Cookie
as irrelevant at Gateway; Cookie alone is excluded from the singleton
set. Trailers never supply authority or private projection. A nonempty
trailer section actually received on supported MCP POST is rejected
after complete bounded reception and before trusted exchange/invocation
or dispatch. Public metadata remains independent of body collection.
The replacement design owns these scoped changes to section 3 below. Authorization, other
applicable singleton fields, approved protocol/admission/Audit behavior,
trusted ingress and resource limits remain protected. API/OAuth cookies
are unaffected. The earlier qualified Nginx-specific implementation remains
historical evidence for #254. The qualified #304 replacement was integrated
in [PR #310](https://github.com/Oxelio/nolia-platform/pull/310). Do not apply
both implementations in parallel or infer a functional waiver. See the replacement design for exact scope and
mandatory candidate evidence.

## 1. Scope and responsibilities

| Boundary                                         | Owns                                                                                                              | Must not own                                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Web ingress                                      | Canonical HTTPS routing, last-hop identity                                                                        | Business admission                                                                  |
| Gateway (working name `apps/mcp-gateway`)        | Trusted credential, original business binding, local admission, application composition, actual outcome and Audit | Complete SDK lifecycle, OAuth issuance, first-party sessions, background processing |
| Isolated protocol host (working name `apps/mcp`) | Runtime composition and lifecycle; SDK negotiation, dispatch and presentation through selected adapter            | External bearer custody, SQL identity, OAuth keys, independent business execution   |
| API                                              | First-party behavior, IAM administration and resource catalog                                                     | Embedded MCP host or ordinary access-token resolution                               |
| OAuth                                            | Issuer and existing protocol state/maintenance                                                                    | MCP execution                                                                       |
| Worker                                           | Existing durable effects                                                                                          | MCP synchronous dispatch                                                            |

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

| Trusted operation                                     | Required permission               | Input/result boundary                                                                                                             |
| ----------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Protected bootstrap (`initialize`, `server/discover`) | `notifications.preferences.read`  | Admission only; existing negotiation, no business mutation                                                                        |
| `get_my_account`                                      | `account.read`                    | Strict empty arguments; username or masked fallback, optional email verification state, creation date                             |
| `get_notification_preferences`                        | `notifications.preferences.read`  | Strict empty arguments; email/Slack/SMS effective states with enabled defaults, advisory `notifications.preferences.write` result |
| `set_notification_preference`                         | `notifications.preferences.write` | Exactly one supported channel and desired boolean; confirmed state                                                                |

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

Use the qualified bounded projection from the
[supplemental report](https://github.com/Oxelio/nolia-platform/blob/4bba42ab04dfffaa358a360d2c55b0b1cceffa99/scripts/spikes/mcp-runtime-3c-plus/supplemental-qualification.md),
not a second SDK validator:

| Wire surface                         | Qualified projection                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Envelope                             | jsonrpc, id, method, params; one supported message                                                                                                                                                      |
| Tool call                            | name, strict operation arguments, permitted _meta                                                                                                                                                       |
| Legacy initialize / modern discovery | protocolVersion, clientInfo, capabilities and permitted _meta as applicable                                                                                                                             |
| Resource read / list                 | uri / cursor respectively; permitted _meta                                                                                                                                                              |
| Other supported public methods       | No business arguments; applicable permitted _meta                                                                                                                                                       |
| Standard _meta                       | io.modelcontextprotocol/protocolVersion, /clientInfo, /clientCapabilities, /logLevel and progressToken (same full namespace as the spike; progressToken is not a new progress capability)               |
| Client info                          | name, version and supported optional title, description, websiteUrl, icons (src, mimeType, sizes, theme)                                                                                                |
| Client capabilities                  | roots.listChanged; sampling.context/tools object shape; elicitation.form.applyDefaults and url object shape; extensions.io.modelcontextprotocol/ui.mimeTypes; validation-relevant legacy task structure |

The notation /clientInfo, /clientCapabilities and /logLevel in the table
uses the io.modelcontextprotocol prefix. Preserve required modern
version and capabilities, optional client info and log level, and the
recognized field shapes, including invalid recognized values that affect
validation. Drop valid unknown extension keys, experimental payloads and
unrelated metadata. For malformed extension or experimental entries
validated by SDK 2.4.0, project an invalid container without copying
arbitrary keys or payload. Preserve only validation-relevant legacy task
shape (list, cancel, requests.sampling.createMessage and
requests.elicitation.create); omit retired modern task metadata. Reduce
object-only sampling/elicitation leaves to their validation-relevant
shape. No such metadata establishes application capabilities or authority.

The original projection incorrectly converted several malformed capability
declarations into admitted bootstrap calls. The qualified differential
restores baseline behavior. In the private SDK adapter, use public
parseJSONRPCMessage and isInitializeRequest with existing sanitized
400/-32602 and legacy initialize 404/-32601 mappings before the protected
bootstrap factory can consume its admission-only reference. Retain normal
modern SDK envelope validation and the baseline legacy version negotiation.
This is adapter-local protocol validation; Gateway remains SDK-free.
The malformed legacy bootstrap cases must not be conflated with P1's
otherwise-bindable tool calls. Keep the 49-case differential as a
version-specific regression, including valid App declarations and genuine
denial/technical outcomes. No claim of parity for arbitrary extensions.
Do not forward arbitrary headers, credential containers or trace metadata.

The pinned Web image uses Nginx 1.31.3. Upstream
[request parser source at release-1.31.3](https://github.com/nginx/nginx/blob/release-1.31.3/src/http/ngx_http_request.c)
registers Authorization as a unique header and uses HTTP 400 for duplicates.
Retain native rejection before forwarding, with confidential logging.
At Gateway use Node raw headersDistinct (or rawHeaders), not the joined
or first-value headers accessor, for Authorization and the existing
singleton security/routing fields. Reject repeated lines even on public
methods; Accept remains a list-valued header. A single syntactically
malformed bearer presentation, including a comma-combined string received
as one line, must never authorize access; retain baseline unusable-credential
handling on supported protected requests. Do not infer a duplicate from
a malformed single field or select its first token. Trusted upstream
must not normalize multiple Authorization lines into one before P2 is
enforced. Any additional observable disposition needs owner assessment.

Pinned Nginx 1.31.3 / Node 26.8.1 supplemental evidence passed all
28 existing Web probes and 20 targeted ingress checks. Repeated
Authorization (distinct, identical, mixed-case, empty first, public
metadata) returned 400 before upstream/admission; captured credential
canaries were absent from diagnostics. Single malformed and missing
credentials preserved their genuine admission handling. The baseline
retried failed upstreams; the tested proxy_next_upstream off overlay
limited both MCP routes and tested methods to one attempt. Reproduce
these cases on the candidate deployment and retain the explicit no-retry
directive on both routes.

A conforming host must not dispatch after SDK rejection. The accepted
R11 malicious-peer premature-consumption limitation is unchanged.
F1 is resolved for preparation for this qualified profile; actual
deployed ingress and integration regressions remain downstream evidence.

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
on refusal or error. Release the invocation reference at terminal response, timeout or
disconnect; keep transport reservations through actual finish/abort and
independent execution-count limits until work actually settles. No distributed invocation store.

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

Retain the 1 MiB serialized response cap per exchange and eight-exchange
limit. Supplemental evidence measured the built App at 740,870 source
bytes, 774,304 bytes legacy SSE and 774,431 bytes modern JSON. The
collector accepted exactly 1,048,576 bytes and refused one extra byte.
Add an App build budget that verifies the actual serialized envelopes
against the response cap, not source size alone. Bound private headers,
framing, chunks and concatenation buffers at both hops. No unbounded
arrayBuffer or queue.

Keep public exchange reservations, cancellation, deadline and accounting
until Node finish or close/abort, not merely the call to end(). Finish
means handoff to the underlying system, not client receipt. Eight held
responses (five App reads) peaked at 3,873,448 tracked public body bytes
in the supplemental fixture; the ninth was refused with 503 before
admission. Delayed, disconnected and timed-out writes released accounting
without repeating admission or mutation. Pre-commit expiry produces a
sanitized 503; post-commit expiry aborts the transfer. Keep in-flight
business execution accounting separate until settlement (FR-16).

The collector cap does not bound a single SDK serialization allocation.
Eight 1 MiB payloads imply up to 8 MiB per hop for one retained copy;
chunk/concat overlap can double that component. Measure SDK allocation,
TLS/socket queues, base RSS, slow consumers and concurrent memory on the
actual candidate. If supported hosted clients need incremental streaming,
surface compatibility and revisit policy before activation.

A compromised host may falsify responses, discovery, challenge content
or App presentation within allowed surface and observe permitted data.
Actual effects and authentic Audit remain Gateway-controlled. Future
sensitive actions cannot rely solely on untrusted presentation where
independent proof is required. No claim of external wire truth.

F3 is resolved for the finite-response mechanism, including actual
SDK typed outcome mapping before public status commit and completion-
based writer accounting. Production load, SDK allocation, deployment
and hosted-client qualification remain downstream. No second general
formatter or 3D integrity guarantee.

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

| Table                         | Target access / query purpose                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| iam_users                     | SELECT id, status, created_at; eligibility and minimal creation projection                                                        |
| iam_login_identities          | SELECT user_id, kind, normalized_value, verification_status; username and email presence/verification                             |
| iam_delegated_clients         | SELECT id, public_id, display_name, redirect_uris, enabled, revision, policies; existing reader hydrates client                   |
| iam_delegated_grants          | SELECT id, account_id, client_id, resource_id, authorized_at, permissions, revoked_at                                             |
| iam_delegated_account_epochs  | SELECT account_id, epoch                                                                                                          |
| iam_delegated_tuple_epochs    | SELECT account_id, client_id, resource_id, epoch                                                                                  |
| iam_oauth_families            | SELECT id, account_id, client_id, grant_id, authority, expires_at, revoked                                                        |
| iam_oauth_access_tokens       | SELECT id, account_id, family_id, payload, expires_at                                                                             |
| iam_security_config_revisions | SELECT existing configurationColumns inventory; published reader currently selects complete revision                              |
| notification_preferences      | SELECT and INSERT user_id, channel, enabled, updated_at; UPDATE enabled, updated_at only                                          |
| messaging_outbox              | INSERT existing outboxColumns inventory; SELECT id only for conflict target/technical need; no payload reads, lease/update/delete |
| kysely_migration              | SELECT name for existing preflight                                                                                                |
| All other tables and DDL      | None                                                                                                                              |

Use existing inventory symbols and mechanism. KyselyAccessTokenStore
findAccessToken/findActiveFamily, KyselyDelegatedAuthorizationTransaction
read methods and createOAuthResourceAdmission establish the query graph.
The shared boundedTransaction is READ ONLY with shared advisory lock,
and lock/statement/transaction caps 500/2000/4000 ms clamped by deadline.
No IAM UPDATE is justified by this path. Nearby FOR UPDATE is exclusive
lifecycle/consent, not MCP admission.

Current GetCurrentAccount selects all user columns and full identifier
values including email; its public result also contains internal role
and updatedAt. Do not fabricate those fields to reuse that contract.
Select a narrow IAM-owned account summary query and public construction
seam (candidate GetCurrentAccountSummary); it is an existing approved
read capability, not a new MCP domain or authorization policy. Keep
the first-party GetCurrentAccount contract unchanged. Return optional
username, optional email verification state (absent when no email),
creation time, and explicit account unavailable outcome. The application
validates the actor identifier as the existing IAM query does. Gateway
maps facts to the existing public account summary, using the fixed
masked fallback when there is no username and the existing creation
date representation. The baseline uses a constant mask, not a mask
derived from the email value; raw email is unnecessary.

Read account id/created_at by the admitted identifier, select
normalized_value only for username, and email existence/verification
without selecting email value. The existing migration 005 enforces
unique (user_id, kind), so this narrow query needs no created_at sort
of login identities (the broad query currently orders by it). Keep the
narrow SELECT inventory above. No generic repository framework, dummy
dependencies or duplicate eligibility policy. Column grants on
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

Extend RuntimeKind, RuntimeLogins, runtimeAccess, preparation config and
role provisioning to the fourth login. The current validateRuntimeLogins
explicitly normalizes only api/worker/oauth passwords and compares that
three-element set to runtimeKinds.length. Merely adding the fourth
discriminant breaks preparation. Normalize and validate all configured
runtime logins using the actual runtime set, enforce distinct usernames
and SASLprep-normalized passwords including the owner, and retain owner/
membership/privilege/preflight checks. The existing verifyRuntimeDatabase
queries pg_catalog privilege/identity/schema metadata and selects
kysely_migration.name; it does not justify table-wide application reads.
Reuse sequential real-login preflight and extend the existing integration
suite. No new business schema migration is required merely to create
the runtime role. Verify exact SQL and runtime privileges against the
implementation candidate with real restricted roles; this inventory is
source-grounded design, not executed privilege evidence. Remove API ordinary token/family reads and key configuration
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

### Configuration and ingress

Separate the shared resource declaration from runtime transport settings.
Retain MCP_CONFIG as the coordinated non-secret resource declaration
(enabled false, or enabled true with canonical resource URI); remove
trustedProxyAddress from that shared declaration when the coordinated
target becomes effective. API and OAuth need resource identity, not
Gateway routing or access-token custody in API. Use strict startup
validation and existing issuer/resource equality checks. No dual schema
or fallback to obsolete MCP_CONFIG fields.

Candidate environment contract following existing runtime naming:

- MCP_GATEWAY_DATABASE_HOST/PORT/NAME/USER/PASSWORD supply the Gateway
  login (default role name architecture_mcp_gateway); preparation receives
  the matching MCP_GATEWAY_DATABASE_USER/PASSWORD in addition to the
  existing three runtime pairs. No owner credential in either runtime.
- DELEGATED_OAUTH_ISSUER and DELEGATED_OAUTH_ACCESS_TOKEN_KEYS are used
  by Gateway for resource/admission configuration; API retains only
  the non-secret issuer/resource declarations it requires.
- MCP_GATEWAY_CONFIG owns trustedProxyAddress, public/private listener
  settings and configured host peer endpoint/identity; MCP_PROTOCOL_CONFIG
  owns the private listener and allowed Gateway origin-to-callback
  mappings. Both private configurations identify mounted CA, certificate
  and key files, not embedded secret values. Configured peer endpoints
  are fixed HTTPS destinations and exact private routes. Validate host,
  port, identity, uniqueness and route before accepting work.
- Initial internal listener defaults are Gateway public 3002, Gateway
  private consume 3003 and protocol host 3004, with fixed private paths
  /consume and /protocol. These are deployment-level technical defaults,
  not public routes. Bind listeners to the appropriate interfaces and
  restrict ingress network reachability. No published ports for either.
- Start with one pair, using explicit instance-specific private DNS
  names and certificate SAN identities (no wildcard peer identity).
  Provision the existing exact trusted Web last-hop address on the
  dedicated ingress network through deployment-defined IPAM; never
  trust arbitrary forwarded headers or a whole shared subnet.
  Additional replicas require distinct provisioned mappings. Keep
  Web dynamic upstream DNS replacement for the public Gateway service.

Reuse native Nginx unique-header rejection and the existing redacted
logging policy. Keep client_max_body_size 32k and HTTP/1.1 upstream,
preserve original Host and set forwarded scheme at Web. Keep response
proxy_buffering off (application buffer is authoritative), and explicitly
disable upstream retries for MCP routes (proxy_next_upstream off).
Preserve request buffering so slow client uploads do not occupy a trusted
invocation slot; bound proxy client body/header and send/read inactivity
using existing configuration conventions and qualify actual behavior.
The six-second authoritative deadline starts at Gateway request admission
to the transport processing boundary, includes private calls and its final
upstream socket write/abort; it is not a promise of end-to-end client
delivery time through proxy buffering or slow external networks.
Nginx inactivity timers do not implement a total deadline. Qualify
proxy disconnect propagation and final response accounting. Preserve
native early-parser confidentiality, including duplicate header values
in potential error logs. That original evidence used the
[Nginx image fixture](https://github.com/Oxelio/nolia-platform/blob/d0745554ece752d31d6dee09db88730d57c64a07/apps/web/test/nginx-log-confidentiality.sh).
The [Web ingress design](TD-WEB-INGRESS-001.md) owns the Caddy replacement checks.

A configured disabled Gateway must not register active MCP resource
routes or require OAuth/workload secrets solely for a disabled feature.
Keep API/OAuth catalog declarations consistent; neither depends on the
MCP runtimes being online. An omitted or stopped upstream is an
availability condition, not revocation or successful MCP access.
Qualify disabled and unavailable conditions distinctly.

### Private transport and workload identity

Use the fixed per-origin mTLS exchange of section 4. Provision distinct
leaf private keys and workload certificate identities per instance with
explicit allowed peers and endpoint mappings. Verify chain and expected
identity in both directions. Unknown, expired and mismatched identities
fail closed. Keep CA private keys outside runtime containers; mount leaf
keys and trust material read-only using runtime secret provisioning.
Do not share issuer/token keys with host.

Use operator-managed issuance and renewal for this coordinated deployment,
not a new certificate service. Use OpenSSL with a deployment-private CA,
TLS 1.3, P-256 leaf keys and distinct DNS SAN per configured workload
instance; each leaf needs clientAuth/serverAuth extended usage for its two
directions. Verify exact peer SAN and chain on incoming and outgoing
connections, not just CN or possession of a trusted certificate. Never
disable TLS verification. The local spike used P-256/TLS 1.3 with temporary
certificates; production SAN and identity configuration needs qualification.
Initial leaf validity is at most 90 days with renewal planned at least
30 days before expiry. Provide non-secret expiry diagnostics and documented
operator issuance/renewal commands; CA signing material remains offline
from the runtimes. Prepare successor trust anchors before switching
leaves; rotate by controlled drain/restart, verify both peers, then retire
old anchors/identities. On suspected compromised identity
remove it from allowed peers, stop affected traffic and reissue credentials;
rotate CA trust if root compromised. No instantaneous revocation claim.
Validate expiry, trust rollover, wrong peer, route loss and replacement.
Document concrete file paths/commands in deployment configuration and
the operations owner when implemented; never commit real keys.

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

| Bound                                              | Initial value / policy                                                                                                           |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| External body                                      | Existing 32 KiB                                                                                                                  |
| Gateway request deadline                           | Existing six seconds from Gateway transport processing, including its final upstream write/abort; not end-to-end client delivery |
| Private projected request                          | 64 KiB including envelope/allowed headers, subject to valid-profile qualification                                                |
| Consume request / typed response                   | 256 bytes / 16 KiB, validate actual schemas                                                                                      |
| Finite response                                    | 1 MiB per exchange, separate bounded HTTP headers                                                                                |
| Public exchanges / slots per Gateway               | 8 maximum; no unbounded waiting                                                                                                  |
| Protocol exchanges per host                        | 8 total across configured peers                                                                                                  |
| DB pool / concurrent trusted execution per Gateway | 4 / at most 4; bounded acquisition within deadline                                                                               |
| Transaction                                        | Existing shared-fence caps clamped to remaining deadline                                                                         |
| Shutdown                                           | Drain/cancel within 15-second supervisor budget; 20-second stop grace                                                            |
| Container starting envelope                        | 1 CPU, 512 MiB memory, 128 PIDs each; validate actual workload                                                                   |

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

| Boundary                      | Evidence                                                                                                                                                                                                                                                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pre-Readiness profile closure | Published 3C+ delta and supplemental qualification at 4bba42a, approved P1/P2, qualified metadata/SDK predicates, pinned ingress and finite-response writer mechanism; source-grounded query/configuration design                                                                                                       |
| Request state                 | Race consumption, swap/forge/expire/cancel/restart; no repeated effect; bounded memory and time                                                                                                                                                                                                                         |
| Functional                    | Existing three tools, partial grants, advisory permission, explicit desired state, approved projections, text/App parity, correct challenge/refusal/failure, P1/P2 including genuine denial Audit                                                                                                                       |
| Security                      | Two synthetic accounts; invalid/expired/revoked/wrong audience credentials; current permission generations; both revocation orderings; malicious tool/argument/metadata changes; no held bearer or unapproved private data in protocol-host input/logs; document premature consumption and response forgery as residual |
| Persistence                   | Real restricted logins and negative privilege tests; no API ordinary access-token reads; no protocol-host SQL/Outbox; erasure, revocation and Audit regression                                                                                                                                                          |
| Transport                     | Actual peers/certificates and distinct Gateway instances, wrong peer/origin, restart/drain and stale route, ingress repeated Authorization, bounded finite response/commit and backpressure, effective network access; no generic proxy                                                                                 |
| Operations                    | Cold startup with API/OAuth stopped, independently stop/restart/recreate MCP components, disabled mode, bounded overload, dependency loss, clean cutover retaining credentials, no legacy                                                                                                                               |
| Dependency isolation          | SDK-specific types and imports confined to private protocol adapter and focused tests; validate shared contract exports where applicable, no privileged packages in protocol runtime graph/image, no private cross-app imports; focused adapter contract tests                                                          |
| Delivery                      | Workspace build/typechecks/lint/tests/coverage, applicable real integration tests and smoke, documentation links/format, coordinated image/release and architecture owner synchronization                                                                                                                               |

Run smallest sufficient affected checks during iteration and mandatory
repository CI on exact candidate. Skipped tests are not evidence. Do not
activate real accounts or expose future sensitive operations on synthetic
success.

## 11. Preparation status and evidence

The original [3D feasibility report](https://github.com/Oxelio/nolia-platform/blob/d2ad8525fdccf051ed266f8905429b93bbebc904/scripts/spikes/mcp-runtime/README.md)
is historical rationale, not current requirements. The published
[3C+ delta](https://github.com/Oxelio/nolia-platform/tree/e8e6304aa0eae408e4f2e111ea1675cc5719b71e/scripts/spikes/mcp-runtime-3c-plus)
on baseline bf4e46ae1ba391941b66e8ec63f9456380d68b2b, SDK 2.4.0,
records 19 experimental, 15 differential and 27 baseline checks passing.
Two Gateway objects shared a parent process; actual SDK ran in a child
with loopback mTLS.

The [supplemental qualification](https://github.com/Oxelio/nolia-platform/blob/4bba42ab04dfffaa358a360d2c55b0b1cceffa99/scripts/spikes/mcp-runtime-3c-plus/supplemental-qualification.md)
records 28 Web probes, 20 pinned ingress checks, 49 differential tests,
11 targeted SDK regressions and two supplemental writer tests passing.
These runs include reused baseline/regression cases, not a count of
unique independent properties. The Software Architect reviewed published
sources, outputs and Git comparison, not an independent rerun or hash
recomputation. Synthetic IAM, mutation and Audit sinks qualify mechanisms,
not production security or functional compliance.

| Blocker | Final preparation disposition                                                                                                                  |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| F1      | RESOLVED for preparation: qualified validation-preserving projection, private public-SDK predicates, approved P1/P2 and pinned ingress checks. |
| F2      | RESOLVED for experimental mechanism: actual SDK callback, authenticated origin affinity and one-shot binding.                                  |
| F3      | RESOLVED for finite-response mechanism: SDK responses, final status before commit, byte and exchange caps, completion/abort accounting.        |

No remaining feasibility blocker identified for the tested profile.
The Technical Design is sufficiently specified for Task Planning and
Readiness Review. Implementation must preserve the approved structure,
SF-MCP-001 including AC-14/AC-15, IAM/Audit authority and FR-16, and
existing activation constraints. The Developer selects local details;
any new functional or structural conflict returns to its owner.

Carry forward actual restricted-role and SQL qualification, dependency
closures and deployed network/identity isolation, instance drain and
rotation, capacity and SDK allocation, malformed-input and response
regression, cutover/recovery and hosted-client qualification to the
owning implementation/validation Tasks and applicable independent
reviews. R11 residual risks are unchanged, including malicious peer
early consumption and false presentation. No security assurance or
hosted-client compatibility is established merely by this preparation.

Implementation sequencing is owned by native Work #254 Tasks. Formal
Readiness Review records the gate separately; this document does not
grant implementation selection, merge authority or real-account
activation.
