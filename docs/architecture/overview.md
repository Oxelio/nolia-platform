# Architecture overview

This document describes the architecture of this source tree. See [Architecture principles](../project/architecture-principles.md), [Dependency rules](dependency-rules.md), and [IAM security](iam-security.md) for responsibilities and consistency guarantees.

## Workspace and composition

Architecture Web is a modular identity-management reference application. Workspace discovery groups actual packages by responsibility:

```text
apps/{api,mcp,mcp-gateway,oauth,web,worker}/
packages/
  contexts/{iam,audit,messaging,notifications}/
  adapters/<context>/<technology>/
  shared/{foundation,node-runtime,postgres-runtime}/
  tooling/{eslint-config,delivery-automation}/
```

Package manifests and public exports define boundaries; directory grouping does not grant access to another context's internals. Domain/application packages expose separate public subpaths and keep their layers under `src/`. [ADR-0009](decisions/0009-grouped-workspace-topology.md) accepts this grouping and supersedes the earlier flat-topology decision.

The API composition root explicitly instantiates adapters and calls the single
`createIam` application factory. It serves first-party HTTP, sends
direct IAM security communications and hosts interactive Audit and
Notifications operations, including manual Audit purge. The OAuth composition
root owns the public issuer, protocol persistence, consent bridge and protocol
maintenance. The Worker hosts durable Outbox dispatch, Audit events and
privacy cleanup, Notifications intake and delivery, and periodic Audit retention.
The MCP Gateway binds protected requests and composes local IAM admission and
the account and notification preference operations. The isolated MCP runtime
hosts the SDK and the interactive App.

API, OAuth, Worker and MCP Gateway run read-only PostgreSQL preflight with
distinct restricted logins. A coordinated one-shot command performs migrations, establishes the
published IAM configuration when history is empty, and reconciles the grants.
The isolated MCP runtime has no database connection. See
[ADR-0014](decisions/0014-modular-backend-runtime-composition.md),
[ADR-0015](decisions/0015-independent-oauth-runtime-and-credential-isolation.md),
[ADR-0016](decisions/0016-request-bound-mcp-runtime-isolation.md)
and [backend operations](../development/backend-runtime-operations.md).

```mermaid
flowchart LR
    Web[Web ingress and React client] --> HTTP[API HTTP]
    Web -->|private local assessment| Routing[AI Workspace routing]
    Web --> OAuth[OAuth issuer]
    Web --> Gateway[MCP Gateway]
    Gateway -->|Projected request| MCP[Isolated MCP protocol runtime]
    MCP -->|Bound invocation reference| Gateway
    Gateway --> Application
    Gateway --> Notifications
    Gateway --> Audit
    HTTP --> Application[IAM application use cases]
    OAuth --> Application
    OAuth --> Adapters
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

## Installation composition

The candidate implementation of [ADR-0018](decisions/0018-installation-configuration.md)
uses an operator-owned protected installation authority with distinct persistent
identities and deterministic per-runtime projections. It becomes effective on
main only with integration; no operator migration is implied. Compose remains
the topology/lifecycle owner and each runtime retains its independent validation
contract. No domain/application package depends on installation tooling.

The [installation tool](../../scripts/installation.ts) owns bounded initialization,
projection, validation and managed startup. It authenticates existing
roles before preparation, binds project/context/volume identities, stages complete
configuration generations, rejects contradictory ambient inputs and preserves
keys, issuer/resource and CA identity. Native debug paths receive the same stable
API encryption and restricted login material with loopback dependency endpoints.
Only preparation receives all five database credentials; workloads keep their
existing secret and network boundaries. Workload certificate mounts retain
non-root execution and read-only filesystems. The optional connector alone
receives its protected token file.

See [installation configuration](../development/installation-configuration.md)
for explicit feature enrollment, fresh-only initialization, trusted prepared Docker-only
operations and failure recovery. This tooling grants no production eligibility,
route change, real-account MCP activation or authority to reset/rotate state.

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

The [OAuth runtime](../../apps/oauth/src/oauth-runtime.ts) hosts the existing
Fastify and `oidc-provider` integration under the public issuer origin. Web
renders the consent page and follows the validated first-party sign-in
continuation. [Caddy](../../apps/web/Caddyfile) serves HTTPS and routes
discovery, authorization, token and consent-decision requests to OAuth,
first-party IAM to API, and the two exact MCP paths to Gateway. API and OAuth
use a dedicated Web ingress network and Gateway retains its separate ingress
and workload mTLS boundaries. The opt-in Cloudflare connector shares only
the tunnel ingress network. The API, OAuth and Gateway consume the same MCP
protected-resource descriptor.

[ADR-0017](decisions/0017-single-web-ingress-and-private-access.md) limits the
selected Caddy artifact to local development, disposable synthetic validation,
and the approved owner-only private development environment. [Work #309](https://github.com/Oxelio/nolia-platform/issues/309)
owns production remediation and eligibility.

The same ADR's D26 decision defines separate private development eligibility
for the assessed Cloudflare connector artifact. The connector's diagnostics
listen only on its own loopback interface and have no host publication.

OAuth and Gateway share access-token keys and the dedicated access-token table.
The OAuth runtime holds the private protocol keys and accesses private
artifacts and pending interactions. Gateway resource admission runs locally on
PostgreSQL under the shared IAM transaction fence, and commits before application
dispatch. The Gateway keeps the original bearer credential and binds one
operation and its validated arguments for a single consumption. The protocol
runtime receives a minimized request and, for protected calls, an opaque
reference over mTLS. Its fixed callback to the originating Gateway returns the
operation's typed outcome. The Gateway bounds and relays the finite SDK response.
Token exchange and refresh can run with API stopped. MCP can admit existing
credentials with API and OAuth stopped when its prerequisites are healthy.
Interactive authorization still uses a current first-party session
and the Web/API sign-in flow. The [manual validation harness](../guides/manual-oauth-validation.md)
uses a synthetic resource through the same admission contract. See
[backend operations](../development/backend-runtime-operations.md) for
configuration and coordinated cutover. The [MCP design](../technical-designs/TD-MCP-001.md)
records the conditions for real-user exposure.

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

The authenticated `/ai/router` route uses the ordinary Web shell and image. Its private assessment adds no routing endpoint or MCP tool and remains usable without any provider. A separately qualified [installation-managed analysis](../technical-designs/TD-AI-ROUTING-002.md) can send one explicitly consented excerpt through this same ingress and its authenticated private API; it never sends the original to an executor. [ADR-0020](decisions/0020-integrate-private-routing-in-nolia-web.md) owns the reasoning; the [qualification runbook](../../tests/private-routing/README.md) distinguishes installed and test-only evidence.

The opt-in [private project qualification](../development/private-project-qualification.md) runs only in a disposable installation. Nolia owns account and membership policy; internal Forgejo supplies repository storage.
