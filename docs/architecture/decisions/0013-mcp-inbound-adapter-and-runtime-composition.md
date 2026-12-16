# ADR-0013 — MCP inbound adapter and runtime composition

**Status:** Accepted

**Content status:** Accepted

**Document type:** Architecture Decision Record

**Domain:** API composition and delegated account access

In the pre-#254 architecture after Work #256, [ADR-0015](0015-independent-oauth-runtime-and-credential-isolation.md)
owned the issuer placement and provider-independent admission path, and MCP
used the API placement established here. [ADR-0016](0016-request-bound-mcp-runtime-isolation.md)
owns the accepted replacement for that MCP placement.

## Context

[Work #214](https://github.com/Oxelio/architecture-web/issues/214) has an
[approved functional scope](../../specifications/SF-MCP-001.md) for private
account self-service through MCP. [ADR-0012](0012-oauth-authorization-server-integration-and-grant-authority.md)
is effective in the generic delegated authorization path. IAM owns grants
and admission. Notifications owns preferences. The
[technical design](../../technical-designs/TD-MCP-001.md) and
[loopback spike](https://github.com/Oxelio/nolia-platform/blob/09043448770c8a96bcc13f3c6e90b8b1feb514f8/scripts/spikes/mcp/README.md) provide evidence for
deciding where MCP should run.

## Problem

An MCP resource needs its own transport, OAuth resource discovery, tool shapes
and Apps assets. The placement choice affects whether it can call final
admission and the public application operations directly, and whether MCP load
shares the first-party failure domain.

## Decision drivers and constraints

- Preserve the current IAM authority, final admission and revocation ordering.
- Depend on the public IAM and Notifications contracts.
- Keep provider, SDK, Fastify and UI types at the infrastructure edge.
- Support private approved clients, independent permissions, and text and
  interactive presentation.
- Keep production exposure conditional on accepted activation evidence.

## Options considered

| Option                                                    | Advantages                                                                                                                                                            | Trade-offs                                                                                                                                                                  |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API-local inbound adapter in the existing Fastify runtime | Direct use of the existing OAuth adapter and application contracts. One composition and a direct transaction path. Loopback evidence covers OAuth, text and UI calls. | Shares process resources and availability with first-party traffic. Needs explicit ingress, request budgets and activation telemetry.                                       |
| Separately deployed MCP application                       | Independent scaling, deployment and process failure domain.                                                                                                           | Needs an authenticated admission and command boundary to preserve authority and revocation ordering. Adds network failure modes and operational overhead.                   |
| MCP-to-HTTP mediation                                     | Reuses HTTP routing and could centralize traffic limits.                                                                                                              | Existing HTTP handlers expect a first-party session and return first-party projections. A supported delegated transport contract and another request hop would be required. |

## Decision

**Accepted option:** A logically separate MCP inbound adapter composed
in the existing Fastify API. Use the existing OAuth admission boundary for the
explicitly configured MCP resource and invoke the public application contracts. Keep
resource discovery, transport and the stateless tool/view contracts within
the adapter. The spike supports this placement without a new persistence or
cross-context boundary.

The maintainer [accepted the structural decision](https://github.com/Oxelio/architecture-web/issues/214#issuecomment-7247577317)
on 2026-11-29 for PR #227 at `8af1997f64e2eb3e0a017a0c6b696d840f58feab`,
following [independent review](https://github.com/Oxelio/architecture-web/pull/227#pullrequestreview-6100561130).
The [Technical Design](../../technical-designs/TD-MCP-001.md) remains Proposed
pending technical decisions and hosted-client validation.

## Consequences

The adapter can share the existing transaction path and use consistent
request-scoped admission for conversational and interactive calls. It also
shares ingress, runtime capacity and deployment with the first-party API.
The technical design retains hosted interoperability, privacy, concurrency,
key rotation and recovery verification. Reconsider independent deployment if
representative operational evidence shows that the shared process cannot
meet the agreed isolation or capacity needs.

## Target and synchronization

[ADR-0016](0016-request-bound-mcp-runtime-isolation.md) supersedes the
API placement. MCP remains an inbound adapter. The Gateway owns admission
and business execution, and the isolated MCP runtime owns the protocol adapter.

[SF-MCP-001](../../specifications/SF-MCP-001.md) is the approved behavioral
target. Synchronize the [architecture overview](../overview.md),
[packages](../packages.md), [dependency rules](../dependency-rules.md) and
[IAM security](../iam-security.md) when an accepted implementation takes
effect. The accepted [Work #215 activation obligations](https://github.com/Oxelio/architecture-web/issues/215#issuecomment-7243785996)
remain prerequisites for real account access. Implementation Readiness and pilot
exposure require their respective decisions.
