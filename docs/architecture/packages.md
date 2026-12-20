# Packages and public APIs

## Package graph

```mermaid
flowchart LR
    privateweb["@nolia/ai-workspace-web (private)"] --> routing["@nolia/agent-routing (private)"]
    foundation["@architecture/foundation"]
    iam["@architecture/iam"]
    messaging["@architecture/messaging"]
    messagingKysely["@architecture/messaging-persistence-kysely"]
    audit["@architecture/audit"]
    auditKysely["@architecture/audit-persistence-kysely"]
    notifications["@architecture/notifications"]
    notificationsInfra["Notifications infrastructure"]
    adapters["IAM adapters"]
    mcpResource["@architecture/mcp-resource"]
    mcpContract["@architecture/mcp-execution-contract"]
    delivery["@architecture/delivery-automation (private)"]
    postgres["@architecture/postgres-runtime"]
    api["api (private)"]
    oauth["oauth (private)"]
    gateway["mcp-gateway (private)"]
    mcp["mcp (private)"]
    worker["worker (private)"]
    web["web (private)"]
    lint["@architecture/eslint-config"]

    iam --> foundation
    iam --> messaging
    audit --> messaging
    auditKysely --> audit
    notifications --> messaging
    messagingKysely --> messaging
    notificationsInfra --> notifications
    adapters --> iam
    api --> iam
    api --> adapters
    api --> audit
    api --> auditKysely
    api --> messagingKysely
    api --> notificationsInfra
    api --> postgres
    api --> mcpResource
    oauth --> iam
    oauth --> adapters
    oauth --> audit
    oauth --> messagingKysely
    oauth --> postgres
    oauth --> mcpResource
    gateway --> iam
    gateway --> adapters
    gateway --> audit
    gateway --> messagingKysely
    gateway --> notificationsInfra
    gateway --> postgres
    gateway --> mcpResource
    gateway --> mcpContract
    mcp --> mcpContract
    mcp --> mcpResource
    worker --> postgres
    worker --> adapters
    worker --> messagingKysely
    worker --> auditKysely
    worker --> notificationsInfra
    web -. HTTP .-> api
    web -. HTTP .-> oauth
    web -. HTTP .-> gateway
    gateway -. mTLS .-> mcp
    mcp -. mTLS callback .-> gateway
    api -. tooling .-> lint
    web -. tooling .-> lint
    iam -. tooling .-> lint
    delivery -. tooling .-> lint
```

Workspace packages are grouped under `packages/contexts/*`, `packages/adapters/*/*`, `packages/shared/*`, and `packages/tooling/*`. Domain/application layers remain below each context package's `src/`. Package names and exports remain the concrete boundary.

## Catalog

| Package                                              | Responsibility                                              | Public API                                                                 |
| ---------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------- |
| `@architecture/foundation`                           | generic domain primitives                                   | root export                                                                |
| `@architecture/iam`                                  | IAM domain and application                                  | `./domain`, `./application`                                                |
| `@architecture/messaging`                            | Messaging domain and application                            | `./domain`, `./application`                                                |
| `@architecture/messaging-persistence-kysely`         | PostgreSQL outbox and migration                             | root export                                                                |
| `@architecture/audit`                                | Audit domain and application                                | `./domain`, `./application`                                                |
| `@architecture/audit-persistence-kysely`             | Audit PostgreSQL persistence                                | root export                                                                |
| `@architecture/notifications`                        | Notifications domain and application                        | `./domain`, `./application`                                                |
| `@architecture/notifications-persistence-kysely`     | Notifications PostgreSQL persistence                        | root export                                                                |
| `@architecture/notifications-delivery-nodemailer`    | SMTP notification delivery                                  | root export                                                                |
| `@architecture/notifications-delivery-slack-webhook` | Slack webhook delivery                                      | root export                                                                |
| `@architecture/notifications-delivery-sms-webhook`   | SMS webhook delivery                                        | root export                                                                |
| `@architecture/iam-persistence-kysely`               | IAM PostgreSQL schema, persistence and OAuth credentials    | root export, `./oauth-credentials`                                         |
| `@architecture/iam-session-redis`                    | sessions, focused session reads and rate limiting           | root export                                                                |
| `@architecture/iam-audit-bridge`                     | shared IAM security event recorder through Audit acceptance | root export                                                                |
| `@architecture/mcp-resource`                         | stable MCP resource descriptor and shared configuration     | root export                                                                |
| `@architecture/mcp-execution-contract`               | bounded private exchange and closed operation outcomes      | root export                                                                |
| `@architecture/iam-password-argon2`                  | selected password hashing                                   | root export                                                                |
| `@architecture/iam-password-bcrypt`                  | alternative implementation                                  | root export                                                                |
| `@architecture/iam-email-verification-sha256`        | token hashing                                               | root export with JavaScript and declarations                               |
| `@architecture/iam-email-nodemailer`                 | selected SMTP delivery                                      | root export                                                                |
| `@architecture/iam-email-postmark`                   | alternative provider                                        | root export                                                                |
| `@architecture/eslint-config`                        | shared ESLint configurations                                | `.`, `node`, `react-vite`, `architecture`, `iam`, `api-boundaries`, `full` |
| `@architecture/delivery-automation`                  | source releases and CI workflow tests                       | private                                                                    |
| `@architecture/audit-sha256`                         | Node Audit pseudonymization                                 | root export                                                                |
| `@architecture/node-runtime`                         | process-local polling                                       | root export                                                                |
| `@architecture/postgres-runtime`                     | PostgreSQL pool, migration inventory, grants and preflight  | root export, `./preparation`                                               |
| `worker`                                             | durable background runtime and composition                  | private                                                                    |
| `api`                                                | server and composition                                      | private                                                                    |
| `oauth`                                              | public issuer, protocol state and maintenance               | private                                                                    |
| `web`                                                | React client                                                | private                                                                    |

