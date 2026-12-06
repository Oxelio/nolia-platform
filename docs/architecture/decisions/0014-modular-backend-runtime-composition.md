# ADR-0014 — Modular backend runtime composition

**Status:** Accepted

**Content status:** Canonical

**Document type:** Architecture Decision Record

**Domain:** Backend runtime composition and deployment

For source trees containing Work #256, [ADR-0015](0015-independent-oauth-runtime-and-credential-isolation.md)
owns independent OAuth execution and protocol maintenance. The Worker
responsibilities and coordinated release model established here still apply.

## Context

[Work #255](https://github.com/Oxelio/nolia-platform/issues/255) evaluates
the separation of durable background processing from inbound execution.
The baseline API composed the business capabilities, durable Outbox and
periodic consumers in one process. The
[architecture overview](../overview.md) owns the effective architecture.
[ADR-0005](0005-domain-events-messaging.md) establishes the transactional
Outbox and cross-context integration; the
[event reliability design](../iam-events-reliability.md) and
[delivery eligibility design](../delivery-eligibility-after-account-erasure.md)
establish processing guarantees that must survive a change of host.

The adopted Method revision is
`703051af50189a70399d82c82ca0f2b17c35f998`. Exploration examined repository
baseline `d773b542b2a47c5f5247dc76fcca409fc438f463`.

## Problem

Stopping the inbound API also stops durable background consumption and periodic
Audit retention. A separate process can isolate resources, configuration,
secrets and lifecycle without requiring a remote business-service boundary.
Extraction must not weaken IAM authority, privacy, event processing, or the
approved functional contracts.

## Decision drivers and constraints

- Preserve autonomous bounded contexts, inward dependencies and public contracts.
- Decouple execution and deployment without creating unnecessary network services.
- Preserve durable processing, current authorization and existing failure semantics.
- Minimize privileges, infrastructure and operational complexity.
- Preserve coordinated releases under
  [ADR-0008](0008-main-only-automatic-releases.md).

## Options considered

- **Keep the API-local consumers.** Lowest operational cost, but background
  progress remains coupled to API availability and resource use.
- **Separate composition only inside the API.** Improves local code structure,
  but does not establish an independent process or deployment boundary.
- **Independent Worker composing existing packages.** Isolates execution and
  privileges, reuses PostgreSQL coordination and public application contracts,
  and adds a process, configuration and deployment responsibility.
- **New broker or distributed scheduler.** May address future throughput or
  scheduling needs, but introduces infrastructure, additional failure modes and
  integration complexity without a demonstrated requirement in this scope.

## Decision

**Accepted option:** Independent Worker composing existing packages.

Applications under `apps/` are executable composition and deployment
boundaries. Each selects only the public application contracts and concrete
adapters required by its responsibilities. Applications must not depend on
another application's private implementation. Internal packages remain
libraries, not independently deployed Docker images; this rule does not apply
to third-party infrastructure images. No new remote business-service boundary
is required solely to share application capabilities.

The first increment introduces `apps/worker` for durable Outbox consumption,
Audit event processing (including privacy cleanup), Notifications intake and
delivery, and periodic Audit retention. The API retains inbound operations,
manual Audit purge, direct IAM security communications and its currently
embedded OAuth protocol maintenance. New deletion/export scheduling and other
new maintenance capabilities are outside this increment.

IAM retains a single authority over account state, recipient and eligibility
queries, and authorization. Bounded contexts retain their existing models,
contracts, rules and consistency boundaries irrespective of execution host.
PostgreSQL and the existing transactional Outbox remain the durable
coordination mechanism; do not introduce a broker, generic job framework or
distributed scheduler solely for this extraction.

Manual composition remains explicit and framework-free. Move private
integration adapters to their actual consumer; create reusable packages only
for demonstrated shared responsibilities. Preserve a single implementation
of shared security algorithms.

Deployment preparation owns coordinated schema migration and durable IAM
bootstrap, independent of the order in which application processes start.
The Worker has a dedicated least-privilege PostgreSQL role and only its
necessary runtime configuration and credentials. It must not require OAuth
private keys, MFA encryption keys, IAM administrative write access or DDL
privileges. Use separate execution/deployment boundaries with coordinated
project releases. A controlled cutover stops the old consumers, preserves
durable state and starts the new ownership arrangement; no rolling
zero-downtime compatibility mode is required.

The maintainer accepted D1–D7 in principle and subsequently D8–D12 explicitly,
and authorized breaking changes and clean replacement without legacy code
in this Work. The conversation disposition was relayed in
[Work #255's operational record](https://github.com/Oxelio/nolia-platform/issues/255#issuecomment-7424365882),
with the earlier
[exploration checkpoint](https://github.com/Oxelio/nolia-platform/issues/255#issuecomment-7423956135).
The relay is not a maintainer-authored GitHub approval. This acceptance
covers the structural principles and first increment only, not implementation
readiness, merge, or future OAuth/MCP extraction decisions.

## Consequences

### Positive

Background progress can continue while inbound processes are stopped. Runtime
composition and credentials can be reduced to the needed capabilities.
Existing PostgreSQL transaction and consumer boundaries are reused, without
introducing a new distributed transaction or service hop.

### Negative and trade-offs

There is another executable to build, configure, supervise and recover.
Database connection and resource budgets must be coordinated; a healthy API
does not establish healthy background progress. Independent restart does not
imply independent version compatibility. Provider delivery retains its
existing at-least-once limitations. Process isolation does not by itself
establish complete data isolation.

## Relationship to existing decisions

This decision generalizes API-only manual composition in ADR-0003
([register](README.md)) and supersedes only the API-local placement of the
Notifications recipient bridge in
[ADR-0011](0011-iam-recipient-directory-queries.md) for the independent Worker composition.
Its IAM ownership, public query semantics, and retired direct-storage bridge
remain unchanged. [ADR-0010](0010-iam-erasure-evidence.md) remains applicable.
The grouped package topology of
[ADR-0009](0009-grouped-workspace-topology.md) is preserved.

[ADR-0012](0012-oauth-authorization-server-integration-and-grant-authority.md)
and [ADR-0013](0013-mcp-inbound-adapter-and-runtime-composition.md) remain
unchanged for this Work. Future runtime extraction requires its own scoped
design, evidence and applicable authority.

## Target and synchronization

The scoped implementation target is detailed by
[TD-WORKER-001](../../technical-designs/TD-WORKER-001.md). Existing approved
[Audit](../../specifications/SF-SECURITY-AUDIT-001.md),
[Notifications](../../specifications/SF-NOTIFICATIONS-001.md) and
[Account Data](../../specifications/SF-ACCOUNT-DATA-001.md) behavior remains
owned by those specifications.

The source implementation is documented in the [architecture overview](../overview.md),
[dependency rules](../dependency-rules.md) and [packages](../packages.md). Use
[backend operations](../../development/backend-runtime-operations.md) for
coordinated preparation and activation. Deployment status requires evidence
from the target environment.
