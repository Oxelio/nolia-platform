# Technical Design — Independent OAuth runtime and credential isolation

**Identifier:** TD-OAUTH-001

**Artifact status:** Proposed

**Content status:** Proposed Target (not effective Current Truth)

**Document type:** Technical Design

**Domain:** IAM / OAuth / Backend composition

## Work context

**Work Type:** Architecture Change

**Workflow Depth:** Complex

**Operational Work:** [#256](https://github.com/Oxelio/nolia-platform/issues/256)

**Baseline:** `a8837f37b217dc6c2e8bf1a8c26e321b1830032e`

**Adopted Method:** `703051af50189a70399d82c82ca0f2b17c35f998`

[ADR-0015](../architecture/decisions/0015-independent-oauth-runtime-and-credential-isolation.md)
owns the accepted structural target and cutover disposition. Resolve
constraints through the [Project Method Profile](../project/project-method-profile.md),
[architecture principles](../project/architecture-principles.md),
[dependencies](../architecture/dependency-rules.md), [packages](../architecture/packages.md),
[IAM security](../architecture/iam-security.md), and
[delivery profile](../project/delivery-pipeline.md).
No new normal product behavior is authorized. The reset is a one-time
non-production transition exception, not an ordinary revocation rule.

## 1. Authorized behavior and scope

Preserve approved [delegated authorization](../specifications/SF-DELEGATED-AUTHORIZATION-001.md),
[MCP](../specifications/SF-MCP-001.md),
[account data](../specifications/SF-ACCOUNT-DATA-001.md), and
[security audit](../specifications/SF-SECURITY-AUDIT-001.md) behavior.
Use [TD-DELEGATED-AUTHORIZATION-001](TD-DELEGATED-AUTHORIZATION-001.md)
and [TD-MCP-001](TD-MCP-001.md) for existing integration semantics except
where this Work supersedes placement, credential storage, configuration
and cutover. Preserve issuer/origin, discovery profile, public client
authorization code with PKCE S256, explicit consent, resource binding,
refresh rotation and replay containment. No new endpoints, permissions,
provider replacement, JWT access tokens or MCP extraction.

Cleanly replace tracked internal code/configuration and migrate all
callers, fixtures and test doubles. Do not retain old API issuer routes,
legacy artifact key readers, alternative storage, or compatibility aliases.

## 2. Responsibilities and dependency boundaries

| Responsibility                                                    | API      | OAuth    | Worker |
| ----------------------------------------------------------------- | -------- | -------- | ------ |
| First-party auth, sessions, IAM administration and connected apps | Host     | —        | —      |
| OAuth protocol, consent bridge, issuance/refresh, purge           | —        | Host     | —      |
| MCP routes, metadata, tool mapping and final local admission      | Host     | —        | —      |
| Direct security audit acceptance and transactional facts          | Producer | Producer | —      |
| Outbox consumption and existing background processing             | —        | —        | Host   |

IAM owns grants and current authority; protocol records are subordinate.
No aggregate, domain model, event topic or new bounded context is needed.
Web retains its existing UI, same-origin first-party login and consent
continuations. #254 and #258 are excluded.

The provider, Fastify route bridge, interactive transaction state and
maintenance belong privately to `apps/oauth`. Compose shared IAM
application capabilities locally with explicit infrastructure dependencies.
Do not instantiate the entire IAM module for OAuth; no password/MFA,
mail, account export/deletion or client administration composition.

Extract narrow provider-independent access credential codec/persistence/
resolution and admission contracts where sharing is demonstrated.
Keep shared algorithms single-source. The concrete PostgreSQL mapping
may live in IAM persistence or a focused IAM adapter; no new generic
repository framework. OAuth-specific adapter model types and provider
imports must not reach admission or core. No app imports another app.

Expose a public MCP resource descriptor (stable ID, URI, required
permission and permission descriptions) to trusted composition, without
MCP SDK/tool implementations. Keep actual tool-to-permission mapping
private to the MCP adapter. Preserve one definition of recognized codes.
Move only shared cookie name/issuer parsing as needed; do not share
first-party HTTP auth middleware merely to get the cookie name.

## 3. Application and transaction contracts

Reuse IAM `DelegatedAuthorization`, existing reader/writer,
`DelegatedCredentialAuthority` and `DelegatedAdmissionOutput`. Preserve the
distinction between expected denial and exceptions in the
[admission adapter](../../packages/adapters/iam/persistence-kysely/src/oauth/resource-admission.ts).
Split the issuer's request-local context from admission. The latter uses
explicit transaction-bound reader and access-token lookup, with no
session repository, provider object, or writable protocol context.
Avoid dummy writers and repeated IAM predicates.

Preserve the existing
[boundedTransaction and bindWriter](../../packages/adapters/iam/persistence-kysely/src/adapters/kysely-delegated-authorization.adapter.ts):
read committed, shared read-only admission fence, exclusive issuance/
invalidation fence, account lock when mutating, bounded lock/statement/
transaction time. No nested independent connection, stale positive
authorization cache, or authorization via an Outbox subscriber.

Issuer consent preparation/finalization resolves current first-party
session from the existing session store, checks account eligibility
and session version inside the authoritative transaction, binds pending
state to exact session/client revision and consumes the decision once.
Use the same IAM grant finalization and Outbox writer. Provide a narrow
read-only session capability using existing Redis mapping; do not write
or renew first-party sessions from OAuth. Redis infrastructure ACL
policy is not redesigned in this Work.

## 4. Credential data and cryptography

Create a dedicated access-token table (candidate name
`iam_oauth_access_tokens`), within IAM persistence. It owns HMAC index,
encrypted payload and expiry, family and account references; choose
the minimal fields actually required by the evaluated provider and
admission. Preserve relevant indexes, uniqueness, expiry bounds and
account/family erasure cascades. Private `iam_oauth_artifacts` retains
non-access-token protocol models. Enforce that AccessToken cannot be
persisted through the private artifact path. Family lineage and pending
interactions remain subordinate protocol records; no duplicate grant or
authority store.

Separate independent 32-byte root key rings for access credentials and
issuer-private artifacts. Preserve existing HMAC-SHA-256 indexing,
AES-256-GCM encryption with fresh nonce and authenticated identifier,
purpose separation and constant-time binding comparisons. Use an
unambiguous purpose/domain for each new key usage. No common master key,
fallback to private rings for access-token lookup, plaintext token
storage, or accidental key reuse. Validate canonical base64url and
distinct keys across rings available to the issuer (including binding
and cookie rings); preserve current private ES256 JWKS validation.
Use active plus at most one previous key per ring; encrypt/index new
records with active key, read with configured active/previous keys.
Never overwrite an existing index using incompatible key semantics;
retain existing lookup/upsert identity behavior. Verify rotation
through real lookup, issuance and refresh. Ring coordination uses
coordinated configuration: readers must know the new key before any
issuer writes with it; stop affected processes for a coordinated switch
if needed. Retire previous keys only when no live dependent artifacts
remain (or an explicitly authorized transition invalidates them).
No secret values in repo, diagnostics or command output.

Route provider AccessToken model operations to the new table through
the private adapter. Review every enabled adapter callback
(upsert/find/findByUid/findByUserCode/consume/destroy/revokeByGrantId
as applicable); unsupported model/operation fails closed, not a
fallback to the old table. Preserve actual provider payload semantics,
lineage and scope checks; map to narrow access credential data without
exporting provider types. Validate existing row identity and family/
account/client/grant/resource consistency, expiry, revoked state,
audience and scope. No positive admission from a decrypted payload
alone; verify through IAM current authority and immutable permission
generations. Preserve technical corruption as technical failure,
not an ordinary insufficient-permission outcome.

## 5. Flows and concurrency

### Token exchange and refresh

Ingress -> OAuth route -> bounded exclusive PostgreSQL transaction ->
provider validation, current IAM entitlement resolution, consume
incoming credential, persist successors (including access-token
record), commit -> release successful response. Retain the current
buffered-response rollback/replay semantics. Token requests do not
consult the first-party session. Refresh/authorization code
replay remains serialized; deliberate replay containment commits
before the protocol failure is returned. Never allow credential
issuance from a revoked/stale grant.

### Resource admission

MCP host -> local admission -> bounded shared PostgreSQL transaction ->
lookup access-token row by key-ring HMAC and expiry -> decrypt and
resolve active family lineage -> IAM evaluateAdmission -> commit ->
invoke the admitted operation using the verified account, preserving
final per-operation checks and advisory permission. No OAuth network
hop or provider instance. Expected denial records the existing safe
security event outside the admission transaction; technical failure
propagates into the existing temporary-failure mapping. No raw bearer,
session ID or foreign-account data in errors. Do not extend the
admission guarantee beyond the current operation boundary.

### Invalidation and erasure

IAM mutations continue to synchronously invalidate grants and
permission generations with existing locks and durable facts.
Family replay state and expiry remain technical restrictions.
Cross-process issuance/revocation ordering and admission/revocation
ordering use the same primary database fence; process-local
AsyncLocalStorage is not a distributed lock. Account deletion cascade
must remove access tokens as well as private OAuth rows and pending
state. No new export of technical bearer data, audit or notifications
for the reset; retain all existing business event obligations.

## 6. PostgreSQL identities and preparation

Extend the existing [runtime access inventory](../../packages/shared/postgres-runtime/src/runtime-access.ts),
preparation and preflight to a third distinct non-owner runtime identity.
Keep one migration inventory, bootstrap and coordinated preparation
command. OAuth runtime never applies DDL, prepares IAM or uses owner
credentials. The API preparation image may remain the orchestrator
of this separate command.

| Data/capability                                 | API after extraction  | OAuth                                                 |
| ----------------------------------------------- | --------------------- | ----------------------------------------------------- |
| Access-token table                              | Necessary SELECT only | Necessary lifecycle                                   |
| Private artifacts and pending interactions      | None                  | Necessary lifecycle                                   |
| Family lineage                                  | Necessary SELECT only | Necessary lifecycle                                   |
| Account state                                   | Existing API access   | Necessary read and lock only                          |
| Client policy / grants / epochs                 | Existing API access   | Read policy/epochs and grant finalization writes only |
| Published security policy / Outbox              | Existing API access   | Required policy read and bounded fact append          |
| MFA, password, recovery, exports, notifications | Existing API access   | None                                                  |

Worker permissions remain unchanged. Actual SQL-derived column and
operation inventory is part of implementation: use the existing
allowlist machinery; replace broad selects with precise reads when
needed. PostgreSQL account row locking requires appropriate UPDATE
privilege even if no user mutation is intended; grant only a necessary
column for the existing fence, document this capability and test that
unrelated account writes fail. Do not grant generic account lifecycle,
client administration, grant restriction or consumer privileges to OAuth.
Verify actual effective privileges, PUBLIC/inherited grants, no owner/
DDL/role escape, relation types, schema inventory and policy before
serving. Negative SQL probes must use real runtime logins. Existing
first-party revocation and cascade erasure must still work without
direct API access to private protocol tables. Use an additional
restricted lineage projection only if direct minimal column access is
insufficient; if introduced, extend preflight explicitly rather than
relaxing its schema checks.

## 7. Runtime composition, ingress and lifecycle

Add private `apps/oauth` manifest, entrypoint, explicit composition,
Fastify host, non-root image and config. Reuse Node runtime and
PostgreSQL runtime utilities. Compose only required IAM persistence,
session reader, Audit recorder and Outbox writer. Preserve all
existing protocol ingress guardrails and safe diagnostics.
Only the issuer receives private rings, cookies, JWKS and necessary
Redis session connection. API receives access-token keys and
minimal issuer/resource metadata, not full issuer config or provider
dependency. Do not copy the API manifest. Verify the actual installed
runtime dependency graph and image closure, not just imports.

Route GET discovery, GET /auth, GET /auth/:uid, POST /token and
GET/POST /oauth/consent/:uid/decision to OAuth through the existing
public Web ingress. Preserve Web consent page route and /api, /v1,
MCP and protected-resource metadata routing. Maintain host/proxy trust,
HTTPS/origin validation, body/parameter limits, no-store/no-referrer,
cookie names/attributes and redirect guards. Keep Web ingress available
when one backend is stopped/restarted; verify upstream resolution and
recovery rather than adding a permanent fallback proxy.
Preserve existing OAuth/MCP enablement and reject incoherent
issuer/resource configuration without loading private keys into API.

Startup performs role/schema/policy preflight before serving or
maintenance. Keep first-party session access bounded; token exchange/
refresh and MCP admission do not depend on session reads. Preserve
bounded request/DB budgets (existing OAuth request 6 s, DB transaction
up to 4 s, lock 500 ms, statement 2 s; session read up to 2 s).
Reuse bounded polling helper and current cleanup cadence (60 s);
include access-token cleanup, private artifacts, families and pending
state with indexed bounded batches. Preserve expiration and cascade
semantics; use complete row identity for deletion. One issuer
maintenance owner; concurrent issuer replicas use existing fences.
Bound process shutdown, stop polling and accepting requests, settle
in-flight operations and close DB/Redis on partial startup and stop.
Do not add a generic scheduler or new business health API.
Account for aggregate PostgreSQL connection budgets across preparation,
API, Worker and OAuth; verify resource use under representative load.

| Condition                                        | Required result                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| API stopped, OAuth and required services healthy | Exchange and refresh succeed; new sign-in unavailable                                                   |
| OAuth stopped, API and PostgreSQL healthy        | Existing-token MCP admission remains correct                                                            |
| Session store unavailable                        | Interactive authorization fails closed; no session reads for token exchange or existing-token admission |
| PostgreSQL unavailable                           | Issuance/admission fail closed, no false business denial or successful credentials                      |
| Worker stopped                                   | Committed durable facts retained for later consumption                                                  |

Cold startup without Redis is not a newly approved service guarantee;
avoid gratuitous session-store coupling and report actual startup
behavior and operational prerequisites. No cross-runtime RPC.

## 8. Controlled migration and rollback

Use a new tracked migration; do not rewrite applied migration history.
Fresh installations create the target through the normal inventory.
Existing protocol indices cannot generally be re-keyed: raw bearer
values are not recoverable. The maintainer explicitly authorized
reset of the existing OAuth protocol state, not IAM business data.

Use a separately explicit preparation/cutover opt-in, not ordinary
runtime startup or an unguarded destructive migration. Before applying
the storage transition, stop the old issuer and affected runtimes,
prevent concurrent writes, take a protected recoverable snapshot and
record baseline/row counts without credentials. If nonempty old
protocol state would be removed without explicit cutover authorization,
fail closed before destructive changes. Execute the scoped deletion
and schema transition transactionally where supported; preserve
accounts, clients, IAM grants/epochs/permission history, first-party
sessions, audit, Outbox and unrelated data. Reset existing OAuth
families, access/refresh tokens, codes, provider Grants/Sessions and
pending interactions only. Old tokens and pending consent must fail,
and affected clients must reauthorize explicitly. Do not generate a
new business revocation or grant as a side effect of schema migration.
Never restore a revoked authorization or generation.

Provision new independent rings and runtime credentials, verify
preflight, start the coordinated target, exercise public routes,
admission and independent restart, then retire obsolete issuer
configuration/key material. Do not activate old and new issuers
simultaneously. Rehearse on disposable populated state.

Rollback before activation can restore the protected pre-cutover
snapshot and previous coherent images/config/roles, only while writes
remain quiesced. The old preflight requires exact migration inventory;
do not suggest image-only rollback against the new schema. After
new writes occur, prefer forward repair; do not restore a snapshot
that discards new business data or resurrects invalidated credentials.
Any further data-destructive rollback needs separate authority.
A migration down path must refuse unsafe loss or be explicitly
documented as requiring controlled recovery. No permanent legacy path.

## 9. Validation strategy and evidence

Use [Testing and verification](../development/testing.md) and
existing CI, disposable PostgreSQL/Redis, OAuth process fixture,
manual OAuth harness and Web/MCP tests. Update manifests, lockfile,
Docker/Compose, validation/release tooling, harnesses and stale
callers. Bind evidence to exact candidate SHA and run IDs.
Required real DB cases must not be skipped.

| Boundary               | Required evidence                                                                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codec and persistence  | Distinct rings, independent rotation, wrong-key rejection, no cross-model lookup, expiry, tamper, lineage and real provider callback mapping                                              |
| IAM authority          | Existing partial consent, permission withdrawal/regrant, disablement, account security transitions, revocation ordering and no scope revival                                              |
| Protocol transaction   | Real code exchange and refresh; atomic successors, concurrent redeem/replay across issuer processes, commit failure/socket loss, no success before commit                                 |
| Admission              | Local resolution without provider, wrong audience/account/family/grant, stale permission, technical failure classification, final operation admission and advisory permission             |
| Privileges and privacy | Real restricted logins, negative reads/writes/private keys, no DDL, cascade erasure, safe audit, redacted sentinel/logs and no secrets in API image/config                                |
| Lifecycle and ingress  | Fresh and existing preparation, independent cold start/stop/restart, API-stop token paths, OAuth-stop MCP, Redis and DB failure, bounded cleanup/shutdown, stable HTTPS/discovery/consent |
| Cutover                | Populated synthetic baseline, reject unapproved reset, preserve unrelated rows, old credentials fail, new consent/exchange, rehearsal of recovery boundary                                |
| Public compatibility   | Existing Web consent/session continuation, MCP text/interactive behavior, browser regression, API contract and OAuth client interoperability within current profile                       |

Reuse existing tests at their owning boundaries and extend cross-process
cases rather than duplicating entire suites. Run root build, typechecks,
lint, workspace tests, `ci:test:integration`, `ci:test:tooling`,
format and docs links; actual non-root image build and closure, ingress
smoke, manual OAuth flow and relevant browser tests. Document any
client/manual coverage unavailable rather than infer it from unit tests.
Separate Code Review, Architecture Review, Functional Compliance Review
and Validation; include security, privacy, migration and operations
review. Task-level verification does not substitute for formal reviews.

## 10. Technical risks and planning inputs

Provider adapter callback behavior is version-sensitive; prove with the
pinned provider, especially refresh rotation and Grant references.
PostgreSQL grants and account lock requirements need actual SQL
inventory and negative tests; distinguish process isolation from full
compromise containment. Redis cold startup, Nginx recovery, key
rotation and rollback after new writes require explicit evidence.
No open structural choice is delegated to the Developer: any need to
broaden approved scope, change behavior or weaken security returns to
its owner. Local package names, SQL shape, config names and test
organization remain Developer choices within these boundaries.

Plan independently verifiable implementation units: credential/
admission contracts and persistence mapping; coordinated schema,
privileges and cutover; atomic runtime relocation and removal of
embedded issuer; deployment/tooling integration; cross-process
regression and cutover evidence. These units share one Work branch
and integration PR; intermediate source is not an activated release.
Task Planning and Readiness Review remain separate activities.
