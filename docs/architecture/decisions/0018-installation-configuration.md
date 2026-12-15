# ADR-0018 — Installation configuration authority and lifecycle

**Status:** Accepted

**Content status:** Accepted Target (not effective Current Truth)

**Document type:** Architecture Decision Record

**Domain:** Infrastructure composition and operations

**Work:** [#313](https://github.com/Oxelio/nolia-platform/issues/313)

## Context and problem

The baseline source at `f520fef6c6afdd4b9d7aec5976ff5a123917a0ed` has a declarative
Compose topology and independent runtime configuration contracts, but operator
inputs, secrets and derived values are repeated across Compose, native
environment files and operating instructions. Web origin canonicalization,
database role reconciliation and project-scoped persistent resources make
configuration divergence a security and state-integrity issue, not just
a developer convenience issue.

See the [source-grounded exploration](https://github.com/Oxelio/nolia-platform/issues/313#issuecomment-7748813795)
and [maintainer acceptance of D1 and D2](https://github.com/Oxelio/nolia-platform/issues/313#issuecomment-7749540073).

## Alternatives

- Compose and independently authored native environment files: minimal
  tooling, but no adequate shared derivation, persistent identity or safe
  adoption boundary.
- One shared runtime configuration model or custom orchestrator: can centralize
  setup, but couples independent workloads and duplicates Compose's ownership.
- One operator configuration authority with bounded preparation tooling and
  independent runtime projections: resolves the shared inputs without changing
  domain ownership or replacing Compose. Selected.

## Decision

**D1 — Installation configuration authority.** Each installation has one
operator-owned configuration authority and a protected persistent source of
secrets and identities. Native and Compose runtime configuration are
deterministic projections, not independent authoring authorities. Compose owns
declarative topology and lifecycle mechanics; each runtime owns its own
contract and validation. A small tool may initialize, resolve, validate,
project and invoke bounded startup; it is not a runtime service or generic
orchestration/configuration framework. A prepared installation supports native
Compose operations. Replace redundant manual authoring paths after conversion.

**D2 — Explicit lifecycle and preservation.** Initialization is distinct from
adoption of an existing installation. Generate independent persistent
credentials explicitly for new installations. Before first managed startup
adopt existing project and volume identities, credentials, issuer/resource,
key rings, CA/workload material and provider settings. Missing or ambiguous
state fails closed before database preparation. No implicit rotation, reset,
CA trust installation, origin/issuer switch or change of exposure. Use a
one-time documented conversion and recoverable rollback, not permanent legacy
adapters. Restart/stop preserve state; update uses a coherent image set and
existing serialized preparation/cutover policy.

## Consequences

The operator learns fewer inputs; configuration coherence can be tested without
booting every workload. The tooling and projections become security-sensitive
composition code and must protect state and secret distribution. Independent
runtime contracts remain authoritative at their boundaries; a unified operator
interface is not shared credential custody. The preparation tool is not an
additional production runtime dependency.

The [scoped Technical Design](../../technical-designs/TD-INFRA-CONFIG-001.md)
owns execution details. Preserve [ADR-0015](0015-independent-oauth-runtime-and-credential-isolation.md),
[ADR-0016](0016-request-bound-mcp-runtime-isolation.md) and
[ADR-0017](0017-single-web-ingress-and-private-access.md). No change to product
behavior or production eligibility is authorized.

Synchronize [current architecture](../overview.md),
[getting started](../../development/getting-started.md) and
[backend operations](../../development/backend-runtime-operations.md) only
when the target becomes effective. Integration does not authorize actual
operator cutover, credential rotation or exposure.
