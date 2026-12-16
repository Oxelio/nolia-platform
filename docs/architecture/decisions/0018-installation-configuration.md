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
  first-start boundary.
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
Compose operations. Retire redundant manual authoring paths.

**D2 — Fresh initialization and preservation.** The
[maintainer decision](https://github.com/Oxelio/nolia-platform/issues/313#issuecomment-7776673138)
supersedes initial conversion of unmanaged installations. This is an intentional
pre-production breaking change: initialize only a new project with unused
storage and independent persistent credentials. Never import, overwrite,
remove, reset or silently reuse unknown resources. On conflict, stop and
direct the operator to an isolated project and volumes. Keep current schema
initialization and migrations for the new installation.

Bind one protected local authority and preparation journal to the installation.
Missing or ambiguous state is not proof of first startup. Restart, stop,
reconfiguration and explicit updates preserve storage, credentials, key rings,
issuer/resource and trust identities. Updates use a coherent image set and
the existing serialized preparation/cutover policy. No implicit rotation,
CA trust installation, origin/issuer switch or change of exposure.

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
