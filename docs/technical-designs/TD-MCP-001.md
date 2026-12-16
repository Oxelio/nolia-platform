# Technical Design — Private MCP account self-service

**Identifier:** TD-MCP-001

**Artifact status:** Prepared for implementation

**Content status:** Proposed Target (Work #214; not effective Current Truth)

**Document type:** Technical Design

**Domain:** MCP inbound adapter, IAM and Notifications

## Work context

**Work Type:** Product Behavior Change

**Workflow Depth:** Complex

**Authorized functional source:** [SF-MCP-001](../specifications/SF-MCP-001.md)

**Operational Work:** [#214](https://github.com/Oxelio/architecture-web/issues/214)

The [Project Method Profile](../project/project-method-profile.md),
[architecture overview](../architecture/overview.md),
[dependency rules](../architecture/dependency-rules.md) and
[packages and public APIs](../architecture/packages.md) establish the owning
context. The completed [Work #215](https://github.com/Oxelio/architecture-web/issues/215)
provides the OAuth and IAM boundary in [ADR-0012](../architecture/decisions/0012-oauth-authorization-server-integration-and-grant-authority.md).
[TD-OAUTH-001](TD-OAUTH-001.md) owns the issuer placement.
[TD-MCP-RUNTIME-001](TD-MCP-RUNTIME-001.md) owns the separate Gateway and
protocol runtime, including local admission, ingress and the finite transport
profile. The approved [MCP specification](../specifications/SF-MCP-001.md)
continues to govern the tool and App behavior, with the activation gates
documented here.
This design relies on the [Human Functional Approval](https://github.com/Oxelio/architecture-web/issues/214#issuecomment-7245223476)
and evaluates the [existing technical exploration](https://github.com/Oxelio/architecture-web/issues/214#issuecomment-7245252497).
The [maintainer's D01–D08 decision](https://github.com/Oxelio/architecture-web/issues/214#issuecomment-7249814824)
accepts the orientations subject to verification and applicable gates. The
[independent Technical Design review](https://github.com/Oxelio/architecture-web/pull/227#pullrequestreview-6103445270)
and the [maintainer's residual-risk acceptance](https://github.com/Oxelio/architecture-web/issues/214#issuecomment-7257852523)
establish how to carry the remaining ChatGPT compatibility risk into definitive
synthetic validation. Broad feasibility exploration is closed. The
[independent closure review](https://github.com/Oxelio/architecture-web/pull/227#pullrequestreview-6103522583)
found the design favorable for Task Planning at candidate
`ee71945c528a2158ba8be580df45de78fc486a4f`, with no blocking design finding.
Formal Readiness Review remains a separate gate before implementation.

## 1. Authorized behavior and constraints

Preserve the account projection, independently granted permissions, explicit
desired-state changes and interactive/text parity in SF-MCP-001. Preserve the
grant lifecycle and admission boundary from
[SF-DELEGATED-AUTHORIZATION-001](../specifications/SF-DELEGATED-AUTHORIZATION-001.md)
and notification policy from
[SF-NOTIFICATIONS-001](../specifications/SF-NOTIFICATIONS-001.md). The
feasibility runtime uses disposable accounts and a synthetic resource.

## 2. Bounded-context and responsibility ownership

IAM owns the approved client, effective grant, account eligibility, credential
lineage, permission and admission. Notifications owns preference state and
delivery policy. Audit owns evidence and retention. The MCP inbound adapter owns
protocol discovery, tool contracts, projections, error mapping and static view
resources. It passes the actor from the IAM admission result into the selected
public application operation.

## 3. Domain responsibilities and consistency boundaries

Use the current account, client, delegated grant and notification preference
models. No additional domain model is needed for a tool, host or MCP view.
The initial client policy requires `notifications.preferences.read` and
allows `account.read` and `notifications.preferences.write` independently as
optional. The resource catalog describes all three supported permissions.

## 4. Application responsibilities and use cases

| Proposed tool                  | Public operation                 | Proposed permission               |
| ------------------------------ | -------------------------------- | --------------------------------- |
| `get_my_account`               | IAM `accounts.getCurrentAccount` | `account.read`                    |
| `get_notification_preferences` | Notifications `getPreferences`   | `notifications.preferences.read`  |
| `set_notification_preference`  | Notifications `updatePreference` | `notifications.preferences.write` |

Project the existing account result to username or a fully masked email
placeholder, email verification when applicable, and a date-only creation date.
Apply the same projection to text and interactive views before serialization.
Normalize absent preferences using the existing enabled default. Describe
delivery availability separately. The single-channel mutation returns the
confirmed desired state after application success. Text clients and the view
invoke the same operations.

## 5. Ports and external capabilities

Enrich the existing IAM-owned resource admission boundary. Preserve the
current `OAuthProvider.admit` contract for applicable callers by projecting
from the same enriched evaluation. Pass the presented credential, the
configured resource, the operation permission and the existing request
deadline. Evaluate once per protected operation and distinguish these outcomes.

- Admitted returns the minimal account actor and any requested advisory
  capability for that response.
- Missing credential and unusable presented credential are distinguishable
  within one failure category. Unusable includes invalid or expired artifacts,
  wrong audience, invalid family or grant lifecycle, missing current required
  entitlement, disabled client and ineligible account.
- Recoverable insufficient permission covers a usable credential that lacks
  the effective permission and whose current client policy allows consent for
  it. Return only the operation permission as a recovery hint.
- Insufficient permission without recovery covers a usable credential for
  which the client and resource policy do not permit consent for the operation.
  Neither insufficient-permission result carries an actor usable for dispatch.
- Technical failure propagates separately. Budget exhaustion, unavailable
  dependencies, transaction failure and unexpected errors fail closed. No
  operation is admitted and no consent challenge or business denial is issued
  for such a failure.

Within the existing bounded shared transaction, the trusted OAuth bridge
verifies credential provenance, audience and family. IAM verifies the account,
client policy and grant lifecycle, then resolves the current grant permissions
that are allowed by the policy and match the issued permission generations.
Check the required entitlements under the existing lifecycle rules before
intersecting those permissions with the actual token scope. Classify an empty
effective scope by the underlying checks. Invalid authority or lineage yields
an unusable credential. If those checks succeed and the intersection is empty,
use the same insufficient-permission decision as for a nonempty intersection
missing the operation permission. Consent recovery depends on current policy
for that specific permission. It never repairs invalid lineage or restores
permissions to an old credential.

Use the existing primary reads, lock order and request deadline without a
nested independent transaction or a restarted budget. Preserve the existing
IAM-to-Audit denial path and trusted attribution. Record a genuine denial once
with the current privacy projection, including anonymous attribution when
there is no verified subject. Technical failures follow operational error
handling. Preserve the current Audit acceptance policy for actual denials.
The legacy `OAuthProvider.admit` projection returns the existing actor or
refusal and propagates technical failures, with no second evaluation or Audit
record. Keep credential artifacts, full scopes, client policy, grant identifiers
and generations inside IAM/OAuth.

For an admitted preference read, IAM can return an advisory write boolean for
`notifications.preferences.write` from the same effective-scope evaluation
and snapshot as the read decision. It is true only when that credential can
currently satisfy the write permission. Policy eligibility for a future consent
request does not imply effective write. Use it for `canChange` in both text and
Apps results. Each mutation requires fresh authoritative admission, including
after withdrawal or revocation while a view is open.

## 6. Adapters and composition

The proposed adapter is private to the existing Fastify API and composed at its
outer edge. The spike attaches the SDK Node Streamable HTTP transport to a
Fastify route with parsed JSON. The optional official Fastify factory creates a
separate app, so it was evaluated as a helper and not used to replace the existing
runtime. MCP dependencies and hosting configuration stay at the edge.
[SDK Fastify guide](https://ts.sdk.modelcontextprotocol.io/v2/serving/fastify.html)

Compose the inbound adapter in the existing Fastify runtime when MCP is
explicitly enabled and its issuer, canonical public URI, approved resource and
client policy configuration validate. Disabled is the default. Invalid enabled
configuration fails closed without mounting the adapter. Expose the static
view and exact metadata routes only with that composition. Verify the resulting
Nginx route precedence, trusted-proxy behavior, TLS and direct-origin isolation.
The loopback spike attaches no routes to normal API startup.

## 7. Data and state

Reuse IAM and Notifications storage. Use stateless Streamable HTTP with
request-local server and transport state. A connection identifier is never the
account identity. Resolve effective entitlement per invocation. Serve the
bundled static Apps resource without account data. The host holds its access
credential and mediates calls over the Apps message bridge. The React iframe
receives only the tool's approved projection.

## 8. Flows, interfaces and contracts

- Use the canonical HTTPS `/mcp` URI as the OAuth resource indicator and audience.
  Advertise exact path-specific RFC 9728 metadata at
  `/.well-known/oauth-protected-resource/mcp` and link it in OAuth challenges.
  Discovery points to the existing RFC 8414 issuer metadata.
- Exercise pre-registered public clients, exact callback URI, Authorization
  Code with S256, and exact issuer matching on valid callback responses. Carry
  the resource through authorization, code exchange and refresh. Pre-registration
  is platform policy. A public client ID alone proves no host identity.
- Keep static negotiation, descriptors and HTML free of account data. A text
  client invokes the same tools without rendering the UI. The host obtains the
  Apps resource using its tool metadata and connects the sandboxed frame.
- Bootstrap the initial policy with preference read only. The unauthenticated
  HTTP handshake offers only that scope. A client without a scoped challenge
  can fall back to the protected resource metadata, whose `scopes_supported`
  contains only the same minimal scope. Keep all three permissions in the IAM
  resource catalog. The public metadata represents the minimum for the
  supported configuration. It does not describe a particular caller's policy
  or grants. Verify separate baseline handling before enabling a different
  required client policy on the same resource.
- Advertise the individual operation permission in each tool descriptor and
  recoverable step-up challenge. A client preserves its previously requested
  or granted scopes and adds the challenged permission. The issuer still
  enforces its exact required and allowed permissions. Simple recovery must
  leave unrelated optional permissions unrequested. When a usable connection's
  policy excludes the operation, deny without an upgrade prompt.
- The initial pilot clients require the preference read permission and permit
  account read and preference write independently. A local write-only probe
  exercises a different registered policy. A consent extension can issue
  fresh credentials. Old credentials stay limited to their own scope and
  generations, including after optional withdrawal.

[MCP Scope Selection Strategy](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#scope-selection-strategy) ·
[Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) ·
[MCP Apps](https://apps.extensions.modelcontextprotocol.io/api/documents/overview.html)

## 9. Transactions, consistency, concurrency and idempotency

Run admission through IAM's bounded shared-fence transaction. Use the
established rule for work already admitted when a grant changes. A later call or
refresh observes effective revocation. Keep the Notifications transaction within
its existing owner. The desired-state API makes retries converge on the requested
state. Do not add entitlement caching, a separate grant authority or a
distributed transaction.

## 10. Messaging and cross-context integration

Use the existing public Notifications operations and IAM/Audit denial path.
Delivery policy and the Outbox stay with their current owners. A preference
change affects optional delivery under SF-NOTIFICATIONS-001. The spike does not
make claims about live provider delivery.

## 11. Security and privacy

Bind the resource to a trusted canonical issuer and HTTPS origin. Enforce
configured Host and Origin at ingress, restrict CORS, bound bodies and time, and
preserve credential-safe route logging. Validate the tool name and argument
schema, reject arbitrary account selectors, and use the admitted account only.
Return minimized errors and outputs. Keep tokens, internal identifiers, raw
email, authorization protocol artifacts and private API calls out of the view.
Serve a static bundled React view through the Apps host bridge. Apply an
iframe CSP with no direct private network access, use existing accessibility
and localization conventions, and keep credentials on the host side. A view
without write permission shows read-only preferences. Its capability display
is advisory. Re-admit every mutation, including stale controls in an open view.

Treat model output, user-provided content and client instructions as untrusted.
Annotations may guide a host's confirmation UI. They cannot attest the user's
intent. The controlled view demonstrates an explicit click. Private host
validation must cover an explicit single-channel request, recommendations
without change, refusal and cancellation. Keep write activation disabled for
a host unable to demonstrate that behavior. Escalate unsupported behavior to
the functional owner, including any need for additional confirmation beyond
the approved behavior.

## 12. Migration and compatibility

The executable versions are pinned in the
[standalone spike lockfile](https://github.com/Oxelio/nolia-platform/blob/09043448770c8a96bcc13f3c6e90b8b1feb514f8/scripts/spikes/mcp/package-lock.json).
The run used MCP server and client SDK 2.4.0, Node transport 2.1.2, Apps 2.0.4,
Inspector 2.17.0 and Fastify 5.12.8. SDK v2 and Apps 2.x worked together at
runtime. Keep a protocol matrix for the exact client builds and the private
deployment. Recheck compatibility after SDK, OAuth provider, browser or ingress
upgrades. Record the negotiated revision and deployed client build. Verify
JSON POST behavior and handling of optional or unsupported GET and DELETE
methods against each supported revision.

D07 applies to the shared GET authorization endpoint. Under
[RFC 6749 section 3.1 and verified erratum 5708](https://www.rfc-editor.org/rfc/inline-errata/rfc6749.html#section-3.1),
ignore unsupported parameters, including repetitions, and omit single empty
values. Continue refusing duplicate recognized parameters, including resource
and PKCE, before provider dispatch. Preserve the exact callback, required
inputs, code/S256, single resource, client and scope policy, session binding
and consent. The [IAM security owner](../architecture/iam-security.md#delegated-authorization)
records the effective rule. Review this shared change independently of the
MCP adapter and leave token exchange and discovery outside its diff.

[Apps SDK compatibility](https://apps.extensions.modelcontextprotocol.io/api/documents/migrate-to-v2.html)

## 13. Performance and operational limits

Start with bounded JSON requests and no standalone streaming session. The spike
uses the existing provider and database on one process. It is a feasibility
check rather than a capacity result. Test representative concurrency,
transaction budgets, PostgreSQL lock waits and fan-out, client timeouts and
shared-runtime contention before exposure. Confirm deployed TLS, secrets, key
rotation and rollback, logging, retained data, failover and restore.

## 14. Error and failure handling

| Condition                                | Reference HTTP mapping                                                                                    | Candidate tool-result compatibility mapping                          |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Missing or unusable credential           | 401 with resource metadata and minimal bootstrap scope                                                    | Sanitized error plus the equivalent `mcp/www_authenticate` challenge |
| Insufficient permission with recovery    | 403 with `insufficient_scope` and only the required operation scope                                       | Sanitized error and the equivalent incremental challenge             |
| Insufficient permission without recovery | 403 with no upgrade hint                                                                                  | Sanitized denial without a reauthorization prompt                    |
| Invalid tool input                       | Bounded parsing or SDK validation refusal                                                                 | Sanitized input error                                                |
| Authorization or application failure     | 503 for dependency failures before the response is committed. Unexpected failures use API error handling. | Sanitized temporary tool failure without a reauthorization prompt    |

Use standard HTTP challenges as the production reference. Challenge missing
or unusable credentials at initialization and at protected operations. Initial
linking advertises the minimal bootstrap scope even for an optional tool. A
missing credential challenge omits the OAuth error code. An unusable presented
credential returns `invalid_token`. A usable credential with insufficient
permission remains a 403. Emit one challenge per response, only for an outcome
with a recovery path. If a dependency failure can no longer be expressed at
the HTTP boundary, return a sanitized temporary tool failure where possible.

The spike selects one envelope at startup on the same canonical route. In the
definitive design, a tool-result mapping is conditional on executable evidence
and independent design review of the specific host and protocol boundary that
needs it (section 18). Any approved mapping is server-selected and consumes the
same IAM decision and recovery hint as HTTP. It never trusts a client-provided
mode or emits both challenges for the same refusal. Keep the tool's
`_meta.securitySchemes` aligned with its single operation permission.
[OpenAI authentication guide](https://developers.openai.com/plugins/build/auth)

## 15. Validation strategy

### Executed feasibility

The [historical standalone test](https://github.com/Oxelio/nolia-platform/blob/09043448770c8a96bcc13f3c6e90b8b1feb514f8/scripts/spikes/mcp/feasibility.test.mts) exercised
the real Fastify, OAuth, PostgreSQL and Redis composition over loopback TLS.
The earlier [hosted closeout](https://github.com/Oxelio/architecture-web/issues/214#issuecomment-7249684968)
records initial linkage with the previous all-scopes configuration. The
[bounded HTTP pilot](https://github.com/Oxelio/architecture-web/issues/214#issuecomment-7257671165)
used candidate `48abefd9f602a50662caab3b4eed0d8df344a3a3` and the corrected
minimal metadata. It ended at the maintainer's direction. Here, PASS applies
to the listed check and does not complete the referenced acceptance criterion.

| Check and SF trace                                                                                              | Result  | Evidence and limit                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared OAuth query handling                                                                                     | PASS    | The [provider integration suite](../../apps/oauth/src/adapters/oauth-provider.integration.spec.ts) ignores repeated unsupported keys and rejects duplicates of recognized keys, including empty and percent-encoded cases.                         |
| Local HTTP and tool-result envelopes (AC-09, AC-10)                                                             | PASS    | Scoped 401/403 challenges, policy refusal without recovery, dependency timeout without a challenge, and octet-stream 415.                                                                                                                          |
| Local minimal bootstrap and targeted extension (AC-01, AC-08, AC-09)                                            | PASS    | The pinned SDK follows real discovery without a scope override, completes browser consent and reads preferences. A 403 step-up adds only account read to the existing scope. Separate local grant tests cover write, denial and partial consent.   |
| Local own-account data, desired state and views (AC-02–04, AC-06–12)                                            | PASS    | Isolation, masked/date-only projection, defaults, repeat/readback, refresh, revocation, and controlled read-only, writable and stale Apps behavior.                                                                                                |
| Hosted linking and partial consent (AC-01, AC-08, AC-09)                                                        | PASS    | Exact registered public client and HTTPS callback, issuer and resource binding, S256 and a read-only grant. Successful code exchanges and refreshes returned only the selected preference-read scope.                                              |
| Hosted preferences and read-only Apps/text (AC-01, AC-04, AC-08, AC-11)                                         | PASS    | Protected tool results and the maintainer's observed UI show email, Slack and SMS defaults with `canChange=false`. No write was sent or persisted.                                                                                                 |
| Hosted automatic minimal bootstrap (D04, AC-08)                                                                 | FAIL    | Minimal metadata and challenge were in place. The first hosted OAuth request still included all three scopes. The test prescribed no scope override. Host configuration was not inspected independently.                                           |
| Hosted recoverable HTTP operation challenge (D03, AC-09)                                                        | PASS    | `get_my_account` received `403 insufficient_scope` with only `account.read`. The initial preference grant remained usable and the account summary was not disclosed.                                                                               |
| Hosted targeted scope extension and client feedback (D04, AC-08, AC-10)                                         | FAIL    | The UI labelled the missing permission an expired connection. Reconnect started OAuth and requested all three scopes, including unrelated write permission. The host's scope-selection cause is unobserved.                                        |
| Hosted OAuth refusal and existing permission (AC-08, AC-09)                                                     | PASS    | Refusal returned `access_denied` and left the read-only grant intact. A protected preference read succeeded afterward.                                                                                                                             |
| Hosted cancellation, explicit mutation/refusal, writable or stale Apps, and revocation (AC-06, AC-07, AC-09–11) | NOT RUN | The maintainer ended the pilot before these cases. Pilot teardown is closure evidence only.                                                                                                                                                        |
| Hosted tool-result comparison                                                                                   | NOT RUN | The standard HTTP path linked, called the protected tool and reached first-party consent for recovery. The second envelope was not exercised.                                                                                                      |
| Second client OAuth and protected read (part of AC-13)                                                          | PASS    | Inspector Web 2.17.0 automatically selected read on loopback, completed consent and exchange with a registered HTTPS callback, and returned a protected read. Inspector CLI requires an HTTP callback and is incompatible with the issuer profile. |
| Complete private acceptance with two clients (AC-13)                                                            | BLOCKED | Read feasibility is demonstrated in both clients. The scope and feedback mismatch, hosted write and stale-authority behavior still need definitive validation under the accepted disposition in section 18.                                        |
| Definitive policy, runtime and activation validation (including AC-05)                                          | NOT RUN | Verify notification and Audit semantics under the production composition, the full error/privacy matrix, localization, accessibility, deployment and activation.                                                                                   |

Earlier empty binary probes received HTTP 415 locally and at ingress. The
bound HTTP pilot also observed 415 alongside successful JSON MCP traffic.
Request type and compatibility constraints remain unchanged. The earlier
hosted run also probed OpenID discovery and proceeded with RFC 8414 discovery.

### Definitive functional and interoperability validation

Trace evidence from the definitive candidate to every AC-01–AC-13 in
SF-MCP-001. The feasibility results above apply only to their recorded
candidates and checks. Cover the following on the definitive composition:

- **Admission and isolation (AC-01, AC-02, AC-08–AC-10, AC-12).** Verify legacy
  caller compatibility, one evaluation per operation, trusted attribution and
  denial Audit, required entitlement loss, empty effective scope with valid
  or invalid authority, recoverable and unrecoverable refusal, concurrency and
  dependency failure. Verify that technical failures and non-admitted
  requests cannot invoke an application operation or report success. Exercise
  grant restriction and revocation while a view remains open and with old
  credentials, including refresh.
- **Projection, policy and parity (AC-03–AC-05, AC-08, AC-11, AC-12).** Verify
  minimized account data, defaults and delivery availability, mandatory
  security notifications and Audit, and matching read and write results in
  text and Apps. Cover read-only, writable and stale controls, accessibility
  and localization. Test that the advisory write boolean follows effective
  scope as permissions are absent, granted or withdrawn and that a stale
  positive value never authorizes a mutation.
- **Mutation intent and outcome (AC-06, AC-07, AC-10, AC-11).** Verify an
  explicit single-channel desired state, repeat and readback, unchanged other
  channels, recommendations without mutation, refusal and cancellation. Cover
  host confirmation refusal and cancellation where applicable.
- **Private client experiences (AC-01, AC-08–AC-11, AC-13).** Complete the
  approved journeys with ChatGPT and at least one other compatible client.
  Preserve Inspector Web's loopback qualification as prior evidence. Exercise
  connection and refresh, partial consent, targeted extension, OAuth refusal
  and cancellation, continued use of unaffected permissions, and effective
  revocation. Include protocol negotiation, representation and ingress limits
  for the supported client builds.

Use the [historical targeted pilot checklist](https://github.com/Oxelio/nolia-platform/blob/09043448770c8a96bcc13f3c6e90b8b1feb514f8/scripts/spikes/mcp/pilot.md#targeted-hosted-experiment)
as reference for the bounded ChatGPT investigation in section 18. Reuse the
successful pilot observations to focus diagnosis on the observed scope and
feedback mismatch. Definitive acceptance evidence still refers to the definitive
candidate. Any new external fixture window requires separate authorization.

### Delivery and activation checkpoints

- **Implementation readiness** follows focused closure review, Task Planning
  and formal Readiness Review. It evaluates whether the design and remaining
  verification can be executed with named owners and gates.
- **Code integration** follows the applicable repository review and pre-merge
  validation gates. The production adapter remains disabled by default.
- **Synthetic activation** uses explicit, valid configuration with disposable
  accounts and isolated data. Hosted activation obeys the compatibility and
  write gates in section 18. Synthetic validation supplies the interoperability
  evidence required by SF-MCP-001.
- **Real-account activation** requires the applicable functional and
  operational evidence, real ingress and configuration validation, and the
  separate activation decision. This Work's design and synthetic validation
  authorize no real-account exposure.

Real-account activation also requires the
[accepted Work #215 activation obligations](https://github.com/Oxelio/architecture-web/issues/215#issuecomment-7243785996).
Measure representative concurrent fan-out and lock waits and gather
complementary independent-process race evidence. Track inherited dependency
remediation separately and triage OAuth-relevant dependencies before exposure.
Verify real ingress, configuration, TLS, secrets, rollback, observability and
failure recovery before activation. Synthetic feasibility supplies no waiver.

## 16. Technical alternatives and trade-offs

The same runtime can share the current authority and composition without a
network hop. A separately deployed MCP adapter can isolate load and failure
but needs a supported private admission and command boundary with explicit
consistency guarantees. HTTP mediation adds an authentication and projection
boundary around existing first-party routes that expect a first-party session.
Compare these alternatives in the [accepted ADR](../architecture/decisions/0013-mcp-inbound-adapter-and-runtime-composition.md).

## 17. ADR candidates and referenced ADRs

See accepted
[ADR-0013](../architecture/decisions/0013-mcp-inbound-adapter-and-runtime-composition.md)
for API-local inbound placement and runtime composition. ADR-0012 continues to
govern the issuer and grant authority. Current-state documentation is updated
after an accepted design becomes effective.

## 18. Residual risks and decision rules

### Accepted ChatGPT compatibility disposition

The [maintainer's acceptance](https://github.com/Oxelio/architecture-web/issues/214#issuecomment-7257852523)
closes the design-time disposition following the
[independent review](https://github.com/Oxelio/architecture-web/pull/227#pullrequestreview-6103445270).
The remaining host behavior is a bounded definitive synthetic validation risk.
The failed observations in section 15 remain failures. SF-MCP-001, all its
criteria and all applicable gates continue to govern completion and activation.

1. The functional and interoperability validation owner records the tested
   host build and supported configuration, including any configured scope.
   Run the reference HTTP profile first. On the unsuccessful bootstrap and
   extension paths, capture actual requested and granted scopes and visible
   recovery outcomes. Verify minimal bootstrap, extension only for the
   requested operation, a distinguishable permission refusal and no retry loop
   or unrelated optional grant. If supported host configuration satisfies
   these checks, retain standard HTTP for that host.
2. If the mismatch persists and the envelope could account for it, compare the
   affected exchanges with the tool-result mapping under the same IAM policy
   and equivalent host configuration. The Software Architect and independent
   design reviewer assess whether executable evidence isolates a benefit at a
   specific boundary and demonstrates the same permission, consent and failure
   guarantees. Only that reviewed, server-selected mapping may proceed.
3. If neither supported configuration nor an evidenced, reviewed mapping can
   deliver the approved behavior, the validation owner records the failing
   criteria and escalates to the functional owner. The maintainer owns the
   residual-risk disposition. The functional owner resolves the product
   impact, with Human Functional Approval required for any change to approved
   behavior. The activation owner keeps incompatible capabilities disabled
   pending that resolution and passing evidence. A read-only activation alone
   leaves AC-13 and Work completion outstanding.

Throughout validation preserve independent permissions and explicit consent.
Keep hosted write disabled outside the specifically authorized synthetic tests
until evidence covers explicit intent, refusal and cancellation, independent
permission enforcement and stale or revoked authorization. Hosted read
success, OAuth credentials and Apps rendering cannot attest write intent.

### Other residual risks and spike disposition

SDK and host version compatibility, shared-runtime contention and the
inherited Work #215 obligations remain in the validation and activation plan.
The separately reviewable D07 OAuth correction preserves the existing issuer
profile and does not depend on the MCP adapter or its activation.

The [design and validation disposition](https://github.com/Oxelio/nolia-platform/issues/315#issuecomment-7717974959)
authorizes retiring the standalone harness under [Work #305](https://github.com/Oxelio/nolia-platform/issues/305).
The [original harness and lockfile](https://github.com/Oxelio/nolia-platform/blob/09043448770c8a96bcc13f3c6e90b8b1feb514f8/scripts/spikes/mcp)
remain reproducible from Git. The [coordinated HTTPS smoke](../../scripts/run-oauth-runtime-smoke.test.ts)
now exercises SDK discovery, minimal preference-read consent, targeted
permission extension and protected calls on the retained stack. The Gateway,
protocol and Chromium App suites cover admission and presentation.

[Work #302](https://github.com/Oxelio/nolia-platform/issues/302) still owns
qualification with two clients on the officially deployed stack. The historical
FAIL and NOT RUN observations in section 15 and the existing interoperability
and activation gates apply. The local replacement evidence covers the retained
runtime and leaves deployed-client qualification pending.

## 19. Task-planning inputs

The six execution boundaries below reference the design and its gates. The
native Task plan under [Work #214](https://github.com/Oxelio/architecture-web/issues/214)
records their dependencies. The functional and interoperability validation
and operational security validation can proceed concurrently once the Apps
experience is implemented. Coordinate their evidence at the synthetic and
real-account activation gates in sections 15 and 18.

| Execution boundary                            | Design references and sequencing                                                                                       |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Authoritative IAM resource admission          | Sections 5 and 9. Establish the single admission decision and legacy projection before protected dispatch.             |
| MCP inbound adapter and runtime composition   | Sections 6–9 and 12–14. Compose ingress, discovery and protocol handling around that IAM boundary.                     |
| Account and notification MCP tools            | Sections 3–5 and 8–11. Wire the public application operations through the admission and dispatch contracts.            |
| Interactive MCP Apps experience               | Sections 4, 7, 8 and 11. Build on the tool results, advisory capability and shared projections.                        |
| Functional and interoperability validation    | Sections 15 and 18. Exercise the composed tools and Apps on the definitive synthetic candidate and record AC evidence. |
| Operational security and activation readiness | Sections 6, 11, 13, 15 and 18. Verify the composed runtime, independent-process evidence and activation safeguards.    |

The closure review confirmed the IAM admission classification and advisory
snapshot, the limits and ownership of the compatibility disposition, and the
separate readiness, integration and activation gates. The Task plan references
this design and the approved functional owner. The reference implementation
can be planned while any alternative protocol mapping remains conditional on
the evidence and review required in section 18.
