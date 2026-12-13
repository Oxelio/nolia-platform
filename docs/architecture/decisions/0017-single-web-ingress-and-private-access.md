# ADR-0017 — Single Web ingress and secure private access

**Status:** Accepted

**Content status:** Accepted Target (not effective Current Truth)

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

| Alternative | Benefit | Limitation |
| --- | --- | --- |
| Nginx-only with managed TLS | Mature, existing qualified transport and logging behavior | Separate private certificate lifecycle and trust provisioning |
| Caddy in front of Nginx | Retains existing routes; demonstrated private TLS | Two permanent proxies, more trust hops and overlapping responsibilities |
| Caddy-only | Native TLS/private PKI, HTTP routing, static files and future balancing | Must qualify security-sensitive differences in HTTP parsing, buffering, retries and logging |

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
- D2: Web owns edge TLS and certificate lifecycle. Retain local HTTP
  without the tunnel; private remote ingress is HTTPS-only. Persist and
  protect the private CA, distribute only trust certificates and provide
  rotation and removal procedures. Public CA deployment is separate.
- D3: Cloudflared is optional and can reach only the intended ingress.
  Use narrowly scoped private hostname routing, client enrollment and
  effective Access/network restrictions. Remove remote HTTP after HTTPS
  qualification. Do not commit credentials.
- D4: Gateway remains authoritative for singleton/protocol rejection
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
The amendment preserves D1–D8 and their conditions.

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

Synchronize [current architecture](../overview.md),
[backend runtime operations](../../development/backend-runtime-operations.md)
and [testing](../../development/testing.md) when the replacement is
effective. Until then Nginx remains Current Truth on main. No new
functional behavior, public hosting, real-account exposure, hosted-client
qualification or MCP activation is authorized. [Work #302](https://github.com/Oxelio/nolia-platform/issues/302)
owns the separate deployed-client and activation obligations.
