# Technical Design — Independent Worker runtime

**Identifier:** TD-WORKER-001

**Artifact status:** Proposed

**Content status:** Proposed Target (not effective Current Truth)

**Document type:** Technical Design

**Domain:** Backend composition / Messaging / Audit / Notifications / IAM

## Work context

**Work Type:** Architecture Change

**Workflow Depth:** Complex

**Operational Work:** [#255](https://github.com/Oxelio/nolia-platform/issues/255)

**Baseline:** `d773b542b2a47c5f5247dc76fcca409fc438f463`

**Adopted Method:** `703051af50189a70399d82c82ca0f2b17c35f998`

[ADR-0014](../architecture/decisions/0014-modular-backend-runtime-composition.md)
owns the accepted structural decision. The
[maintainer disposition](https://github.com/Oxelio/nolia-platform/issues/255#issuecomment-7424365882)
authorizes clean internal replacement and breaking changes, not implementation
in this preparation step. Resolve context through the
[Project Method Profile](../project/project-method-profile.md),
[architecture principles](../project/architecture-principles.md),
[dependency rules](../architecture/dependency-rules.md),
[package boundaries](../architecture/packages.md), and
[delivery profile](../project/delivery-pipeline.md).
No new Functional Specification is triggered: this design preserves existing
approved behavior. Formal design review, Task Planning and Readiness are separate.

This document records the #255 design and evidence. For source trees
containing Work #256, [TD-OAUTH-001](TD-OAUTH-001.md) owns the issuer, OAuth
protocol retention and the added PostgreSQL runtime identity. Worker-specific
guarantees and privileges are unchanged.

## 1. Authorized behavior and constraints

Preserve [SF-SECURITY-AUDIT-001](../specifications/SF-SECURITY-AUDIT-001.md),
[SF-NOTIFICATIONS-001](../specifications/SF-NOTIFICATIONS-001.md),
[SF-ACCOUNT-DATA-001](../specifications/SF-ACCOUNT-DATA-001.md) and the existing
[delegated authorization](../specifications/SF-DELEGATED-AUTHORIZATION-001.md)
and [MCP](../specifications/SF-MCP-001.md) contracts. The latter interfaces
stay in the API. No new product behavior, event topic, payload version,
permission, retention policy or provider guarantee is introduced.

Internal TypeScript contracts, package exports and deployment configuration
may break to achieve the target. Migrate every tracked caller, test double and
harness together. Do not retain obsolete exports, aliases, compatibility
facades, fallback API pollers or parallel old/new implementations. Preserve
public REST/OpenAPI and protocol contracts; preserve stored events, deliveries,
claims, policies, and privacy evidence. No database reset or data loss is
authorized by the source-breaking disposition.

## 2. Bounded-context and runtime responsibilities

| Capability                                                         | API               | Worker |
| ------------------------------------------------------------------ | ----------------- | ------ |
| HTTP, IAM operations, OAuth and MCP                                | Host              | —      |
| Transaction-bound fact append and direct Audit acceptance          | Producer          | —      |
| Audit queries, account export projection and manual purge          | Host              | —      |
| Notifications inbox and preferences                                | Host              | —      |
| Outbox claim, dispatch and settlement                              | —                 | Host   |
| Audit acceptance projection, integration facts and privacy cleanup | —                 | Host   |
| Notifications intake, eligibility and provider delivery            | —                 | Host   |
| Periodic Audit retention                                           | —                 | Host   |
| OAuth protocol retention                                           | Host when enabled | —      |

The API retains direct IAM verification, recovery and cancellation
communications. Do not route secrets through generic facts. No new account
deletion/export scheduler is added. IAM owns current recipient/eligibility
authority; Notifications owns selection and delivery; Audit owns evidence
and retention; Messaging owns durable processing. No Worker bounded context.

## 3. Domain and application design

No aggregate, event model or domain invariant changes are required.
Preserve existing application operations and ports. Separate the current
Notifications composition into a focused interactive surface (inbox and
preferences) and an asynchronous surface (intake and delivery). Each receives
only its required dependencies; the Worker uses one coherent provider set for
selection and delivery. Replace the overly broad composition contract in
[create-notifications.ts](../../packages/contexts/notifications/src/application/create-notifications.ts)
and migrate API, MCP, fixtures and tests together; do not keep a compatibility
factory. Exact names may be chosen locally. Preserve the existing use-case
contracts where unchanged; reuse the existing exported use cases/factories
where sufficient rather than mechanically add new ones.

Reuse the existing Audit acceptance, query, export, event-consumption and
retention capabilities. Keep a single retention implementation for the API's
manual purge and the Worker's periodic purge. Do not add RPC between them.

## 4. Composition and dependencies

The baseline
[API composition](../../apps/api/src/composition-root/application.module.ts)
constructs all four pollers and a full IAM module. Replace it with separate
manual compositions:

```mermaid
flowchart TD
    API[apps/api] --> A[Public application contracts and adapters]
    Worker[apps/worker] --> A
    Init[Coordinated migration and bootstrap command] --> A
    A --> PG[(PostgreSQL)]
    API --> Redis[(Redis)]
    API --> Direct[Direct IAM mail]
    Worker --> Providers[Notification providers]
```

The Worker uses `KyselyOutboxRepositoryAdapter`, `OutboxWorker`,
`IntegrationEventRouter`, the existing Audit repository and event handlers,
Notifications repositories, intake and delivery capabilities, and IAM
readers. Register the same three handlers as today; do not acknowledge an
event merely because a required handler was not composed.

Select `PublishedConfigurationReader`, `AccountRecipientReader` and
`AffectedUserDeliveryEligibilityReader` via IAM-owned persistence.
The existing readers are PostgreSQL-backed. If their current concrete
constructors require write capabilities, extract focused reader implementations
within IAM persistence, reusing query logic; no duplicate authorization
predicate and no artificial no-op Outbox writer. Do not compose `createIam`
or OAuth merely to read policy or eligibility.

Move the Notifications recipient-directory bridge to the Worker if it is
the only remaining production consumer. Migrate its tests with it. Share
the Audit SHA-256 pseudonymization adapter where both runtimes use it;
preserve exact derivation and privacy semantics. Reuse a minimal process-local
polling helper for OAuth and Worker, without a generic scheduler. Shared
technical packages must have a concrete responsibility, public exports and
no dependency on either app. The application-specific composition, database
view and config stay local unless reuse warrants a small common technical
implementation. Neither application imports the other's source or output.

The Worker target requires PostgreSQL and configured notification providers,
not Redis, Fastify, MCP SDK, OAuth provider configuration or IAM authentication
secrets. Verify the actual runtime dependency closure and Docker output;
remove obsolete dependencies and composition exports from the API. Provider
delivery remains separate from IAM direct mail.

### Composition inventory and routing completeness

The direct production dependency set is IAM, Messaging, Audit and Notifications
public application surfaces; their four Kysely persistence packages; the three
Notifications delivery adapters; Node runtime configuration, PostgreSQL and
Kysely. The existing IAM persistence manifest depends on IAM, Messaging and
Kysely, not Redis or the OAuth provider. Existing core and adapter exports may
bring additional internal transitive dependencies: verify the final manifest,
lockfile and deployed production tree rather than assume tree shaking provides
a security boundary. Do not copy the API manifest.

The interactive Notifications surface needs only the repository and preference
capabilities. Its asynchronous surface needs the same persistence capabilities,
the IAM-backed recipient directory and a required, validated delivery set.
Remove the optional empty-delivery default from the asynchronous composition.
Migrate the API/MCP consumers and all mocks; reuse the current public
operation contracts. IAM published policy and erasure readers must be
constructible without a writer or the complete IAM module. Keep IAM-owned
queries and parsing shared with the existing write adapters.

The current router returns successfully for a topic with no handler. At Worker
composition, explicitly verify the three required handler instances and their
topic coverage against the established event/consumer contracts. Regression
fixtures must exercise every expected handler for each known fact, including
facts handled by both Audit and Notifications, and assert absence of duplicate
registration. A missing required handler is a composition failure, not a
successful empty dispatch. Preserve existing behavior for facts that
legitimately have no consumers; do not globally change unknown-topic semantics
or create a new event registry as an independent truth owner.

## 5. Data and consistency

Keep existing tables, durable records, public event versions and transaction
boundaries. PostgreSQL business mutations append facts in the same transaction.
Direct Audit acceptance retains its approved loss policy. Do not add a remote
publication step. Preserve
[the reliability design](../architecture/iam-events-reliability.md),
[cross-context compliance](../architecture/cross-context-compliance.md) and
[the erasure eligibility design](../architecture/delivery-eligibility-after-account-erasure.md).

Outbox uses one just-in-time claim, PostgreSQL clock, unique claim token,
five-minute lease, fenced settlement and bounded backoff/attempts. Abandoned
claims recover under the existing budgets. Partial dispatch may replay;
consumer idempotency is required. Do not promise exactly-once external delivery.

Notifications consumption atomically fixes the first successful selection,
including an empty selection. Preserve the operation/account deduplication
for grouped delegated revocations, acknowledgement isolation, distinct
eligibility-check and provider-attempt budgets, fresh authoritative reads,
phase and token fencing, existing data-use deadlines, minimized terminal
outcomes and destination clearing. On uncertain provider handoff, keep
the existing unknown-outcome recovery semantics. Do not authorize retries
from cached or previous decisions.

Audit projection and privacy cleanup retain stable identifiers, reference
locks, deletion markers and late-fact protection. Manual and periodic purge
may run concurrently under the existing database predicates; preserve legal
holds and avoid resurrecting expired evidence.

## 6. Deployment preparation and startup

Retain the existing coordinated one-shot migration operation in
[docker-compose.yml](../../docker-compose.yml); it may use the API image
with a dedicated command. Extend its responsibility to complete the durable
IAM bootstrap after migrations. The current
[migration entry point](../../apps/api/src/scripts/migrate-up.ts) loads full
API config; replace this with a PostgreSQL-only preparation configuration.
Reuse the existing IAM initialization rules and lock in
[the security configuration adapter](../../packages/adapters/iam/persistence-kysely/src/adapters/kysely-security-configuration.adapter.ts).
Create defaults only for a valid empty configuration history, never replace
an existing published policy or silently repair inconsistent history.
Provision runtime roles and required grants as part of coordinated database
preparation; ensure grants also apply to relevant future migrations.
Separate preparation credentials from runtime credentials.

Both apps depend on successful schema/bootstrap preparation, not on each
other. Remove normal API startup writes for IAM bootstrap; update tracked
local and test startup paths to run preparation explicitly. Both runtimes check schema compatibility, a readable valid published policy
and effective runtime privileges before serving requests or starting consumers.
The Worker additionally validates provider configuration before consumption.

Use the coordinated migration inventory as the single source of expected
migration identities. Move the inventory out of API-private code when both
runtime checks require it; reuse a focused public internal technical module.
The preparation operation runs the Migrator with the owner identity. Runtime
checks only read migration metadata and compare the complete applied inventory
to the release inventory, rejecting missing or unexpected entries; they must
not instantiate migration machinery that can create metadata or acquire
migration-write privileges. No new version table or duplicated list is needed.
Check required schema objects and effective grants as well: migration identity
alone does not prove absence of manual schema drift. Neither runtime repairs
the schema or depends on the other runtime for this check.
A failed prerequisite is an explicit startup failure; no default policy
substitution or partial consumer start. Do not require providers to be
currently reachable to boot if their validated configuration is present;
temporary provider outages follow delivery retry policy.

The Worker has its own entrypoint, manifest, build and non-root Docker image.
Keep current supported Node/pnpm versions and frozen installation policy.
Update workspace discovery, Docker build inputs (including existing API/Web
Dockerfiles where manifests are enumerated), lockfile, release/coverage
discovery and all affected Compose and manual validation harnesses. The
Worker exposes no public port and has no mandatory HTTP health server.
Do not start old pollers under a compatibility flag.

## 7. Configuration and privileges

Define explicit runtime configuration. The Worker receives its own database
credentials, SMTP host/port/auth/from and optional enabled webhook settings.
Preserve the current channel configuration at cutover: email is currently
always composed, Slack and SMS are conditional. Require an explicit enabled
channel inventory including email. Each enabled channel must have exactly
one valid adapter and complete configuration; missing or invalid settings
fail startup instead of silently disabling a channel. Reject duplicates and
inconsistent configuration. The same validated set feeds intake and delivery.

Deployment coordination owns equivalence of the intended channel set and
provider configuration across replicas of the same release. Compare the old
API's effective selection to the proposed Worker deployment before cutover.
Require all replicas to receive the same coordinated configuration; validate
equivalence without logging URLs, credentials or secret digests. A local
startup check cannot establish another process's configuration. Enforce
equivalence at deployment configuration, not through a new distributed
registry. Preserve existing behavior for already queued deliveries when an
optional channel was intentionally disabled; never reselect consumed facts.
A transient provider failure never alters selection.

The API retains its direct mail settings and user-facing URLs; Worker does
not need those URLs, Redis, MFA encryption key, OAuth keys or MCP settings.
Use separate environment declarations, not the current full API environment
anchor for every process. No secret values in committed example configuration,
logs or health output beyond existing explicitly local test-only policy.

Use a dedicated non-owner, non-superuser Worker role without inherited
administrative, DDL, role creation or broad default privileges. Grant only
the operations needed by the selected queries, including required sequence
or schema usage if applicable. Design against actual SQL, not TypeScript
`$pickTables` (which provides no database enforcement).

| Resource                                                                 | Required Worker access                                                                                                 |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| IAM users, verified login identities, published policy, erasure evidence | Read only, necessary columns and rows                                                                                  |
| IAM authenticators, MFA secrets, OAuth artifacts, unrelated IAM tables   | None                                                                                                                   |
| Messaging Outbox                                                         | Select and update processing fields; no producer write unless a concrete existing contract requires it and is reviewed |
| Audit events and deletion markers                                        | Read, insert, privacy updates and retention deletes needed by current handlers                                         |
| Notifications consumption markers, inbox and deliveries                  | Read/insert and delivery-state updates required by intake, claim and settlement                                        |
| Notification preferences                                                 | Read only                                                                                                              |
| Notification acknowledgement/archive                                     | No Worker update                                                                                                       |
| Schema and role administration                                           | None                                                                                                                   |

For IAM reads use authoritative primary state; do not introduce caches or
read replicas that can lag revocation/erasure. Preserve current five-second
eligibility budget. Validate real PostgreSQL grants with the actual restricted
login, including denial of unauthorized reads/writes. Column-level grants
may require narrowly projected selects instead of `selectAll`; refine the
adapter where needed without moving business rules into SQL policy.
The capability and query-derived column boundaries below are the
design-closure inventory; executable grants and positive/negative database
evidence remain implementation and validation responsibilities. Do not assume the current Compose bootstrap superuser
provides adequate isolation.

### Query-derived Worker grant specification

Use a dedicated login role, provisioned by the authorized database preparation
identity. The Worker has no membership in the owner or API role, no grant
option, no elevated role attributes, and no ownership of tables or schemas.
Grant CONNECT and required schema USAGE, not CREATE. Check effective inherited
and PUBLIC grants, including database TEMP and schema CREATE privileges;
remove any privilege that would let the Worker bypass the boundary without
breaking legitimate operator access. Use qualified schema selection or a
controlled search path. Do not create credentials in migrations or commit
passwords. Provision the login secret from deployment configuration.

The following grants derive from current adapters and are the target minimum
for the existing table layout. SELECT ALL means the current SQL explicitly
reads all columns; it does not mean unrestricted access to the schema.

| Table                         | SELECT                                                                                                                                                                                                                                                                           | INSERT                                                                                                                                                | UPDATE                                                                                                                                                                                | DELETE |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| iam_users                     | id, role, status                                                                                                                                                                                                                                                                 | —                                                                                                                                                     | —                                                                                                                                                                                     | —      |
| iam_login_identities          | user_id, kind, verification_status, normalized_value                                                                                                                                                                                                                             | —                                                                                                                                                     | —                                                                                                                                                                                     | —      |
| iam_security_config_revisions | All current columns used by readPublished                                                                                                                                                                                                                                        | —                                                                                                                                                     | —                                                                                                                                                                                     | —      |
| iam_account_erasure_evidence  | subject_key                                                                                                                                                                                                                                                                      | —                                                                                                                                                     | —                                                                                                                                                                                     | —      |
| messaging_outbox              | All                                                                                                                                                                                                                                                                              | —                                                                                                                                                     | status, attempts, available_at, claimed_at, claim_token, published_at, last_error                                                                                                     | —      |
| audit_events                  | All                                                                                                                                                                                                                                                                              | Current append columns                                                                                                                                | actor_id, subject_id, metadata, correlation_id, client                                                                                                                                | Yes    |
| audit_deleted_subjects        | reference, expires_at                                                                                                                                                                                                                                                            | reference, expires_at                                                                                                                                 | —                                                                                                                                                                                     | Yes    |
| notification_consumptions     | source_event_id (consumed_at only if needed for diagnostics)                                                                                                                                                                                                                     | source_event_id, consumed_at                                                                                                                          | —                                                                                                                                                                                     | —      |
| notifications                 | id, recipient_id, source_event_id, type, severity, title, message, action, created_at, read_at, archived_at                                                                                                                                                                      | Same columns (current intake)                                                                                                                         | —                                                                                                                                                                                     | —      |
| notification_deliveries       | id, notification_id, channel, destination, audience, suppression_reason, status, attempts, available_at, claimed_at, claim_token, sent_at, unresolved_eligibility_checks, processing_phase, last_provider_outcome; last_error only if needed for minimized aggregate diagnostics | id, notification_id, channel, destination, audience, suppression_reason, status, attempts, available_at, claimed_at, claim_token, sent_at, last_error | status, suppression_reason, attempts, available_at, claimed_at, claim_token, sent_at, last_error, destination, unresolved_eligibility_checks, processing_phase, last_provider_outcome | —      |
| notification_preferences      | All current columns used by find                                                                                                                                                                                                                                                 | —                                                                                                                                                     | —                                                                                                                                                                                     | —      |

The source evidence is the IAM
[recipient reader](../../packages/adapters/iam/persistence-kysely/src/adapters/kysely-account-recipient-reader.ts),
[erasure reader](../../packages/adapters/iam/persistence-kysely/src/adapters/kysely-delivery-eligibility-reader.ts),
[configuration reader](../../packages/adapters/iam/persistence-kysely/src/adapters/kysely-published-configuration-reader.ts),
[Outbox adapter](../../packages/adapters/messaging/persistence-kysely/src/kysely-outbox.adapter.ts),
[Audit adapter](../../packages/adapters/audit/persistence-kysely/src/kysely-audit.repository.adapter.ts),
[Notifications adapter](../../packages/adapters/notifications/persistence-kysely/src/kysely-notification.repository.adapter.ts)
and [preference adapter](../../packages/adapters/notifications/persistence-kysely/src/kysely-notification-preference.repository.adapter.ts).
For Notifications use the columns explicitly read by claimDelivery,
resolveDeliveryEligibility, ownsAuthorizedDelivery and loadSendSnapshot plus
columns in predicates, RETURNING and update expressions. The Worker never
calls interactive list/saveState/markRead operations. UUID primary keys and
current schemas do not require a new sequence grant; inspect the actual
migration inventory and grant sequence usage only if an actual dependency
requires it. Permit read-only access to the exact migration metadata needed
for the startup schema check, not migration lock/write privileges.

The non-mutating Worker preflight must use the actual runtime connection:
check current role identity, ownership, effective membership, role attributes,
CONNECT/schema USAGE and required table/column grants. Use column-aware
privilege checks for column-scoped grants, including privileges obtained from
table-wide grants. Check forbidden operations and effective privileges
supplied through PUBLIC, inherited memberships and grant options; do not
infer isolation from a role name or a failed table-wide privilege check.
PostgreSQL row locking requires relevant UPDATE privilege as well as SELECT;
claims and Audit privacy operations already require targeted updates.
Reject unexpectedly privileged or incomplete runtime identities before
starting polling. Check expected schema/object existence and the published
policy read using that connection. Do not attempt mutating probes against
deployment data: execute actual positive and negative operations in
disposable PostgreSQL validation. Log only the failed prerequisite/category,
not credentials or raw database exceptions.

PostgreSQL grants alone do not enforce legal-hold predicates, email-only
identity selection, or column values at INSERT. These are existing application
and persistence guarantees; do not claim row-level or compromise-proof
isolation. In particular the Worker can delete Audit rows through its granted
table capability, but its normal purge must preserve legal holds. More
restrictive SQL interfaces would be a separate structural decision if needed.

Use existing database owner credentials for the one-shot preparation operation
on existing volumes; do not transfer ownership or reset migration history
unnecessarily. For a fresh deployment the preparation/administration identity
owns schema setup. Provision a separate non-owner API login as well,
limited to these capabilities:

| Resource                                                                                                      | API runtime access                                                                                                     |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| IAM-owned account, authentication, security configuration, deletion/export and delegated authorization tables | Existing interactive and protocol persistence operations only, including OAuth maintenance                             |
| IAM erasure evidence                                                                                          | Existing append/read semantics, no new update or delete capability                                                     |
| messaging_outbox                                                                                              | Transactional producer INSERT and conflict-target read privileges required by its SQL; no consumer updates or deletes  |
| audit_events                                                                                                  | Existing query/export SELECT; DELETE for existing manual retention purge                                               |
| audit_deleted_subjects                                                                                        | DELETE and predicate reads required by the existing manual purge                                                       |
| notifications                                                                                                 | Existing inbox SELECT and acknowledgement UPDATE (read_at; archive only if a current authorized operation requires it) |
| notification_preferences                                                                                      | Existing preference SELECT/INSERT/UPDATE                                                                               |
| notification_consumptions / notification_deliveries                                                           | No consumer privilege; no access unless a current approved API operation demonstrably needs a specific read            |
| Migration metadata                                                                                            | Read-only compatibility check                                                                                          |
| Schema and role administration                                                                                | None                                                                                                                   |

Use an explicit allowlist of existing IAM tables and actual persistence
operations, not schema-wide or future-table DML grants. IAM remains the
owner of those operations; this table does not grant new product actions.
The API has no Worker role membership or owner credentials. Its preflight
verifies the correct non-owner identity, required access and forbidden
administrative/consumer capabilities. Verify all existing API/OAuth/MCP paths
under that login, including direct Audit acceptance through Outbox append and
manual purge across both Audit tables. Exact SQL grants for existing IAM
operations are local persistence inventory work under this boundary, not a
new authorization policy. Existing owner
credentials must not remain in either runtime environment. Run preparation
with exclusive deployment coordination, no concurrent migration/down/reset;
fail closed on any role, migration, bootstrap or grant verification error.
Explicitly reconcile grants on each coordinated preparation, including new
tables/columns; do not grant all future tables to Worker by default.

During implementation and validation prove each permitted query and forbidden operation using the
actual restricted roles, fresh and populated disposable databases, and
effective privilege checks. No executable grant matrix or database test is
claimed here. Exact SQL quoting and grant statements are local implementation
details; the target authorization boundary above is not delegated.

## 8. Processing lifecycle and operations

Preserve one-second Outbox and Notifications polls, hourly Audit retention
and the existing API-local one-minute OAuth retention. Prefer an initial
Audit purge after successful Worker startup, followed by the hourly cadence,
to avoid indefinite postponement after frequent restart. This is a technical
scheduling choice; no retention duration changes. Preserve non-overlap within
each process; PostgreSQL coordinates across processes. The Worker must remain
alive explicitly; the existing
[polling helper](../../packages/shared/node-runtime/src/background-polling.ts)
unrefs its timer and cannot alone guarantee standalone process liveness.

Startup creates owned resources, verifies prerequisites and starts loops only
after successful composition. On partial failure stop anything started and
close created resources. On SIGTERM/SIGINT stop admitting new runs/claims,
wait for in-flight work to settle, then close connections; make shutdown
idempotent. Bound the total shutdown by an explicit operational grace period
consistent with provider/SQL deadlines and the container termination timeout.
Do not interrupt an admitted send and pretend it never happened. If the
deadline forces process termination, recover the abandoned claim using its
existing lease and budget. A run must not continue claiming a full batch
after shutdown has been requested; use a process-local stop signal at claim
boundaries, not a new job framework. Use a 60-second total graceful
shutdown budget from receipt of the first termination signal and a 75-second
container stop grace period. The budget includes drain and resource cleanup;
retain a process-liveness watchdog until cleanup finishes. Stop all three
processing schedulers and diagnostic scheduling synchronously before awaiting
active work. Check stop again after in-flight recovery/claim operations; an
already acquired claim remains active under its current settlement rules.
Prevent further diagnostic pool acquisition and close resources after active
work and diagnostics finish. Make repeated signals idempotent; if the
deadline expires, terminate non-successfully and let the database reclaim
outstanding claims. Test shutdown even when a provider or connection closure
does not resolve; the hard deadline does not cancel external side effects. Do not finalize a claim as unsent merely because shutdown timed out.
The existing 50-item maximum stays an upper bound per normal poll; add a
cooperative stop check before each next claim in the two application loops
without leaking Node process or timer concerns into domain code. A claim
already in flight is treated as active. Do not use Promise.race alone to
pretend an SMTP side effect is cancelled.

Existing webhook adapters have a 30-second AbortSignal timeout; Nodemailer
sets separate 30-second DNS, connection, greeting and socket timeouts. Those
are not one end-to-end SMTP deadline. Retain the current provider timeouts and
bound the overall shutdown independently. Preserve the existing five-second
end-to-end affected-user eligibility budget (including pool acquisition)
and applicable data-use deadline checks; do not restart an authorization
budget or introduce a new send cutoff. Forced termination preserves unknown
provider outcomes and lease recovery. Verify slow SMTP, a blocked database
operation and an active claim at shutdown with controlled providers.

Start with one Worker replica. Do not assume a scaling SLA or global strict
ordering. Establish a total PostgreSQL connection budget for API, Worker and
preparation, with independent pools. Ensure bounded pool acquisition and
query/provider operations; no busy loops. For the initial local/demo
deployment use API pool maximum 10 (the current pg default), Worker maximum
4 (three loops plus one diagnostic connection), preparation maximum 1.
Set the five-second connection acquisition limit for the Worker; preserve
the API's existing acquisition and statement/transaction timeout behavior.
Preparation uses its own connection settings without Worker statement/lock
limits. Do not hold a separate database coordination connection in the
one-connection preparation pool while awaiting a migration connection;
serialize the one-shot operation through the deployment coordinator. Verify configured PostgreSQL max_connections, reserved connections,
operator capacity and actual replica count before activation; one API and
one Worker require at most 14 runtime connections, and one additional
preparation connection if it is run separately for verification. A two-Worker
test requires at most 18 runtime connections. These are initial engineering
defaults, not measured capacity. Use a Worker statement timeout of 30 seconds
and lock timeout of 5 seconds as initial safety limits, without replacing the
existing tighter end-to-end eligibility deadline. Treat timeout as technical
failure under existing retries; do not apply the new Worker limits to API
OAuth transaction budgets or migration execution. Verify retention and
erasure cleanup at representative volumes; if a limit repeatedly prevents
progress, tune under the same correctness requirements rather than skip work.

Detect process exit, persistent poll failures and stalled background progress
independently of API availability. Provide minimized structured diagnostic
events for start/stop, loop health, queue depth/oldest actionable item,
dead-letter and retention failure/progress; do not disclose destinations,
payloads, credentials or raw provider errors. A process health check alone
does not prove progress. Reuse existing logging and deployment monitoring
where sufficient; document operator checks and recovery, without adding a
monitoring platform as a prerequisite.

For the initial deployment emit a structured heartbeat every 30 seconds
with per-loop last completed iteration, active state and consecutive
unexpected poll failures. A completed iteration is not proof of successful
work: OutboxWorker catches dispatch errors and counts failed attempts as
processed; Notifications can likewise return a successful application
result after recording failures. Observe actual settlements separately.

Sample non-overlapping aggregate queue diagnostics at most every 30 seconds:
counts of due pending/failed work, future retry work, processing and expired
claims, terminal successes/withholdings and dead letters; include oldest
outstanding work age (from occurrence/creation time, not reset by retry
backoff) and oldest actionable age. Count failed attempts and unresolved
eligibility separately from successful publication, send or authorized
terminal withholding. Do not count dead-letter growth or retry scheduling
as successful delivery. Never select payloads or destinations merely to
compute diagnostics. A due row may disappear between samples; evaluate
trends and aged work rather than a single count delta.

Warn on missing heartbeat for 90 seconds, no completed processing iteration
for five minutes while due work exists, or no successful Audit purge for two
hours. Also warn when outstanding actionable or repeatedly retried work
remains older than five minutes without successful resolution, and report
expired claims or increases in dead letters. These are initial operational
indicators, not SLAs or automatic authorization/cancellation rules.
Distinguish idle healthy loops from blocked work, repeated failures and
provider outages. Diagnostics must not block processing; use the bounded
diagnostic connection and release it before shutdown. Provide a supervised
local check based on process state and these events; no public HTTP endpoint.

The current OutboxWorker logs the raw exception and OutboxMessageEntity
persists String(error) in last_error. The new runtime must not carry this
unbounded diagnostic exposure forward: use a minimized allowlisted failure
description at the changed dispatch boundary and no raw exception or event
payload in Worker logs. Preserve retry, settlement and terminal behavior.
Do not rewrite historical diagnostic records as a side effect of the extraction;
if remediation of persisted sensitive values is required, route it to the
privacy owner separately. Test with sentinel credentials and destinations in
simulated errors, including persisted failure diagnostics.

### Tracked integration surfaces

The workspace glob already includes apps/*; the test runner discovers
manifests under apps and packages, and Sonar sources/tests already cover both.
Register Worker test, coverage, build, typecheck and lint scripts so existing
discovery applies. Both API and Web Dockerfiles explicitly copy the two
application manifests before frozen install; replace those manifest lists
consistently in all three images. Verify release planning and combined
coverage discovery rather than adding a second pipeline.

Update root local-development commands, API migration up/down/reset
entrypoints and their tests, API composition/server lifecycle/MCP fixtures,
manual OAuth startup and Compose, the O2 Mailpit harness and MCP spike
fixture where they rely on API-owned initialization or consumers. Keep
historical spike rationale; update only executable integrations affected by
the breaking replacement. Existing real IAM integration suites must prepare
their disposable schemas explicitly; use restricted Worker credentials in
new process tests instead of assuming the CI superuser fixture proves
isolation. Check dev environment examples and deployment guides. The
repository validation workflow already builds the Web image and runs
workspace integration tests; add explicit Worker image/startup and restricted
role evidence in the existing validation flow. This is a focused inventory
of known references, not proof of the final compilation graph.

## 9. Cutover and rollback

Use one coordinated release for API and Worker. Before cutover record the
existing configured channel set, pending/claimed work and policy state using
minimized operational evidence. Stop all old API consumer processes and
verify quiescence. Run coordinated migration/bootstrap and grant provisioning;
verify compatibility and provider configuration. Start the new Worker, then
the new API independently. Verify pending work recovery, Audit retention,
inbox access and continued event production. A temporary consumption gap is
acceptable; accepted facts must remain durable.

On failure stop the new consumers before restarting any old release.
Rollback is an operational restoration to the previous complete release only
if database/schema, grants, state and event compatibility are verified;
otherwise keep consumers stopped and use a forward fix. Restore prior
credentials/configuration as appropriate without resetting queue state.
Never run incompatible old and new consumers in parallel, replay uncertain
provider effects manually, truncate data or restore a stale database over
new accepted facts. No old compatibility code ships in the target release.
Follow the [backend operations guide](../development/backend-runtime-operations.md)
for rehearsal and operator decision points.

## 10. Validation strategy

Apply [Testing and verification](../development/testing.md), with
candidate-bound evidence and real disposable PostgreSQL. Reuse the
[existing event integration suite](../../apps/worker/src/iam-events.integration.spec.ts)
and migrate fixtures without introducing cross-app imports. Add focused
runtime/deployment tests where unit or existing SQL tests cannot establish
the new boundary. Tests use synthetic data and fake providers or isolated
Mailpit; no real recipient is required.

| Scenario                                                            | Required evidence                                                                                                                                                                                                     |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh database, preparation then Worker, API and Redis stopped      | Real process starts, remains alive and consumes seeded durable facts; no hidden API/Redis dependency                                                                                                                  |
| Existing populated database                                         | Bootstrap is idempotent and preserves published policy, pending rows, claims and counters                                                                                                                             |
| API active, Worker stopped                                          | API contracts and direct IAM communications unchanged; durable facts accumulate                                                                                                                                       |
| Worker active, API stopped                                          | Pending Outbox, Notifications and Audit retention progress                                                                                                                                                            |
| Worker restart or crash mid-claim/admission                         | Lease recovery and fenced late settlement; no reset of budgets                                                                                                                                                        |
| Two independent Worker instances                                    | Real PostgreSQL claims, replay and privacy protections; coherent provider set                                                                                                                                         |
| IAM administrator removal, erasure, lookup failure                  | Current authority, correct withholding/retry, other recipients unaffected                                                                                                                                             |
| Partial consumer failure, provider timeout and acknowledgement race | Existing atomic selection and idempotency; minimized unknown outcome                                                                                                                                                  |
| Periodic and manual purge                                           | Legal holds and late-fact protection; manual route remains usable                                                                                                                                                     |
| Invalid configuration and bootstrap/permission failure              | Fail before consumption/serving; reject missing/extra migration, wrong role, inherited overgrant, missing column privilege, incomplete enabled channel and replica configuration mismatch; no mutating startup probes |
| Restricted runtime roles                                            | Required operations succeed under actual logins; Worker IAM writes, secret reads, acknowledgement writes and DDL fail; API consumer updates, DDL and owner membership denied                                          |
| SIGTERM and forced termination                                      | No new claims/diagnostic acquisition after shutdown, bounded drain and cleanup even with a hanging provider/connection, normal abandoned-claim recovery                                                               |
| Coordinated cutover/rollback                                        | Old pollers removed; existing data preserved; safe recovery procedure rehearsed                                                                                                                                       |
| Progress diagnostics                                                | Idle loop healthy; caught handler/provider failures, repeatedly retried aged work, stale claims and diagnostic failure distinguishable from successful settlement; synthetic sensitive values absent                  |
| Build and Compose                                                   | Worker image runs independently as non-root; no API-private imports or unnecessary credentials                                                                                                                        |
| API/OAuth/MCP regression                                            | Existing public contracts, revocation/admission, OAuth retention and relevant approved behavior preserved                                                                                                             |

Run workspace build, typechecks (including tests), lint, unit/coverage suites,
real integration and tooling validation, formatting and documentation links
per the testing owner. Include the new workspace in coverage and CI discovery.
Exercise actual container commands and initialization order; do not infer
deployment proof from mocked timers. Required database tests must not be
skipped. Distinguish Code Review, Architecture Review, Functional Compliance
Review and security/privacy/operational review from final Validation.
Record candidate SHA, commands, run IDs and outcomes. No test execution or
implementation acceptance is claimed by this design.

## 11. Technical alternatives and trade-offs

A complete shared backend composition is rejected because it retains
unnecessary capabilities and secrets. Prefer narrowly composed public
contracts. A reusable bridge package is justified only by actual shared
production use; tests should exercise the owning app or shared public adapter
rather than import another application's private files. A separate migration
app and independently versioned releases are unnecessary for this increment.
A direct SQL query from Notifications into IAM remains contrary to ADR-0011.
No new broker or generic scheduler.

## 12. Residual risks and design-closure evidence

The preceding sections now establish the query-derived privilege target,
initial resource/lifecycle budgets, provider configuration invariants,
composition inventory and operational progress checks. These are technical
proposals under ADR-0014, not new maintainer-approved structural decisions.

Residual evidence requirements:

- Real PostgreSQL verification of effective privileges and role provisioning,
  including migration metadata reads, PUBLIC/inherited grants, existing-volume
  preservation and all API/OAuth/MCP regression paths.
- Candidate runtime dependency closure and absence of obsolete code, private
  app imports and secrets in each image; check final lockfile and harnesses.
- Representative timeout, shutdown, concurrency and retention evidence;
  validate initial pool/diagnostic thresholds against actual deployment.
- Cutover channel equivalence, preservation of pending state and rollback
  compatibility for the actual migration/grant diff.

The [design-review findings](https://github.com/Oxelio/nolia-platform/pull/261#issuecomment-7428789507)
on candidate 47084877 were returned to Software Architect and addressed in
this design: effective-role preflight, coordinated channel inventory,
settlement-based progress diagnostics, migration inventory ownership,
bounded shutdown, API timeout preservation and API privilege boundary.
The review is a distinct semantic perspective with refreshed context;
the same AI authored and reviewed the design. Candidate-specific review
disposition belongs to the PR, not this Technical Design.
If a necessary structural or functional choice is outside the accepted
scope, return it to its owner. This document does not establish a formal
Readiness result.

## 13. Task-planning inputs

After design closure, use independently verifiable implementation units:
focused contracts and adapters; coordinated preparation and restricted
database access; Worker composition/lifecycle; API clean replacement and
deployment integration; integrated operational, security and functional
regression evidence. Sequence the shared contracts and preparation before
runtime integration, and validate the composed increment before completion.
Tasks should reference this design and ADR rather than reproduce them.
Do not create Tasks or start implementation as a side effect of this draft.

When implementation is effective, synchronize the current architecture and
deployment owners listed in ADR-0014, including obsolete API-local placement
references and affected operational guides. Keep historical validation records
scoped to their original candidates.
