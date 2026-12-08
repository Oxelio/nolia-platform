# ADR-0016 — Request-bound MCP runtime isolation

**Status:** Accepted

**Content status:** Accepted structural target; not effective current architecture

**Document type:** Architecture Decision Record

**Domain:** MCP / Delegated authorization / Backend runtime security

## Context

[Work #254](https://github.com/Oxelio/nolia-platform/issues/254) absorbs the
defense-in-depth exploration of Work #258. Work #255 separated durable
background execution; Work #256 separated OAuth issuance and private
protocol credentials. At baseline `bf4e46ae1ba391941b66e8ec63f9456380d68b2b`,
MCP remains hosted in the API and admission uses the provider-independent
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
arbitrary application functions, or fabricate an authoritative success.

Preserve a single IAM authority, autonomous bounded contexts, inward
dependencies, current admission and revocation semantics, public MCP
behavior and activation gates. Preserve independent execution when API
or issuer is stopped, coordinated releases, and clean replacement.
Support future sensitive capabilities without speculative generic policy
engines or new approved operations.

## Alternatives considered

| Alternative | Benefit | Limitation |
| --- | --- | --- |
| Keep MCP in API or extract package only | Simplicity | Shared failure and privilege boundary |
| Independent direct composition (3A) | No network hop | Compromised host can bypass application subject checks using SQL privileges |
| Direct composition with RLS or constrained SQL | Narrower data access | Requires non-forgeable subject; risks transferring business policy to SQL |
| API mediation (3B) | Existing trusted host | MCP depends on API availability |
| Private executor (3C) | No direct SQL or key custody in protocol host | Reusable bearer tokens observed by host can be misused |
| Request-bound Gateway/Executor and isolated protocol host (revised 3D) | Removes reusable credential custody from isolated host and binds original operation | Additional trust boundary, request/response validation and operational cost |

## Decision

**Accepted option:** revised 3D, as defined in the
[Architecture Design checkpoint D1–D14](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7504670374).

Use two independently executable MCP components, tentatively
`apps/mcp-gateway` and `apps/mcp`. The trusted Gateway receives the original
request through the trusted ingress, holds its credential, validates the
security-relevant transport and protocol profile, and binds the immutable
operation and arguments. Co-locate authoritative admission and execution
with binding to avoid a separate credential-bearing network service or
distributed invocation store.

The isolated protocol host receives only necessary sanitized request data
and a short-lived opaque single-use reference. It has no PostgreSQL
identity, OAuth key rings, reusable external bearer credential custody,
Redis, SMTP or generic Outbox capability. It cannot supply an authoritative
actor, permission, arbitrary operation or altered arguments. Atomically
consume the reference at its originating instance. The trusted boundary
owns business admission, operation selection, minimal result projection,
audit attribution and authoritative response outcome. Worker output is not
authority for an effect or a successful result.

IAM remains the sole grant authority. Reuse existing provider-independent
credential resolution, current account/client/grant/permission/lineage
checks and shared PostgreSQL admission fence. Preserve the admitted-before-
revocation rule of the approved delegated authorization specification.
The two MCP components implement one logical OAuth protected resource.
No new bounded context, independent grant store or distributed transaction.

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
or authentication policy. The current approved MCP operations are unchanged.
No delegated administration, account deletion, MFA/password handling,
machine-to-machine authority or new step-up flow is authorized by this ADR.

## Consequences and limits

A compromised isolated protocol process cannot independently select a
different authorized subject or operation, read the database directly or
use issuer keys. These are target guarantees to be demonstrated, not
evidence of effective isolation. The Gateway, issuer, database, ingress and
host/kernel remain trusted in the primary threat model. Request binding
does not prove human intent against a malicious authorized external client;
authorized data disclosure, presentation deception, denial of service and
new external request replay remain residual risks. One-shot internal
references are not a general business-idempotency mechanism.

The additional process and authenticated channel require lifecycle,
certificate, capacity and version coordination. Authoritative parsing,
dispatch and result integrity must be shown compatible with the supported
MCP profile without a fragile second full SDK implementation. If that
cannot be established, return to Architecture Design rather than relax
the accepted trust boundary.

## Structural acceptance

On 2026-12-08 the maintainer accepted revised 3D and D1–D14 in the design
conversation. The [acceptance relay](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7504751894)
records the exact human response and scope; it is not a maintainer-authored
GitHub approval. This acceptance does not establish Readiness, implementation
or deployment evidence, merge authority, new functional approval or
real-account activation.

## Relationship and synchronization

When effective, this target supersedes the embedded MCP hosting in
[ADR-0013](0013-mcp-inbound-adapter-and-runtime-composition.md) and updates
the resource-host placement and key custody in
[ADR-0015](0015-independent-oauth-runtime-and-credential-isolation.md).
Their authorization and protocol rationale remains. The local composition
and coordinated release principle of
[ADR-0014](0014-modular-backend-runtime-composition.md) remains applicable;
the new private network boundary is justified by trust separation, not
code reuse. Existing decisions remain effective at the baseline.

[TD-MCP-RUNTIME-001](../../technical-designs/TD-MCP-RUNTIME-001.md) owns
the scoped technical design. Approved
[MCP](../../specifications/SF-MCP-001.md) and
[delegated authorization](../../specifications/SF-DELEGATED-AUTHORIZATION-001.md)
specifications own product behavior. Update current architecture overview,
dependencies, packages, IAM security, runtime operations, testing, CI and
manual validation when the accepted target becomes effective. Retain
historical rationale and document any actual deployment separately.
