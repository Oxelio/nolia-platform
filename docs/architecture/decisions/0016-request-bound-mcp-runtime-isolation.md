# ADR-0016 — Request-bound MCP runtime isolation

**Status:** Accepted

**Content status:** Canonical

**Document type:** Architecture Decision Record

**Domain:** MCP / Delegated authorization / Backend runtime security

## Context

[Work #254](https://github.com/Oxelio/nolia-platform/issues/254) absorbs the
defense-in-depth exploration of Work #258. Work #255 separated durable
background execution; Work #256 separated OAuth issuance and private
protocol credentials. At baseline `bf4e46ae1ba391941b66e8ec63f9456380d68b2b`,
MCP was hosted in the API and admission used the provider-independent
opaque access-token reader and authoritative IAM transaction.

The adopted Method is `703051af50189a70399d82c82ca0f2b17c35f998`.
The maintainer's long-term direction is capability parity between human
and AI access channels, subject to effective roles, permissions,
delegation, context and applicable confirmations. This is a design driver,
not approval of new behavior or automatic privilege inheritance.

## Problem and decision drivers

Process isolation alone does not constrain a compromised protocol host
that holds PostgreSQL access, access-token key material or reusable
credentials. A caller-selected subject or permission cannot establish
authority in that threat model. The exposed protocol implementation must
not be able to substitute a requested operation or its arguments, dispatch
arbitrary application functions, or fabricate an authoritative business effect.
Distinguish trusted execution from the integrity of its external presentation.

Preserve a single IAM authority, autonomous bounded contexts, inward
dependencies, current admission and revocation semantics, public MCP
behavior and activation gates. Preserve independent execution when API
or issuer is stopped, coordinated releases, and clean replacement.
Support future sensitive capabilities without speculative generic policy
engines or new approved operations.

## Alternatives considered

| Alternative                                                    | Benefit                                                                                        | Limitation                                                                                         |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Keep MCP in API or extract package only                        | Simplicity                                                                                     | Shared failure and privilege boundary                                                              |
| Independent direct composition (3A)                            | No network hop                                                                                 | Compromised host can bypass application subject checks using SQL privileges                        |
| Direct composition with RLS or constrained SQL                 | Narrower data access                                                                           | Requires non-forgeable subject; risks transferring business policy to SQL                          |
| API mediation (3B)                                             | Existing trusted host                                                                          | MCP depends on API availability                                                                    |
| Private executor (3C)                                          | No direct SQL or key custody in protocol host                                                  | Reusable bearer tokens observed by host can be misused                                             |
| Request-bound Gateway/Executor and isolated protocol host (3D) | Removes reusable credential custody; independent protocol validation and wire-result integrity | Duplicated protocol interpretation and response construction; isolated SDK reduces to receipt/veto |
| Finite trusted protocol implementation without SDK peer        | Removes redundant peer                                                                         | Owns evolving protocol implementation and broadens trusted protocol surface                        |
| Request-bound Gateway/Executor with normal SDK lifecycle (3C+) | Retains credential and business execution isolation without a second protocol engine           | Trusts SDK for complete protocol validity and external presentation; requires private callback     |

## Decision

**Accepted option:** 3C+, as defined by the
[revised decisions R1–R12](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7522131583)
and [technology isolation refinement](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7524705311),
as amended by the [private adapter decision](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7537775792).

Use two independently executable MCP components, tentatively
`apps/mcp-gateway` and `apps/mcp`. The trusted Gateway receives the original
request through trusted ingress, holds its credential, establishes a bounded,
unambiguous business invocation with immutable validated arguments, and
owns authoritative IAM admission and execution. Co-locate binding and
execution, not a second protocol engine or distributed invocation store.

The isolated protocol host receives only necessary sanitized protocol data
and a short-lived opaque single-use reference. It has no PostgreSQL identity,
OAuth key rings, reusable external bearer credential custody through the
normal credential path, Redis, SMTP or generic Outbox capability. It cannot
supply an authoritative actor, permission, arbitrary operation or altered
arguments. Atomically consume the reference at its originating instance
through a private authenticated callback associated with the live request.
The trusted Gateway owns actual effects, minimal result projection, denial
and failure classification and authentic Audit attribution. The SDK owns
complete protocol validity, negotiation, dispatch and external presentation,
including normal response serialization. The protocol host receives only
the permitted typed outcome; it does not become an authorization authority.

The protocol runtime composes a private inbound adapter for the TypeScript
MCP SDK within its own application workspace. Keep SDK-specific imports,
types and protocol mapping confined to that adapter and its focused tests.
A separate SDK workspace is not justified by the current single consumer
or by the runtime security boundary. Reconsider extraction if a concrete
reuse, independent build or qualification need arises. The closed private
execution contract is SDK-independent and may use a minimal shared technical
workspace when its actual cross-runtime schemas and ownership warrant it.
Neither application imports the other's private implementation. Prefer no
SDK dependency in the trusted Gateway. Any narrow public validation
dependency required there must be explicitly justified and included in its
trusted computing base. No private SDK imports, generic MCP provider
abstraction, alternative implementation or new business bounded context
is required. Verify module and runtime dependency confinement; physical
package separation is not a security sandbox.

IAM remains the sole grant authority. Reuse existing provider-independent
credential resolution, current account/client/grant/permission/lineage
checks and shared PostgreSQL admission fence. Preserve the admitted-before-
revocation rule of the approved delegated authorization specification.
The two MCP components implement one logical OAuth protected resource.
No independent grant store or distributed transaction.

The Gateway has a dedicated restricted PostgreSQL identity. OAuth and
Gateway alone hold the necessary access-token keys; OAuth retains private
issuer artifacts and keys. Remove ordinary admission and access-token
key custody from API while retaining its administrative resource catalog
and IAM lifecycle responsibilities. Use explicit workload authentication
and private transport; mutual TLS is the preparation candidate, not an
additional approved business-authentication mechanism. Separate workload
identity from delegated authority.

Segment networks, minimize secrets and container privileges, bound
resources, deadlines, request/response sizes and concurrency, and test
effective isolation. Preserve optional activation and the canonical public
resource URI. Use coordinated preparation and releases, complete replacement
of embedded MCP with no legacy path, and preserve compatible credentials,
IAM state and Outbox. No destructive reset is authorized.

Future sensitive operations must use owner-approved application contracts,
effective delegated authority and applicable operation-specific confirmation
or authentication policy. An untrusted presentation must not be the sole
proof of confirmation or outcome when the approved policy requires independent
trusted evidence. The current approved MCP operations are unchanged.
No delegated administration, account deletion, MFA/password handling,
machine-to-machine authority or new step-up flow is authorized by this ADR.

## Consequences and limits

The primary compromise scenario concerns the isolated protocol process,
not the Gateway, issuer, database, ingress or host/kernel. Target guarantees
are no direct SQL/key access, no reusable external bearer custody through
the normal credential path, no substitution of bound business subject,
operation or arguments, and no repeated consumption of a bound invocation.
These are not yet production evidence. The host can consume a live invocation
prematurely even if SDK-only protocol checks would normally reject it, falsify
responses, discovery, challenges or presentation, observe legitimately returned
data, and delay or deny service. It cannot by falsifying a response create an
authoritative business effect or authentic Audit fact. Normal execution must
still preserve the approved external behavior. Request binding does not prove
human intent against a malicious authorized client and is not general business
idempotency or external replay prevention. Do not claim to detect credentials
arbitrarily embedded in user-supplied data.

A private callback and authenticated channel require lifecycle, certificate,
capacity, affinity and version coordination. Before Readiness, establish
the feasibility of request binding with the normal SDK lifecycle, real callback
and error mapping in both supported protocol eras. Verify dependency
confinement as well as security boundaries. If this requires a duplicate wire
engine or a material revision of the accepted assurances, return to Architecture
Design rather than weaken the boundary.

## Structural acceptance and historical rationale

On 2026-12-08 the maintainer first accepted 3D (D1–D14), recorded in the
[initial acceptance relay](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7504751894).
The [published feasibility spike](https://github.com/Oxelio/nolia-platform/tree/d2ad8525fdccf051ed266f8905429b93bbebc904/scripts/spikes/mcp-runtime)
demonstrated the synthetic request-local mechanism and trusted finite response
construction, but exposed profile compatibility gaps and the limited value of
an SDK reduced to receipt/veto. F1/F3 were partially resolved and F2 resolved
for the experimental mechanism. Maintaining two protocol interpretations and a
finite formatter was judged disproportionate. The Work returned to Architecture
Design; the comparison retained a private privilege boundary rather than
accepting the broader trusted SDK/direct SQL exposure of 3A.

The maintainer then approved 3C+ R1–R12 with the technology-isolation refinement,
including the two explicit residual risks above. The
[revised acceptance relay](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7524782442)
records the human response and scope; it is not a maintainer-authored GitHub
approval. This replaces the earlier unintegrated 3D target.

On 2026-12-09 the maintainer accepted the scoped R1/R2/R5/R12 amendment,
recorded in the [private adapter acceptance relay](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7537996611).
It replaces only the dedicated SDK workspace requirement with the
application-private adapter and proportionate technical contract boundary.
ADR-0009 permits specialized packages without requiring one per technology;
ADR-0013 treats MCP as an inbound adapter. The private OAuth protocol
integration illustrates the same placement pattern. A separate SDK
workspace would not inherently violate DDD, but has no demonstrated
additional benefit sufficient to justify its overhead here. All other
3C+ decisions, including R11 residual risks, remain unchanged. Git preserves
the earlier design; no parallel ADR is needed. These acceptances do not
establish Readiness, implementation or deployment evidence, merge authority,
new functional approval or real-account activation.

## Relationship and synchronization

This decision became effective in the repository with the integration of
[PR #301](https://github.com/Oxelio/nolia-platform/pull/301) at
`d6b254954651bbae97e1d5de0ef10013050ab549`. It supersedes the embedded MCP hosting in
[ADR-0013](0013-mcp-inbound-adapter-and-runtime-composition.md) and updates
the resource-host placement and key custody in
[ADR-0015](0015-independent-oauth-runtime-and-credential-isolation.md).
Their authorization and protocol rationale remains. The local composition
and coordinated release principle of
[ADR-0014](0014-modular-backend-runtime-composition.md) remains applicable;
the new private network boundary is justified by trust separation, not
code reuse.

[TD-MCP-RUNTIME-001](../../technical-designs/TD-MCP-RUNTIME-001.md) owns
the scoped technical design. Approved
[MCP](../../specifications/SF-MCP-001.md) and
[delegated authorization](../../specifications/SF-DELEGATED-AUTHORIZATION-001.md)
specifications own product behavior. The [architecture overview](../overview.md),
[dependency rules](../dependency-rules.md), [packages](../packages.md),
[IAM security](../iam-security.md), and
[backend operations](../../development/backend-runtime-operations.md)
describe the integrated source architecture and operational requirements.
Integration does not establish deployment, hosted-client qualification or
real-account activation. Those remaining obligations are tracked by
[Work #302](https://github.com/Oxelio/nolia-platform/issues/302).
