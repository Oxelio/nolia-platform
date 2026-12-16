# ADR-0017 — Single Web ingress and secure private access

**Status:** Accepted

**Content status:** Canonical

**Document type:** Architecture Decision Record

**Domain:** Web ingress / Runtime security / Operations

## Context

[Work #304](https://github.com/Oxelio/nolia-platform/issues/304) began as an
optional Cloudflare Tunnel experiment. The maintainer subsequently expanded
its scope to simplify Web ingress without permanent legacy compatibility.
The HTTP and dual-proxy private HTTPS experiments are preserved in Git at
`0c0c09263d7df7dd5b93e6dc214744c9295d1e76` and
`feb35e9582b9793d545f3656cbbf5903d01de8fe`.
The operator reported working private HTTPS using the Caddy internal CA.
This is feasibility evidence, not effective isolation or Caddy-only
qualification. Main at design baseline `d0745554ece752d31d6dee09db88730d57c64a07`
uses Nginx in apps/web.

[ADR-0015](0015-independent-oauth-runtime-and-credential-isolation.md) and
[ADR-0016](0016-request-bound-mcp-runtime-isolation.md) establish the
independent issuer and request-bound MCP security architecture. They remain
applicable. The Web ingress is a trusted transport boundary, not a business
authorization authority.

## Problem and decision drivers

Provide a single maintainable HTTP ingress, local development without an
external service, and an opt-in secure remote development path without a
purchased domain. Minimize redundant proxies and manual certificate handling.
Preserve existing behavior, one canonical issuer/resource, safe diagnostics,
transport bounds, independent runtimes and workload identity. A simpler
configuration is not sufficient if it weakens these guarantees.

## Alternatives considered

| Alternative                 | Benefit                                                                 | Limitation                                                                                  |
| --------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Nginx-only with managed TLS | Mature, existing qualified transport and logging behavior               | Separate private certificate lifecycle and trust provisioning                               |
| Caddy in front of Nginx     | Retains existing routes; demonstrated private TLS                       | Two permanent proxies, more trust hops and overlapping responsibilities                     |
| Caddy-only                  | Native TLS/private PKI, HTTP routing, static files and future balancing | Must qualify security-sensitive differences in HTTP parsing, buffering, retries and logging |

Nginx's extensive caching, TCP/UDP proxy and rate-limiting capabilities are
not used by the current Web ingress. No Nolia-specific benchmark establishes
a performance winner. Adoption rates are not security evidence. Nginx has
an ACME module; the advantage here is Caddy's integrated certificate
lifecycle and private CA, not an assertion that Nginx cannot automate TLS.

## Decision

**Accepted option:** Caddy-only, subject to the qualification conditions
of the [maintainer's D1–D8 acceptance](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7664389581)
recorded on 2026-12-13. This is an AI relay of the maintainer's statement.

- D1: Replace the production runtime of apps/web with standard Caddy,
  serving the compiled SPA and routing existing HTTP contracts. No
  additional permanent proxy or legacy Nginx path. Avoid custom plugins.
- D2 (amended by D12–D13): Web owns edge TLS and certificate lifecycle.
  Persist and protect the private CA, distribute only trust certificates
  and provide rotation and removal procedures. All client access is
  HTTPS-only, including local development. Public CA deployment is separate.
- D3: Cloudflared is optional and can reach only the intended ingress.
  Use narrowly scoped private hostname routing, client enrollment and
  effective Access/network restrictions. Remove remote HTTP after HTTPS
  qualification. Do not commit credentials.
- D4 (qualified by D23–D24): Gateway remains authoritative for singleton/protocol rejection
  before admission. Caddy owns safe forwarding and generic HTTP
  protection. Prefer Gateway-only rejection where preservation of original
  field multiplicity and pre-admission results is proven; retain an ingress
  guard where required. Do not weaken existing API/OAuth protection or
  change [SF-MCP-001](../../specifications/SF-MCP-001.md) AC-14/15.
- D5: Preserve exact routing, trusted last hop, canonical Host/scheme,
  bounded transport, cancellation, no automatic replay of uncertain
  mutations and confidential useful diagnostics. Do not copy business
  rules into the proxy.
- D6: Preserve independent runtimes, private workload mTLS, database
  privileges, credential isolation and originating Gateway affinity.
  Retain MCP disabled by default and coordinated releases. Do not reuse
  the Web CA for MCP workloads.
- D7: Replace redundant experiment components completely after safe
  migration. Preserve business data, credentials and justified local
  tooling. Roll back using a coherent previous release rather than a
  permanent compatibility path. No destructive data reset is authorized.
- D8: Preserve future HTTP balancing and ingress replication capability,
  without implementing high availability, shared certificate storage or a
  service mesh now.

### Accepted preparation amendment — D9–D11

The maintainer accepted D9–D11 on 2026-12-13 in the
[human acceptance relay](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7673949074).
The amendment preserved D1–D8 and their conditions at acceptance;
D2 is subsequently amended by D12–D13 below.

- D9: Discontinue the independent spike. Where a maintainable design is
  sufficiently resolved, allocate mandatory candidate evidence to the
  applicable existing review and validation gates. Unresolved design
  decisions remain pre-Readiness blockers. Failure or unavailable
  material evidence blocks integration or activation as applicable.
- D10: Permit evaluation of a bounded receiving stage distinct from
  trusted MCP processing if standard Caddy cannot provide the required
  buffering. Preserve resource bounds, isolation, approved rejection
  precedence, deadlines, accounting and no-replay guarantees. No
  additional proxy service, protocol engine, custom plugin or
  unbounded queue is accepted. This is authority to evaluate the
  alternative, not acceptance of an executable reception design.
- D11: Retain Caddy-only as the conditional target. Stop on material
  incompatibility or unavailable required evidence. Nginx remains
  effective until a qualified replacement is integrated; a revised
  Nginx-only target requires explicit structural disposition.

### Accepted HTTPS and boundary amendment — D12–D16

The maintainer accepted D12–D16 on 2026-12-13 in the
[human acceptance relay](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7674289689).
D12–D13 supersede the original D2 local plaintext option; D16
supersedes the previous three-mode technical design. Other accepted
decisions and qualification conditions remain applicable.

- D12: Require HTTPS for every platform client-facing ingress, including
  local development. Use a trusted certificate and secure cookies by
  default; no supported plaintext application-client mode.
- D13: Do not expose a plaintext Web listener or HTTP-to-HTTPS redirect.
  A client must start with HTTPS; redirecting does not protect the first
  request. No legacy HTTP fallback.
- D14: Apply defense in depth by responsibility. Web owns TLS, safe
  transport and generic HTTP protections; applications own their input
  contracts, trusted-peer checks, authentication, authorization and
  protocol/business semantics. Preserve necessary overlapping
  boundary protections without duplicating domain or protocol engines.
- D15: Retain isolated internal HTTP where additional TLS is not
  justified in the single-host trust model. Isolation is not encryption.
  Preserve existing MCP workload mTLS and private network boundaries;
  isolated local operator tools and test fixtures are not platform
  client ingress. Reassess transport trust for distributed deployment.
- D16: Use HTTPS in the base Compose stack and one explicit optional
  private-access override. Keep the independent MCP profile; do not
  retain a plaintext mode or a separate HTTPS enablement overlay.

### Accepted server boundary amendment — D17–D20

The maintainer accepted D17–D20 on 2026-12-13 in the
[human acceptance relay](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7675059107).
[Task #306 evidence](https://github.com/Oxelio/nolia-platform/issues/306#issuecomment-7675002148)
established a difference in native server-wide HTTP handling, not a
demonstrated bypass of application authorization. This amendment narrows
the technical rejection and access-record scope without changing approved
functional behavior.

- D17: Retain strict duplicate Authorization rejection for routed Web
  and application requests, including pre-forwarding rejection when
  upstreams are unavailable. Preserve D4 and application boundary checks.
- D18: Permit native server-only HTTP operations, specifically the
  observed server-wide OPTIONS * behavior, provided no credential
  processing, application access or business effect occurs. This is
  not a general exemption for requests that could reach applications.
- D19: Preserve confidentiality in all repository-controlled sinks.
  Native server-only operations need not produce an application access
  record; routed request diagnostics remain required and safe.
- D20: Retain standard Caddy and select an eligible maintained image
  considering applicable security fixes, including its compiled Go
  toolchain. Pin the selected artifact and qualify it on the candidate.

The failed F1 result remains historical evidence against the previous
contract. No runtime is qualified by this amendment alone. D9 and D11
remain applicable; no custom build, second proxy or unapproved relaxation
is selected. SF-MCP-001 AC-14/15 remain unchanged.

### Accepted development eligibility amendment — D21–D22 (revised)

The maintainer accepted D21–D22 on 2026-12-13 in the
[initial acceptance relay](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7675417704)
and explicitly corrected their scope in the
[scope correction relay](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7675524196).
The revised scope supersedes the earlier local-only restriction and
transfer of private-development qualification. D20/D11 are amended
only for the bounded development scope.

- D21: Temporarily permit the identified official Caddy 2.11.9 image
  with compiled Go 1.27.3 and the assessed outstanding advisory
  GO-2026-6859 (extended only by D25) for loopback development, disposable synthetic
  CI/validation and the intended owner-only private WARP/Access
  development environment under D3. The known residual risk alone
  does not block this private development scope. The Technical Design
  records the exact artifact identity and constraints. Reassess upon
  artifact, advisory or exposure changes. No blanket security waiver,
  custom compilation or change to other mandatory repository checks.
  Preserve HTTPS-only ingress, F1–F3, approved behavior, isolation
  and applicable independent reviews. No public hosting, production
  use, broader enrollment or deployed real-account MCP exposure.
  CI and qualification fixtures remain synthetic. Source integration,
  source releases and actual activation remain distinct; retain
  sufficient evidence and separate applicable authority.
- D22: Work #304 retains implementation, actual private remote
  development qualification and controlled activation of the existing
  Cloudflare Tunnel. [Work #309](https://github.com/Oxelio/nolia-platform/issues/309)
  owns tracking, remediation and deployment artifact eligibility
  before production, not private-development activation. Prefer an
  eligible official image; any standard-source build requires separate
  structural acceptance. Production and public exposure remain no-go
  pending applicable #309 qualification and separate activation
  authority. No general release-policy amendment or autonomous
  deployment.

D1–D19 remain applicable. The exception does not qualify the failed
candidate or authorize unassessed advisories. Record the active
development-only restriction in effective architecture and operator
instructions at integration; remove it only after qualified remediation.
The private tunnel requires actual trust, effective access restriction,
lifecycle evidence and authorized operator actions under D3. No
unapproved account-wide policy changes. Coordinate #309 with #284
and #302 without duplicating ownership.

### Accepted field semantics amendment — D23

The maintainer accepted D23 in the
[human acceptance relay](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7677726224).
[Task #306 evidence](https://github.com/Oxelio/nolia-platform/issues/306#issuecomment-7677610357)
established that HTTP/2 Cookie normalization conflicts with the earlier
Gateway singleton contract. Cookie is not an MCP credential source;
preserving its original field count is unnecessary for that boundary.

- D23: Retain HTTP/1.1 and HTTP/2 over TLS and apply field-specific
  protocol semantics. On the exact MCP resource and protected-resource
  metadata routes, Web removes ordinary Cookie headers before forwarding
  (trailer handling is qualified by D24). Gateway treats
  any Cookie received as irrelevant and excludes Cookie alone from
  its singleton set. No Cookie parsing, credential selection,
  authentication, private protocol propagation or logging at the MCP
  boundary. Preserve generic syntax and resource limits, trusted
  ingress/origin, other applicable singleton and protocol checks,
  strict Authorization rejection and approved admission/Audit behavior.
  Do not reconstruct original HTTP/2 Cookie multiplicity or normalize
  ambiguous Authorization. Preserve API/OAuth cookies and their
  existing authentication/consent behavior.

This qualifies D4 and the scoped technical replacement contract,
not SF-MCP-001 AC-14/15 or any other functional requirement.
[RFC 9113 section 8.2.3](https://www.rfc-editor.org/rfc/rfc9113.html#section-8.2.3)
requires Cookie coalescing for HTTP/2 delivery to a generic application
or HTTP/1.1. No custom parser or additional proxy is selected.
The previous F1 failures remain historical evidence; qualify the
actual revised candidate under D9/D11. The private development/production
allocation in D21–D22 remains unchanged.

### Accepted trailer and artifact risk amendment — D24–D25

The maintainer accepted both dispositions in the
[human acceptance relay](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7678357101).
[Task #306 evidence](https://github.com/Oxelio/nolia-platform/issues/306#issuecomment-7678010010)
recorded the third F1 failure and a separate availability risk.

- D24: Retain D23 ordinary-header Cookie exclusion, but distinguish
  initial headers from trailers. Standard Web transport may discard
  or transport trailers without promotion to initial headers.
  Gateway must not use trailer values for credentials, routing,
  protocol binding, private projection, persistence or diagnostics.
  For supported MCP POST, reject any nonempty trailer section actually
  received after complete bounded reception and before trusted exchange,
  invocation or dispatch, with a sanitized protocol rejection.
  Preserve existing initial-header checks, rejection precedence,
  generic framing/resource limits, deadline and capacity. Accept
  otherwise valid bounded unknown-length bodies without trailers.
  Public metadata remains independent of body collection and never
  derives authority from or reflects trailers. No reconstruction of
  discarded fields or identical rejection status guarantee for unsupported
  trailer-bearing representations. No extra parser, proxy or runtime.
  Preserve API/OAuth behavior and SF-MCP-001 AC-14/15.
- D25: Extend D21 only to the separately assessed
  GO-2026-7051 / CVE-2026-97044 availability risk in the same pinned
  official Caddy artifact (x/net v0.60.0). Both GO-2026-6859 and
  GO-2026-7051 are temporarily accepted for the bounded development
  scope under D21–D22. No verified mitigation or measured exploitability
  is asserted. Preserve effective private isolation, TLS trust, resource
  limits, recovery and independent Security Review. Reassess upon
  artifact, advisory or exposure change. No blanket waiver, public
  or production use, or custom build. #309 owns tracking and remediation
  of both risks before production.

D24 qualifies the D23 Web exclusion contract, not the approved
functional behavior. See
[RFC 9110 section 6.5](https://www.rfc-editor.org/rfc/rfc9110.html#section-6.5).
D25 changes only the explicitly accepted risk scope. All three prior
F1 failures remain historical evidence. D9/D11, actual candidate
qualification and private-development activation in #304 remain
applicable.

### Accepted connector eligibility amendment — D26

The maintainer accepted D26 on 2026-12-14 in the
[human acceptance relay](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7686522498),
following the [independent Security Review](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7685824869).
The decision is separate from the Caddy-specific D21/D25 exceptions.

- D26: Temporarily permit the identified official cloudflared 2026.12.0
  Linux/amd64 artifact with the separately assessed GO-2026-7038 and
  GO-2026-7051 availability risks, solely for the bounded owner-only
  private development scope under D3 and D21–D22, with isolated synthetic
  qualification. The Technical Design identifies the exact artifact and
  remaining applicability uncertainty. Prefer a qualified patched
  official artifact as soon as available. Reassess upon artifact,
  advisory or exposure changes. No custom build or blanket acceptance
  of other findings.
- Restrict connector diagnostics to its own loopback interface, without
  host publication. Preserve secret isolation, effective restrictions
  on identity, enrolled device, destination and workloads, trusted TLS,
  and controlled stop, revoke and rollback procedures. Actual
  positive and negative policy, diagnostic isolation and lifecycle
  evidence remain required before qualified private activation.
  Stop under D11 if material exposure or essential isolation evidence
  cannot be established.

This acceptance addresses the named residual risks, not their remediation,
whole-binary non-applicability or independent review and validation.
No public exposure, production use, broader enrollment, deployed
real-account MCP access, or autonomous operator action is authorized.
[Work #311](https://github.com/Oxelio/nolia-platform/issues/311) tracks connector
remediation separately from the Caddy remediation assigned to #309.
All remaining applicable gates and D1–D25 constraints are preserved.

If standard Caddy cannot satisfy a material guarantee without
disproportionate workarounds, return to Architecture Design. Nginx-only with
managed TLS remains the alternative, not a second supported runtime.

## Consequences

The Web runtime can provide static content, HTTP routing and automatic
private TLS without a second reverse proxy. The tunnel remains a
transport, not an IAM or OAuth authority. Certificate storage introduces
a durable operational security asset. Configuration and tests must adapt
to Caddy's distinct parser, logging and transport semantics; native
capabilities alone are not equivalence evidence.

[TD-WEB-INGRESS-001](../../technical-designs/TD-WEB-INGRESS-001.md) owns
the scoped replacement design and qualification. Resolve any target-level
incompatibility before Readiness. Preserve effective guarantees of
[TD-MCP-RUNTIME-001](../../technical-designs/TD-MCP-RUNTIME-001.md)
and [TD-HTTP-LOG-REDACTION-001](../../technical-designs/TD-HTTP-LOG-REDACTION-001.md)
while replacing their Nginx-specific implementation assumptions in the
qualified scope. The previous technical designs remain historical evidence
of their own Works.

The replacement was integrated through
[PR #310](https://github.com/Oxelio/nolia-platform/pull/310) at
`f9ea4e6ddd2c8df2fe261e6603eb404ea57093ad`.
The [current architecture](../overview.md),
[backend runtime operations](../../development/backend-runtime-operations.md)
and [testing](../../development/testing.md) describe the integrated source
architecture and its operational restrictions. Nginx is no longer the Web
runtime on main. No new
functional behavior, public hosting, real-account exposure, hosted-client
qualification or MCP activation is authorized. [Work #302](https://github.com/Oxelio/nolia-platform/issues/302)
owns the separate deployed-client and activation obligations.