Each package manifest remains the source of truth. Bcrypt and Postmark adapters
are tested alternatives, but the current composition selects Argon2 and
Nodemailer. `@architecture/delivery-automation` is a private tooling workspace
with release planning, artifact generation, publication and CI workflow contract
tests. Its executable commands are the `release:*` scripts in its manifest.

## Ports and selected implementations

Notifications groups its application operations under `inbox`, `preferences`,
`intake` and `delivery`. Its outbound recipient and provider contracts live
under `ports`, alongside the existing `repositories` persistence contracts.
External callers use the existing `@architecture/notifications/application`
and `@architecture/notifications/domain` entry points.

The Worker composition implements the Notifications recipient directory with
IAM's `AccountRecipientReader` and `AffectedUserDeliveryEligibilityReader`.
IAM persistence owns the queries. See [ADR-0011](decisions/0011-iam-recipient-directory-queries.md)
and its placement update in [ADR-0014](decisions/0014-modular-backend-runtime-composition.md).

The protocol bridge is private to [the issuer](../../apps/oauth/src/adapters).
It embeds `oidc-provider` and uses the public IAM `DelegatedAuthorization`
authority with transaction-bound reader and consent-writer contracts. Provider
models, storage hooks and Fastify routing stay in the issuer. Its Redis
adapter exposes an existing-session read and does not issue or renew sessions.
Gateway and OAuth share the IAM access-token codec and persistence types through
`./oauth-credentials`. This subpath also exposes provider-independent resource
admission for the Gateway. The SDK and tool presentation stay private to
[`apps/mcp`](../../apps/mcp). The Gateway and protocol runtime share the
execution contract and use the public resource descriptor for scope and resource
identifiers. The Gateway composes the narrow IAM account summary with
`KyselyAccountSummaryReader` and uses the existing Notifications preference use
cases.

| Application port                 | Composed implementation                               |
| -------------------------------- | ----------------------------------------------------- |
| `UserRepository`                 | `KyselyUserAdapter`                                   |
| `AccountSummaryReader`           | `KyselyAccountSummaryReader`                          |
| `EmailVerificationRepository`    | `KyselyEmailVerificationAdapter`                      |
| `SessionRepository`              | `RedisSessionAdapter`                                 |
| `EmailVerificationRateLimiter`   | `RedisEmailVerificationRateLimitAdapter`              |
| `PasswordHasher`                 | `Argon2PasswordHasherAdapter`                         |
| `EmailVerificationTokenHasher`   | `Sha256EmailVerificationTokenHasherAdapter`           |
| `VerificationEmailSender`        | `NodemailerEmailSenderAdapter`                        |
| `PasswordPolicyReader`           | `PublishedIamPolicies` or `FixedPasswordPolicyReader` |
| `ConfigurationStore`             | `KyselySecurityConfigurationAdapter`                  |
| `PasswordRecoveryStore`          | `KyselyPasswordRecoveryAdapter`                       |
| `MfaStore`                       | `KyselyMfaAdapter`                                    |
| `AccountExportStore`             | `KyselyAccountExportAdapter`                          |
| `AccountDeletionStore`           | `KyselyAccountDeletionAdapter`                        |
| `ClientAdministrationStore`      | `KyselyDelegatedAuthorizationAdapter`                 |
| `DelegatedAuthorizationStore`    | `KyselyDelegatedAuthorizationAdapter`                 |
| `OutboxWriter`                   | `KyselyOutboxWriterAdapter`                           |
| `OutboxRepository`               | `KyselyOutboxRepositoryAdapter`                       |
| `AuditRepository`                | `KyselyAuditRepositoryAdapter`                        |
| `NotificationRepository`         | `KyselyNotificationRepositoryAdapter`                 |
| `NotificationRecipientDirectory` | `IamNotificationRecipientDirectoryAdapter`            |
| `NotificationDelivery` (email)   | `NodemailerNotificationDeliveryAdapter`               |
| `NotificationDelivery` (Slack)   | `SlackWebhookNotificationDeliveryAdapter`             |
| `NotificationDelivery` (SMS)     | `SmsWebhookNotificationDeliveryAdapter`               |

