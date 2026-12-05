# Architecture overview

This document describes the implemented architecture. See [Architecture principles](../project/architecture-principles.md), [Dependency rules](dependency-rules.md), and [IAM security](iam-security.md) for responsibilities and consistency guarantees.

## Workspace and composition

Architecture Web is a modular identity-management reference application. Workspace discovery groups actual packages by responsibility:

```text
apps/{api,web,worker}/
packages/
  contexts/{iam,audit,messaging,notifications}/
  adapters/<context>/<technology>/
  shared/{foundation,node-runtime,postgres-runtime}/
  tooling/{eslint-config,delivery-automation}/
```

Package manifests and public exports define boundaries; directory grouping does not grant access to another context's internals. Domain/application packages expose separate public subpaths and keep their layers under `src/`. [ADR-0009](decisions/0009-grouped-workspace-topology.md) accepts this grouping and supersedes the earlier flat-topology decision.

The API composition root explicitly instantiates adapters and calls the single
`createIam` application factory. It serves HTTP, OAuth and MCP, sends direct
IAM security communications and hosts interactive Audit and Notifications
operations. HTTP controllers map application results to transport responses.
The Worker composition root hosts durable Outbox dispatch, Audit events and
privacy cleanup, Notifications intake and delivery, and periodic Audit
retention. The API retains manual Audit purge and OAuth protocol retention.

Both processes run read-only PostgreSQL preflight against their own restricted
login. A coordinated one-shot command performs migrations, establishes the
published IAM configuration when history is empty and reconciles the grants.
The Worker reads current IAM policy, recipient and eligibility state through
IAM-owned persistence. See [ADR-0014](decisions/0014-modular-backend-runtime-composition.md)
and [backend operations](../development/backend-runtime-operations.md).

```mermaid
flowchart LR
    Web[React client] --> HTTP[Fastify controllers and presenters]
    HTTP --> Application[IAM application use cases]
    Application --> Domain[IAM domain]
    Application --> Ports[Capability application ports]
    Adapters[Kysely, Redis, hashing, mail and Node adapters] -. implements .-> Ports
    Composition[API composition root] --> Application
    Composition --> Adapters
    Adapters --> Outbox[Transactional outbox]
    Worker[Worker composition root] --> Outbox
    Worker --> Audit[Audit application]
    Worker --> Notifications[Notifications application]
    Worker --> Readers[IAM PostgreSQL readers]
```

## IAM capabilities

- `accounts` handles registration, identities, verification, passwords, recovery, export and deletion.
- `authentication` handles sign-in, MFA, reauthentication, session issuance, resolution and management.
- `access-administration` handles account administration and security-configuration administration.
- `delegated-authorization` handles approved client administration, consent, connected applications and final operation admission.

The `IamApplication` contract exposes `accounts`, `authentication`,
`administration`, `clientAdministration` and `delegatedAuthorization`.
The `administration` interface represents the `access-administration`
capability. Each operation owns its input, output and expected-failure
contract.

Application-owned ports live near their capabilities. Shared aggregate command/query repositories and PostgreSQL transaction contracts remain explicit. There is no generic IAM `application/services` directory or API `SecurityService`.

Pure password requirements, policy selection and lifecycle predicates belong to the domain. Configuration retrieval, external password checks, and workflow coordination remain separate application responsibilities. Audit, Messaging and Notifications are autonomous contexts connected through public contracts.

## Aggregate and consistency boundaries

The first-party account and authentication model has five aggregate roots:

- `UserEntity`: account status, role and session version;
- `LoginIdentityEntity`: account lookup identifiers and verification state;
- `PasswordAuthenticatorEntity`: password derivative and authenticator lifecycle;
- `EmailVerificationEntity`: a token targeting one login identity;
- `SessionEntity`: session lifecycle in Redis.

They reference each other by identifier. [ADR-0004](decisions/0004-aggregates-and-consistency.md), [ADR-0005](decisions/0005-domain-events-messaging.md), and [ADR-0006](decisions/0006-iam-account-identities-and-authenticators.md) explain these boundaries.

