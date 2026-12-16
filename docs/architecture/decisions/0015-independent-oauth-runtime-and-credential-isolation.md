# ADR-0015 — Independent OAuth runtime and credential isolation

**Status:** Accepted

**Content status:** Canonical

**Document type:** Architecture Decision Record

**Domain:** IAM / Delegated authorization / Backend composition

## Context

[Work #256](https://github.com/Oxelio/nolia-platform/issues/256) follows the
Worker extraction in ADR-0014. At the design baseline for Work #256, the
OAuth provider and MCP admission were composed inside the API, shared an
artifact key ring, and used one protocol-artifact table. IAM already owned
effective grants, immutable permission generations, revocation and
authoritative admission.

## Problem

The OAuth issuer must have an independent executable lifecycle without
making existing MCP access depend on an issuer process or transferring
business authorization authority to a protocol provider. Moving the existing
composition unchanged would retain unnecessary issuance dependencies,
database privileges and cryptographic exposure in the resource host.

## Decision drivers

- Preserve approved delegated authorization and MCP behavior, the existing
  public issuer and endpoint profile, transactional ordering and privacy.
- Retain explicit modular composition and the existing primary PostgreSQL
  database; no remote business-service boundary solely for composition.
- Isolate issuer-only state and keys, not merely processes.
- The maintainer authorizes clean internal replacement and a narrowly scoped
  non-production protocol-state reset; no permanent legacy implementation.
- Independent runtime operations do not imply independent version releases.

## Alternatives

| Alternative                                                            | Benefit                                     | Trade-off                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------- |
| Keep the embedded issuer                                               | No new deployment                           | API lifecycle and credential exposure remain coupled                               |
| Extract issuer and use HTTP introspection                              | Private credential lookup in issuer         | Network dependency for every admission; new consistency and availability boundary  |
| Extract issuer with local admission and one key ring, filtered storage | Reuses existing credential representation   | Shared keys can decrypt unrelated artifacts if data isolation fails                |
| Extract issuer with local admission, separate keys and storage         | Independent admission and layered isolation | New credential persistence mapping, key rotation and controlled cutover            |
| Switch to self-contained JWT access tokens                             | Public-key verification                     | Changes credential representation; current IAM and family authority still required |
| Replace OAuth provider or adopt an identity platform                   | May offer different operational features    | Broader integration and authority risk; outside this Work                          |

## Decision

**Accepted option:** Independent issuer with local opaque access-token
admission and separate access-token and issuer-private cryptographic/storage
boundaries.

Create the executable application `apps/oauth` with its own image,
configuration, lifecycle, PostgreSQL runtime identity and existing issuer
routes. Keep Fastify and the evaluated `oidc-provider` 9.15.1 profile.
IAM remains the sole business authorization authority. Preserve the current
PostgreSQL transaction fences, durable Outbox and commit-before-success
protocol guarantee; no separate authority, broker or distributed transaction.

Resource admission is a locally composed capability independent of the
provider and its process. Resolve the opaque access credential and its
family and evaluate IAM authority in one bounded shared transaction.
Share narrow provider-independent access-credential infrastructure and a
public protected-resource descriptor; keep provider-specific callbacks,
interactions, issuance and maintenance private to OAuth. Keep MCP tool
mapping private to its host. No private cross-application imports.

Use independent access-token and private protocol-artifact key rings and
separate access-token persistence. Only OAuth holds private artifact,
session-binding, cookie and private signing keys. The resource runtime
holds the necessary access-token keys and only read access to required
protocol lineage and access-token records. It has no direct access to
private artifacts or pending interactions. Reuse existing cryptographic
primitives, opaque tokens and coordinated PostgreSQL preparation. Do not
replace this with a shared master artifact key or an intermediate legacy
storage path.

Keep MCP in the API for this Work. Token exchange and refresh remain
available with API stopped when their prerequisites are healthy. Existing
token MCP admission remains available with OAuth stopped. Interactive
sign-in and consent continue to rely on first-party session capabilities.
Move protocol maintenance to OAuth; preserve the Worker and Web roles.

The authorized non-production cutover may invalidate existing OAuth
credentials/families and pending protocol interactions. Preserve IAM
accounts, clients, grants, permission history, first-party sessions and
unrelated durable state. Affected clients perform a fresh explicit
authorization flow; do not silently restore revoked grants or bypass
consent. No implicit destructive startup, legacy reader or parallel issuer.

## Structural acceptance

The maintainer explicitly accepted revised D1–D12, including level-3
isolation and the controlled protocol-state reset, in the design
conversation. The [checkpoint](https://github.com/Oxelio/nolia-platform/issues/256#issuecomment-7444614611)
and [acceptance relay](https://github.com/Oxelio/nolia-platform/issues/256#issuecomment-7444675256)
record the scope and exact human disposition. The relay is not a
maintainer-authored GitHub approval. This acceptance does not establish
Readiness, implementation evidence, merge authority or deployment status.

## Consequences

The issuer and admission host can restart independently, and private
protocol credentials are separated from access-token storage and keys.
A compromised resource process still has access-token key material and its
legitimate IAM capabilities; this is defense in depth, not complete
compromise containment. There is another runtime, connection budget,
secret distribution and coordinated rotation/cutover to operate.
Provider adapter behavior, lineage, concurrency, erasure and response
buffering require executable verification.

## Relationship and synchronization

This decision supersedes only the embedded issuer placement in
[ADR-0012](0012-oauth-authorization-server-integration-and-grant-authority.md)
and the provider-local admission coupling in
[ADR-0013](0013-mcp-inbound-adapter-and-runtime-composition.md).
Their authorization, protocol and MCP responsibility rationale remains.
[ADR-0014](0014-modular-backend-runtime-composition.md) remains applicable.
The approved [delegated authorization](../../specifications/SF-DELEGATED-AUTHORIZATION-001.md)
and [MCP](../../specifications/SF-MCP-001.md) specifications own behavior.
[TD-OAUTH-001](../../technical-designs/TD-OAUTH-001.md) owns implementation
design, not current truth. The decision became effective in the repository
with the integration of [PR #277](https://github.com/Oxelio/nolia-platform/pull/277).
The [overview](../overview.md), [dependency rules](../dependency-rules.md),
[packages](../packages.md), [IAM security](../iam-security.md), and
[backend operations](../../development/backend-runtime-operations.md)
describe the integrated architecture and its operational requirements.
Integration and source release publication do not establish deployment or
execution of the controlled cutover. [ADR-0016](0016-request-bound-mcp-runtime-isolation.md)
supersedes API placement for MCP and transfers resource admission to the
Gateway. The issuer-private storage and key isolation decisions still apply.
