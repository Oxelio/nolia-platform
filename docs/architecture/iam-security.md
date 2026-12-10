# IAM security responsibilities and consistency

## Application responsibilities

`packages/contexts/iam/src/application/create-iam.ts` is the single public IAM
application factory. It groups use cases under `accounts`, `authentication`,
`administration`, `clientAdministration` and `delegatedAuthorization`.
The latter two expose the approved-client and grant operations. The factory
composes use cases and receives dependencies explicitly.

Each application graph constructs one password validator, factor verifier, reauthentication coordinator, session issuer, administrator authorizer and configuration publisher. Sign-in uses the same `beginSecondFactor` operation exposed by `authentication`; direct and MFA sign-in share session issuance. Account data and MFA management use the recent-authentication coordinator. Critical configuration confirmation reuses its password check and the shared factor verifier. Restoration invokes the same publisher as a direct publication. Policy readers remain operation-scoped at use-case boundaries. Concrete adapters and published-policy reader construction remain in the API composition root.

| Responsibility                                                   | Owner                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------- |
| Password requirements and profile selection                      | `src/domain/password-policy.ts`                               |
| External password validation coordination                        | `accounts/password-policy/PasswordValidation`                 |
| Fixed or published policy consumption                            | Capability reader contracts and `PublishedIamPolicies`        |
| Configuration consultation, preview, publication and restoration | `access-administration/security-configuration`                |
| Recovery request and password reset                              | `accounts/recovery`                                           |
| Enrollment, challenges, factors and reauthentication             | `authentication/mfa` and `authentication/reauthentication.ts` |
| Session creation shared by direct and MFA sign-in                | `authentication/issue-session.ts`                             |
| Export, deletion and IAM maintenance                             | `accounts/account-data`                                       |
| Approved clients, consent, grants and effective admission        | `delegated-authorization`                                     |
| SQL queries and atomic persistence                               | `packages/adapters/iam/persistence-kysely`                    |
| Encryption, tokens, QR, ZIP and cross-context integration        | `apps/api/src/adapters/iam`                                   |
| HTTP schemas, controllers and presenters                         | `apps/api/src/features/iam`                                   |

Application result contracts represent expected refusals. Unexpected database, crypto, checker and cache failures remain technical exceptions. The explicit post-effect fact-acceptance loss policy is described in [Cross-context compliance](cross-context-compliance.md). HTTP status belongs to presenters. Configuration consumption cannot publish revisions.

## Password operations

The standard profile is used by sign-up and public evaluation. Changes and recovery select the profile from the persisted account role. One immutable policy is read and explicitly passed to validation, including the reuse decision. `PasswordValidation` neither selects a profile nor reloads configuration.

Authenticated changes verify the existing password before checking the replacement. Recovery first verifies the single-use token. Both use the same pure rules and external-check contracts, but recovery does not authenticate a session or disable MFA. Both reject the current password when configured.

PostgreSQL replacement locks the account and rechecks authoritative role and authenticator state. Recovery also locks and rechecks its token. The token is consumed before the authenticator update so invalidation triggers do not invalidate the token being successfully consumed. Concurrent uses cannot both commit. A transaction failure rolls back both mutation and outbox append.

## Configuration publication

Startup explicitly initializes the first revision only when no configuration history exists. Existing history without a published revision fails explicitly. Subsequent reads use the complete published PostgreSQL snapshot. There is no process-local cache or environment fallback. Invalid persisted configuration raises a technical failure.

Publication takes a transaction-scoped advisory lock, rechecks the expected version, supersedes the current revision and inserts the complete replacement with its outbox event. A partial unique index prevents two published revisions. The same lock serializes first initialization. Existing duplicates cause migration failure rather than being deleted silently.

Preview compares submitted values or a historical revision against one published snapshot and returns the base revision number with the diff. The server computes criticality again during execution. Restoration resolves its immutable target and creates a new revision through the publication flow.

Critical publication and restoration require explicit confirmation, a valid originating session, the current password and a valid authenticator or recovery code when MFA is enabled. The captured effective policy determines whether enrollment is required. The same authenticated session can confirm these operations throughout its lifetime. The attempt uses the monotonic ingress time and an exclusive two-minute deadline. The request-local verification authorizes one submission for its expected revision.

PostgreSQL serializes allowance reservations under the administrative-access fence and account lock, then commits before credential verification. A single account can have five admitted attempts in a rolling five-minute window across instances, sessions and both operations. The ledger stores only the account reference and admitted timestamps. The final guard takes the same locks and compares the administrator, account session generation, current password authenticator, MFA enrollment and backup-code identities. Normal factor consumption preserves the comparison.