IAM also owns the `ClientApplication` policy and `AuthorizationGrant`
lifecycle. A grant binds an account and approved client to a protected resource.
The provider's credential families depend on that IAM grant through the
transaction boundary described in [IAM security](iam-security.md#delegated-authorization).

PostgreSQL transactions coordinate account, authenticator, identity, recovery, MFA and operation-specific state. Recovery, MFA, configuration, export and deletion adapters provide explicit atomic capabilities rather than exposing Kysely to application code. Their durable events are appended to the transaction's outbox.

Redis session creation enforces the ten-session maximum atomically. Password replacement and relevant security changes increment the PostgreSQL account's session version before Redis cleanup; resolution rejects a stale version. PostgreSQL, Redis, Audit operations and SMTP do not form a distributed transaction.

Outbox and notification delivery workers claim one item immediately before
processing it. PostgreSQL timestamps and claim tokens fence finalization after
expiry or reassignment. Affected-user deliveries reserve a check before a
separate provider attempt is admitted. Abandoned checks count toward the
eligibility budget and abandoned admissions count toward the provider budget.
Delivery persistence cannot rewrite notification acknowledgement state. Process
polling is non-overlapping. Worker shutdown stops admitting claims and waits
for active work before closing connections within its operational deadline. IAM application owns the current integration projections; consumers
reject unsupported subscribed versions. See the bounded
[event reliability design](iam-events-reliability.md) for contracts and remaining
consistency limits and the
[affected-user eligibility design](delivery-eligibility-after-account-erasure.md).

## Delegated OAuth boundary

[ADR-0012](decisions/0012-oauth-authorization-server-integration-and-grant-authority.md)
is implemented by an embedded OAuth adapter in the Fastify API.
[API composition](../../apps/api/src/composition-root/application.module.ts)
supplies the same resource catalog to IAM and the adapter. The Web renders the
consent page and follows a validated first-party sign-in continuation.
[Nginx routes](../../apps/web/nginx.conf) send the consent decision API and OAuth
protocol requests to Fastify. First-party client administration and
connected-application management use the IAM HTTP API.

Issuer routes are registered when a valid `DELEGATED_OAUTH_CONFIG` is supplied.
The normal API entry point supplies an empty protected-resource catalog. The
[manual validation harness](../guides/manual-oauth-validation.md) provides a
synthetic resource through its isolated composition. Production resource
exposure and its accepted activation prerequisites remain with
[Work #214](https://github.com/Oxelio/architecture-web/issues/214).

## Verification limits

ESLint applies the TypeScript baseline and targeted domain/application rules to all four contexts and the reviewed adapters; API transport cannot import context domain models or concrete adapters. TypeScript, package exports, tests and review cover the remaining contracts. Restrictions are deliberately narrower than the complete normative matrix.

Unit and HTTP suites cover policies, expected failures, dependency failures and controller ownership. An opt-in PostgreSQL/Redis suite covers important transaction races; its presence does not establish successful execution in an environment where Docker is unavailable. See [Testing](../development/testing.md).

Remote compromise checking, password history and exhaustive product notification scenarios remain outside this correction. The Worker runs Audit retention at startup and hourly thereafter. [Cross-context compliance](cross-context-compliance.md) describes delivery authorization, minimal Audit projections, deferred acceptance, deletion privacy and the accepted loss policy.

## Source delivery

[ADR-0008](decisions/0008-main-only-automatic-releases.md) defines coordinated
source releases from the sole permanent `main` branch. The repository uses
tag-owned versions and stamped source archives. The source-release workflow
runs on `main` and [published releases](https://github.com/Oxelio/architecture-web/releases)
record actual publication. The [delivery profile](../project/delivery-pipeline.md)
governs human-directed Work coordination through native GitHub Projects and
Issues, native Work integration, Work completion, automatic source releases and
deployment. The [CI guide](../development/continuous-integration.md#entry-points-and-shared-validation)
describes the workflow boundaries. The
[former integration control plane](ci-driven-work-integration.md) records historical
rationale.