`BcryptPasswordHasherAdapter` and `PostmarkEmailSenderAdapter` also satisfy
`PasswordHasher` and `VerificationEmailSender`.

`UserQueryRepository.search` is the only user-collection read. It requires a bounded
page and page size, then returns the entity page and filtered total.
`getAdministrationOverview` provides global indicators separately.
`SessionRepository.findActiveForUser` remains unpaginated because
`SignInUseCase` limits an account to 10 active sessions.

## Persistence

PostgreSQL stores users, verifications, recoveries, MFA settings, backup codes,
challenges, audits, notifications, deliveries, the outbox, configuration
revisions, exports, and deletion requests. IAM Kysely migrations live in
`packages/adapters/iam/persistence-kysely/src/persistence/migrations`; Messaging, Audit,
and Notifications migrations live respectively in
`packages/adapters/messaging/persistence-kysely`, `packages/adapters/audit/persistence-kysely`, and
`packages/adapters/notifications/persistence-kysely`.
Redis stores expiring sessions, a per-user sorted set, resend rate limits and bounded recovery-origin attempt windows independent of Audit delivery.

IAM PostgreSQL also stores approved clients, grants, consent freshness state,
client confirmation attempts and the provider's pending interactions,
credential families, private artifacts and access tokens. Migration 015 adds
the dedicated access-token table and enforces the private artifact boundary.
The OAuth adapter binds protocol and access-token writes to the IAM transaction.
See [IAM security](iam-security.md#delegated-authorization).

Application use cases own security orchestration; capability adapters own SQL and atomic operations. Audit owns its own persistence. See [IAM security](iam-security.md).

The API composes Audit acceptance, account export, consultation and manual
retention through separate contracts. The API and OAuth use
`AuditAcceptance.accept` to record direct IAM security events. The Worker
composes Audit projection and erasure
cleanup through `AuditEventConsumer` and runs periodic retention through the
same retention contract used by the API for manual purge.

Schema, migrations, and mappers **MUST** evolve together. Rehydrated entities
**MUST** still satisfy their value objects; invalid persisted data must not be
silently normalized.

## Versioning and publication

[ADR-0008](decisions/0008-main-only-automatic-releases.md) adopts one coordinated
project version. Tracked manifests declare development baseline `0.1.0` after the
explicit migration from `1.0.0-alpha.1`; published `vX.Y.Z` tags own released
versions. The attached source archive stamps every workspace manifest and
preserves `workspace:*`. No independent package or registry publication is active.
HTTP contract `v1` remains independent from project SemVer. See the
[delivery policy](../project/delivery-pipeline.md) and [release guide](../development/releases.md).

## Authorized IAM contract migration

For the IAM correction, the maintainer explicitly authorized these replacements: `EmailSender` → `VerificationEmailSender`; `PasswordPolicyValidator` → `PasswordValidation` with an explicitly supplied policy; `SecondFactorGate` → `BeginSecondFactorUseCase` application contract; and `IamPolicyProvider`/`PasswordPolicyProvider` → narrow capability and operation-scoped readers. `IamActorRole`/`IamAccountIdentityPolicy`/`IamCapability` consumers must use the corresponding explicit role, account-policy and capability contracts rather than importing the removed universal provider vocabulary.

`createIam` callers supply one `IamDependencies` contract containing explicit repositories, checks, outbound ports and outbox, with the existing account, authentication, session, password and recovery reader contracts combined through `policies`. Operation-aware readers retain registration, sign-in and account-security projections. Second-factor handling and shared application coordination are constructed internally. Adapter implementers must support conditional credential-use recording, identity replacement that preserves administration, and administrative-access queries through `UserQueryRepository`. The unit of work provides transaction-bound `userQueries`; `UserRepository` remains limited to account aggregate commands/loads. All in-repository implementations and doubles are migrated together. This is a targeted source-contract migration, not a new package publication or SemVer policy. Package identities and public subpaths remain unchanged.

The application composition API exposes only `createIam`. It returns the
first-party `accounts`, `authentication` and `administration` capabilities
through the public `AccountsApplication`, `AuthenticationApplication` and
`AdministrationApplication` interfaces. `IamApplication` also provides
`clientAdministration` and `delegatedAuthorization`.
First-party consumers call capabilities such as `iam.authentication.signIn`
and `iam.accounts.requestRecovery`. The `createIamSecurity`,
`IamSecurityApplication` and `IamSecurityDependencies` composition exports
were removed when the first-party capabilities were introduced.

Direct construction of administration use cases now requires an explicit `AdministratorAuthorizer`. Account-administration operations that only used the user repository for authorization receive this authorizer instead; session-administration operations retain their repository and receive the authorizer separately. `createIam` shares one instance across account and configuration administration. Constructors do not construct a fallback authorizer.

MFA challenge creation additionally requires the expected account session generation, while status consultation keeps its original input. Fresh-authentication results carry that generation to the configuration commit guard. These are explicit application contracts; they do not expose credentials or introduce a persistence framework into the core.

## Event processing contracts

Notifications exports `createInteractiveNotifications` for inbox and
preferences and `createAsynchronousNotifications` for event intake and
delivery. The Worker supplies one validated provider set to its asynchronous
composition. IAM persistence exports focused readers for published policy,
current recipient contact and eligibility. API, OAuth and Worker share Audit
SHA-256 pseudonymization. OAuth and Worker share process-local polling.

`OutboxRepository.claim()` returns one `OutboxClaim` or null. Its immutable
`claimToken` accompanies the message through `finalize(claim)`, which returns
false after ownership loss. `recoverStale()` uses PostgreSQL time. Attempts count
at claim, including abandoned attempts. The former batch claim and unconditional
save/release methods are removed.

`NotificationRepository.claimDelivery()` returns an administrator send claim,
an affected-user eligibility reservation, or null. An eligibility reservation
exposes claim and recipient identifiers. The worker consults IAM through the
recipient directory and passes the fresh result to `resolveDeliveryEligibility`.
Only a current eligible reservation admits an affected-user provider attempt.
`finalizeDelivery(claim)` settles only that delivery and returns false after
ownership loss. `saveState(notification)` writes acknowledgement/archive state.
`recoverStaleDeliveries()` applies the separate budgets to abandoned checks and
admissions. See the [delivery eligibility design](delivery-eligibility-after-account-erasure.md).

Notification creation uses `hasConsumedEvent(sourceEventId)` and
`createForEvent(sourceEventId, notifications)` instead of single-notification
`create`. The latter accepts the complete aggregate set, including an empty
selection, and atomically records consumption with its effects. A consumed
event is a no-op; failure persists none of the set. Recipients appear once and
all aggregates belong to the supplied source event. The precheck is advisory;
the adapter must enforce concurrent idempotency. See
[Atomic Notifications consumption](iam-events-reliability.md#atomic-notifications-consumption)
for the approved target and rationale.

IAM application exports `createIamSecurityEvent` and its closed
`IamSecurityEventInput` contract for existing application/security facts.
Aggregate facts use `toIamIntegrationEvent` with explicit payload projections.
Session-started's only current integration version is v2; other existing topics
retain v1. Incompatible versions are rejected before consumer effects.
[Delegated authorization facts](iam-events-reliability.md#delegated-authorization-facts)
also enter the shared Outbox as versioned IAM application projections.

These source-contract replacements have no compatibility facade. Schemas include
claim tokens at creation; the selected fresh-database target requires no upgrade
of existing outbox/delivery rows. See [Event reliability](iam-events-reliability.md).

### AI Workspace routing

`@nolia/agent-routing` exposes one package entry: `assessRouting` and its
structured types. It has no production dependencies. Only the separate AI
Workspace Web client consumes this entry. Its ordinary composition admits no
profiles by default. Synthetic profiles and browser observers are test-only.