While the account is locked, the guard reads the originating session from Redis and checks its owner, generation and expiry. This read determines the order with concurrent revocation. The callback stops at the earlier of the attempt deadline or the two-second storage timeout. SQL locks release when the guard exits, and any late Redis response has no effect. The separate publication transaction again checks version, administrator status, account generation and the last usable administrator. A later conflict leaves any already consumed factor spent.

## Delegated authorization

IAM owns approved clients, consent and grant lifecycles. Client administration
uses revision checks and confirms critical changes against the current
administrator and session. The connected-application read joins the account's
current grants with client identity in one bounded read. Its projection uses
the public application ID, the display name and explicit active status.

The [OAuth adapter](../../apps/oauth/src/adapters/oauth-provider.ts)
supports public clients with exact registered redirect URIs, Authorization Code
with PKCE S256 and rotating refresh credentials. Consent binds a one-use
interaction to the account, exact current first-party session, client revision
and IAM freshness state. The credential family records the grant, resource and
approved permission generations. Provider credentials are opaque. Access-token
payloads have a dedicated table, HMAC indices and authenticated encryption.
Issuer-private artifacts use an independent key ring and separate persistence.
The MCP Gateway holds the access-token ring and reads the access-token records
and family lineage needed for local MCP admission. The isolated protocol
runtime receives a short-lived invocation reference over mutually
authenticated TLS. Its callback can consume one bound operation at its originating
Gateway. Only the issuer holds the
private artifact, binding, cookie and signing keys.

The authorization endpoint ignores unsupported query parameters, including
repetitions, and treats a single empty value as omitted. Recognized parameters
are single-valued, including the single-resource indicator and PKCE fields.
Duplicate recognized parameters are rejected before provider dispatch. The
endpoint retains its fixed code and query response profile.

Protocol writes and invalidation take the existing administrative-access
fence exclusively before the applicable account and subordinate locks.
Connected-application reads and final resource admission use the shared
fence. The protocol adapter passes transaction-bound IAM readers and writers
to the authority. Consent finalization, provider artifact writes, code
consumption and refresh rotation release their successful responses after
commit. A timeout or unavailable dependency fails closed. Final operation
admission uses a transaction-bound access-token lookup in the Gateway and checks
active family lineage, audience, token scope and current IAM entitlement for
the requested resource and permission. Credentials carrying a sender constraint
are ineligible for the MCP Bearer admission path.

Account and client invalidation take effect when their authoritative
transaction commits. Permission generations let unaffected permissions remain
usable after partial withdrawal and prevent old credentials from regaining
withdrawn permissions after regrant. The provider enforces artifact and family
expiry and confines replay cleanup to the affected family. First-party sign-out
or session-only revocation leaves delegated grants intact, and delegated grant
revocation leaves first-party sessions intact. Account security transitions
that invalidate both are governed by the
[approved Functional Specification](../specifications/SF-DELEGATED-AUTHORIZATION-001.md).

## MFA and account data

MFA persistence locks the account before credential and challenge rows. Enrollment cannot replace an enabled factor. Confirmation checks the pending secret and increasing TOTP counter. Activation consumes a matching enrollment confirmation and invalidates sessions. Verification reserves attempts, consumes a factor and consumes its sign-in challenge in one transaction. Invalid attempts commit their counter; exhausted challenges are reused until expiry rather than reset by another password submission.

Export reservations serialize per account. Archive data uses explicit projections and excludes bearer session identifiers as well as password hashes, usable tokens and MFA secrets. Download takes and clears the binary atomically. Generation failure records `failed` and propagates the original technical exception.

Personal export includes `delegated-authorizations.json` with the public
application identity, resource, status, authorization and revocation dates, and
permission codes for retained grants. The projection excludes provider artifacts,
family IDs and permission generations. Export completion locks the account
before updating the reservation, so erasure cannot be followed by a late ready
archive.

Deletion requests serialize the last-administrator check, enter the domain's pending-deletion state, invalidate tokens and increment the session version. Cancellation rechecks expiry and consumption inside its transaction and restores the previous status without restoring sessions. Final deletion rechecks due state and legal hold under lock. The same transaction appends the final deletion fact and records IAM's pseudonymous [erasure witness](decisions/0010-iam-erasure-evidence.md). Audit cleanup happens asynchronously and idempotently after commit, preserving unrelated evidence and protecting against delayed facts. Notifications consults IAM's committed eligibility decision for each new affected-user attempt. IAM deletion progresses independently of Notifications and providers.

