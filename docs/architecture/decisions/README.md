# Architecture Decision Records

Architecture Web ADRs implement the generic decision and ownership policy in
[Artifact ownership](../../../external/software-engineering-method/artifact-ownership.md) and the ADR trigger in
[Work classification](../../../external/software-engineering-method/work-classification.md).

An ADR owns the context, alternatives, rationale, and consequences of a durable
structural architecture decision. It is transversal, not a mandatory feature
stage. Routine naming, formatting, or obvious local implementation choices do
not need ADRs.

New records **SHOULD** use `NNNN-short-title.md` and the
[ADR template](../../project/templates/adr.md). An accepted target decision does
not make the target architecture effective immediately: synchronize current
architecture documentation when the decision becomes effective in the system.

## Register

Aggregates and their consistency boundaries are detailed in
[ADR-0004](0004-aggregates-and-consistency.md).
Domain Events, the outbox, and exchanges with Audit and Notifications are
detailed in [ADR-0005](0005-domain-events-messaging.md).
The separation between accounts, login identities, and authenticators is
detailed in
[ADR-0006](0006-iam-account-identities-and-authenticators.md).
The historical flat migration is detailed in [ADR-0007](0007-package-first-workspace-topology.md).
[ADR-0009](0009-grouped-workspace-topology.md) supersedes it with the explicitly accepted grouping by architectural responsibility.

### ADR-0001 — Technology-independent IAM core

**Status: accepted**

IAM rules must remain stable when PostgreSQL, Redis, hashing, or email
providers change. Use cases therefore depend on abstract application ports.
Infrastructure packages implement them, and the API selects adapters.

The core is testable in isolation and alternatives can coexist. A port change
must, however, update all adapters and test doubles.

### ADR-0002 — Specialized pnpm monorepo packages

**Status: de facto accepted**

The `apps/*` and `packages/**` workspace separates private applications,
IAM core, Foundation, ESLint tooling, and each infrastructure technology.
Boundaries are visible in manifests and exports, at the cost of more packages
and cross-package validation. No independent publication policy is established.

### ADR-0003 — Manual composition in the API

**Status: accepted**

`apps/api/src/composition-root` creates PostgreSQL and Redis, instantiates
adapters, calls `createIam`, and exposes `dispose`. This keeps the startup
graph explicit and framework-free. Replacing a technology changes the
composition point, which is the intended extension seam.

[ADR-0010](0010-iam-erasure-evidence.md) records the accepted target for
IAM-owned erasure evidence for delivery eligibility.

[ADR-0011](0011-iam-recipient-directory-queries.md) records IAM ownership of
recipient directory queries and the original API adapter placement.

[ADR-0012](0012-oauth-authorization-server-integration-and-grant-authority.md)
records the original provider integration and IAM grant-authority decision.
ADR-0015 updates issuer placement and credential isolation.

[ADR-0013](0013-mcp-inbound-adapter-and-runtime-composition.md) records the
original MCP adapter placement in the existing Fastify runtime.
ADR-0016 supersedes that placement.

[ADR-0014](0014-modular-backend-runtime-composition.md) records the decision
implemented by Work #255. It generalizes ADR-0003 and moves the recipient
adapter from the original ADR-0011 location to the Worker. See the
[architecture overview](../overview.md) for source composition and
[backend operations](../../development/backend-runtime-operations.md) for
deployment activation.

[ADR-0015](0015-independent-oauth-runtime-and-credential-isolation.md) records
the accepted structural decision for Work #256, including the independent OAuth
runtime, local admission and separate access-credential storage and key custody.
The [architecture overview](../overview.md#delegated-oauth-boundary) describes
source composition. [Backend operations](../../development/backend-runtime-operations.md)
describes deployment activation.

[ADR-0016](0016-request-bound-mcp-runtime-isolation.md) records the
accepted 3C+ request-bound MCP isolation decision implemented by Work #254.
[TD-MCP-RUNTIME-001](../../technical-designs/TD-MCP-RUNTIME-001.md) owns the
scoped technical design; the [architecture overview](../overview.md)
describes the integrated source architecture. Deployment and activation
remain separate.

[ADR-0017](0017-single-web-ingress-and-private-access.md) records the
accepted and integrated decision of Work #304: single Caddy Web ingress,
integrated TLS and optional secure private access.
[TD-WEB-INGRESS-001](../../technical-designs/TD-WEB-INGRESS-001.md) retains
its scoped design; the [architecture overview](../overview.md) describes
the integrated source architecture. Private development eligibility remains
bounded by D21, D25 and D26.

[ADR-0018](0018-installation-configuration.md) records the accepted installation
configuration authority and explicit lifecycle target of Work #313. See
[TD-INFRA-CONFIG-001](../../technical-designs/TD-INFRA-CONFIG-001.md) for the
scoped target. Effective architecture is synchronized only upon integration.

[ADR-0019](0019-private-ai-workspace-web-routing.md) records why a separate
client was originally accepted. That target never became effective.

[ADR-0020](0020-integrate-private-routing-in-nolia-web.md) supersedes it:
the private route now ships in the existing signed-in Nolia Web app. Its
[effective boundary](../overview.md) and [design](../../technical-designs/TD-AI-ROUTING-001.md)
do not introduce an analyzer sender.

[ADR-0021](0021-consent-for-installation-managed-analysis.md) is an accepted
addendum, not a replacement for the private path. It records the maintainer's
accepted recipients and per-send consent rule for optional analysis on the
Nolia installation. The optional Compose transport is disabled by default.

[ADR-0022](0022-private-agent-profile-management.md) records the [maintainer-accepted target](https://github.com/Oxelio/nolia-platform/issues/238#issuecomment-8102927915) to separate authenticated personal-profile management and account-data rights from private, network-free routing. This target is not yet effective. The [scoped design](../../technical-designs/TD-AI-PROFILES-001.md) describes the candidate.

[ADR-0023](0023-installation-managed-private-project-repositories.md) records the accepted **target** for private, installation-managed project repositories. Its [technical design](../../technical-designs/TD-AI-WORKSPACE-001.md) separates project membership from IAM and keeps Forgejo private. Acceptance does not activate the feature or document effective product architecture.

## Open decisions

The following topics are not established decisions merely because they are
listed here. Explore them first and create an ADR if/when an explicit structural
choice is made:

- whether packages are published outside the monorepo;

- automated enforcement of all dependency rules;
- scheduling account deletion/export maintenance beyond the hourly Audit retention worker described in [Cross-context compliance](../cross-context-compliance.md).

## ADR-0008 — Main-only automatic coordinated releases

[ADR-0008](0008-main-only-automatic-releases.md) records the accepted main-only topology, tag-owned coordinated versions, generated source artifacts and independent HTTP contract version.