Final account erasure also removes account-linked grants, freshness state,
pending OAuth interactions, credential families, access tokens, private
artifacts, client confirmation attempts and exports in the account deletion
transaction. Foreign-key cascades enforce credential erasure while API
has no direct access to private artifacts or pending interactions.

## Events and partial failures

Committed PostgreSQL security mutations append secret-free integration events to their transaction's outbox. Audit subscribes to these events and resolves retention through an injected application contract; Notifications uses its own policies and recipient directory. Recovery requests and transport-denial auditing use the explicit Audit integration adapter and durable Audit acceptance. Failed acceptance after a business effect reports loss and preserves business success under the approved policy; origin throttling uses independent atomic Redis accounting.

Session-started integration facts use version 2 and carry the account identifier rather than the bearer session identifier. Audit also redacts credential metadata on disclosure, so an export cannot reveal credentials from previously stored entries. Session-management contracts retain their existing identifiers; separating public management references from authentication credentials remains a distinct security change outside this refactoring.

Redis cleanup and messages containing plain verification, recovery or cancellation tokens remain post-commit. Their failure does not roll back committed PostgreSQL state. A stale session remains unusable through status/version checks even if Redis cleanup fails. Plain tokens are never put into the generic outbox. No distributed transaction or new encrypted message-delivery system is introduced.

## Operation and concurrency boundaries

Each use-case execution captures one published revision. Registration projects account and password rules together; sign-in projects account, MFA and session rules together. Nested calls receive those parameters instead of rereading configuration. Account export/deletion and MFA management similarly pass captured authentication rules to reauthentication. A later MFA-confirmation request is a new execution. Publication does not change rules already captured by an operation; account status, credential replacement and session-generation checks still use authoritative state.

Successful password use is a conditional metadata-only update: it matches the verified authenticator and hash and requires a non-revoked row. It never saves the detached credential. A concurrent replacement or revocation rejects the sign-in; a later account-version change cannot be converted into a new valid session by reloading its version. MFA challenges persist the password proof's session generation and check it when created and consumed.

Recovery issuance locks the account and revalidates the exact verified email identity before inserting a token. Identity replacement uses the same account lock. Tokens store identity ID and generation; reset checks that binding under the account lock. Database triggers increase identity generation on address/verification changes and invalidate existing tokens. Verification resend also rechecks the identity under the account lock before issuing a new verification token.

The administrative-access advisory lock (`728194002`) precedes configuration lock (`728194001`), account locks and subordinate records in participating workflows. Publication/restoration check the persisted actor and require a usable active administrator with an allowed identity, non-revoked authenticator and required MFA. Deletion, suspension and role removal share this serialization; actor authorization is rechecked inside administrative mutations. Identity replacement cannot remove the final usable path. MFA deactivation rechecks current required-role policy under the same guard. No enrollment grace or exception is introduced.

## Persisted representations and history

Migration 007 adds identity generations and proof bindings. Existing recovery fingerprints cannot prove which identity generation issued them; unconsumed unbound recovery rows and old sign-in challenges are retained but invalidated. Users may request a new link or sign in again. Password hashes, MFA settings and account state are retained.

Migration 008 labels existing configuration representations as version 1 without rewriting their JSON. The explicit v1 decoder supplies the historical missing-identifier meaning (`email` only) and converts duplicate set members into a canonical set. New publications use version 2 and strict complete-snapshot validation. Unknown keys, unsupported versions and corrupt values fail explicitly; no read merges deployment values. Restoring v1 creates a new validated v2 revision, preserving the original.

Migration 011 adds the bounded critical-configuration attempt ledger with account deletion cascade. Apply it before enabling the new handlers and drain old publication and restoration handlers before routing requests to the new version. Existing sessions and stored credentials remain usable without a backfill. Retain ledger data during recovery and use a forward migration to repair the deployment. Rolling back the application restores earlier confirmation behavior.

New revisions persist actor, dates, reason, origin, restoration source and non-sensitive comparisons. Unrecorded historical metadata stays null. Administrative consultation reads values and history in one repeatable-read transaction and exposes stored statuses rather than guessing the published revision from list order. Attempts are recorded separately from the transactionally persisted successful publication event.

## Reviewed corrections and remaining acceptance

| Review finding                             | Origin                                                      | Correction / evidence boundary                                                                           |
| ------------------------------------------ | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Detached sign-in save restores credentials | Inherited                                                   | Conditional metadata update; PostgreSQL interleavings with change/reset/revocation, with and without MFA |
| Recovery insertion after email replacement | Inherited                                                   | Shared account protocol and checked identity generation; both orderings tested                           |
| Final administrative access not enforced   | Inherited                                                   | Commit-time predicate, restoration path and mixed mutation races                                         |
| Legacy configuration rejected              | Introduced                                                  | Explicit versioned decoder; real pre-refactor-schema upgrade and restoration                             |
| Hybrid operation policies                  | Inherited split sources; introduced dynamic revision mixing | Workflow-scoped projections; publication forced inside registration and sign-in                          |
| HTTP code and MFA cookie regressions       | Introduced                                                  | Transport aliases, schema-error mapping and success-only cookie clearing                                 |
| Critical confirmation/history incomplete   | Inherited                                                   | Fresh proof, actor-generation check, immutable metadata and attempt records                              |
| ADR-0007 marked superseded                 | Introduced                                                  | Existing acceptance restored; grouped implementation documented as divergence                            |

Code Review, Architecture Review, Functional Compliance Review, security/compatibility review and Validation remain distinct assessments. Automated evidence does not establish human acceptance or Done. The configuration specification is not declared complete: fleet-wide acknowledgement telemetry, the strengthened operator recovery procedure, exhaustive notification delivery and accessibility acceptance still need their respective evidence/decisions. The functional owner must specify the operator recovery authority/proof and material-reduction notification selection before implementing a new bypass or recipient policy. Database reads have no process-local cache; this is not a claim of per-instance deployment acknowledgement.

## Correction review and validation record

These are agent review conclusions for the correction, not human acceptance:

| Perspective                  | Conclusion                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code Review                  | Focused persistence operations replace detached authentication saves; expected refusals remain explicit results. Administrative access projections belong to `UserQueryRepository`, provided as transaction-bound `userQueries`; the account command port retains its aggregate-only contract. Adapter doubles and all workspace consumers have been migrated. No remaining blocking implementation finding was identified in this scope. |
| Architecture Review          | Domain/application remain independent of Kysely, Fastify and runtime adapters. Aggregate boundaries, manual composition and secret-free integration contracts are preserved. The inherited grouped-topology divergence from accepted ADR-0007 remains explicit; this correction does not approve a successor.                                                                                                                             |
| Functional Compliance Review | The reviewed sign-in, recovery, administrative access, configuration and HTTP regressions are corrected against their owners and the three explicit maintainer decisions. This does not close every acceptance criterion of SF-SECURITY-CONFIG-001.                                                                                                                                                                                       |
| Security and compatibility   | Checked proof generations and commit-time guards have real PostgreSQL/Redis interleaving evidence. Legacy configuration JSON/settings/history are preserved; unprovable historical authentication proofs are invalidated. Source-contract and restoration-request migrations are documented. No destructive data cleanup or new authentication recovery exception is included.                                                            |
| Validation                   | Workspace build, normal/test typechecks, lint, tests, formatting, Markdown links/checker tests and whitespace checks were executed. The dedicated PostgreSQL/Redis run executes 32 integration scenarios plus 21 security HTTP scenarios. Ordinary workspace tests skip those opt-in database scenarios; the dedicated run is the database evidence. Human candidate-bound pre-merge validation remains required.                         |

The reviewed starting candidate was `fcae424bc2684750877b248afc48c73195602fb6`, against `4436adfbae72aacdfc8a4ff6cb49f1dec2dbca41`, with Method gitlink `703051af50189a70399d82c82ca0f2b17c35f998`. The final correction commit SHA is recorded in the delivery and Git history; it is not inferred from the starting candidate.

Validation used the preserved, pre-existing local tooling changes: pnpm 12.15.0, `package.json` Git blob `21b36eeed0290f7c33223f75a14beca4dffb9c55` and lockfile blob `6548e18cdb1e0b3a7f4e5232fbeac6a7b633abb4`. Those changes are excluded from the correction commit, whose tracked package-manager declaration remains pnpm 11.25.0. Reproducible validation of the committed dependency/tooling baseline or separate adoption of the local tooling change remains part of human validation; success here is not evidence of a clean frozen install with that other baseline. Lint retains existing delivery-tool import warnings; they are not new IAM errors.

Merge recommendation: the scoped corrections are technically ready for candidate-bound human validation. Do not infer permission to merge, complete the full configuration feature or set Work Status to Done from these agent results. The existing separate session-management credential/reference redesign also remains outside this correction.
