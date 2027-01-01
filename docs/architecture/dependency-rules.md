# Dependency rules

**MUST**, **MUST NOT**, **SHOULD**, and **MAY** are normative.

## Allowed direction

```mermaid
flowchart TD
    Web[apps/web] --> HTTP[apps/api - HTTP contract]
    Web -->|one feature adapter, package root only| Routing[agent-routing assessment]
    Web --> PublicIssuer[apps/oauth - HTTP contract]
    Web --> Gateway[apps/mcp-gateway - HTTP contract]
    Gateway --> App
    Gateway --> Infra
    Gateway --> Resource
    Gateway --> Execution[MCP execution contract]
    MCP[apps/mcp] --> Execution
    MCP --> Resource
    HTTP --> App[iam/application]
    App --> Domain[iam/domain]
    Domain --> Foundation[foundation]
    App --> Foundation
    App --> MessagingApp[messaging/application]
    MessagingApp --> MessagingDomain[messaging/domain]
    MessagingDomain --> Foundation
    AuditApp[audit/application] --> AuditDomain[audit/domain]
    AuditApp --> MessagingApp
    NotificationsApp[notifications/application] --> NotificationsDomain[notifications/domain]
    NotificationsApp --> MessagingApp
    NotificationsDomain --> Foundation
    Infra[iam adapters] --> App
    Infra --> Domain
    OAuth[apps/oauth adapter] --> App
    OAuth --> Domain
    OAuth --> Infra
    PublicIssuer --> OAuth
    Resource[Public MCP resource descriptor] --> Domain
    MessagingInfra[messaging adapters] --> MessagingApp
    AuditInfra[audit adapters] --> AuditApp
    NotificationsInfra[notifications adapters] --> NotificationsApp
    Composition[apps/api/composition-root] --> Infra
    Composition --> Resource
    OAuth --> Resource
    Composition --> App
    Composition --> AuditInfra
    Composition --> AuditApp
    Worker[apps/worker composition root] --> Infra
    Worker --> MessagingInfra
    Worker --> AuditInfra
    Worker --> NotificationsInfra
    Worker --> NotificationsApp
    Worker --> AuditApp
```

An arrow means “may depend on”; it does not require the dependency. Labels such
as `iam/application` describe architectural responsibility, not nested workspace
package paths; cohesive domain/application packages keep those layers below their
own `src/` directories.

## Matrix

| From                                         | May import                                                  | Must not import                                      |
| -------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------- |
| Foundation                                   | required generic libraries                                  | IAM, apps, infrastructure                            |
| IAM domain                                   | Foundation, IAM domain                                      | application, infrastructure, Fastify, React          |
| IAM application                              | IAM domain, Foundation, Messaging, local ports              | adapters, database, cache, HTTP, UI                  |
| Messaging domain                             | Foundation, Messaging model                                 | application, Kysely, HTTP, UI                        |
| Messaging application                        | Messaging domain, local ports                               | Kysely, HTTP, UI                                     |
| Audit domain                                 | Audit domain                                                | application, Messaging, Kysely, HTTP, UI             |
| Audit application                            | Audit domain, Foundation, Messaging, local ports            | adapters, Kysely, HTTP, UI                           |
| Notifications domain                         | Foundation, Notifications domain                            | application, Messaging, Kysely, HTTP, UI             |
| Notifications application                    | Notifications domain, Messaging, local ports                | adapters, Kysely, HTTP, UI                           |
| IAM infrastructure                           | public IAM exports, targeted technology                     | private core internals, apps                         |
| Messaging/Audit/Notifications infrastructure | public core exports, targeted technology                    | private internals, apps                              |
| Ordinary API transport                       | application contracts, Fastify, API helpers                 | domain internals, concrete adapters                  |
| OAuth protocol adapter                       | IAM exports and persistence, Fastify, provider              | private context internals, other apps                |
| API, OAuth, Worker and Gateway composition   | public application contracts and concrete adapters          | private source or output of another app              |
| MCP Gateway                                  | MCP resource and execution contract                         | MCP SDK or protocol runtime internals                |
| MCP protocol runtime                         | MCP contracts, private SDK and UI adapter                   | persistence, business execution, other apps          |
| MCP execution contract                       | schema validation                                           | SDK, IAM policy, transport implementations           |
| Web                                          | UI code and HTTP contract; private routing adapter as below | all other direct business and infrastructure imports |

The independently optional [installation-managed interpretation](../technical-designs/TD-AI-ROUTING-002.md) shares only the strict transport contract between Web and API. Its HTTP adapter is owned by API; it never imports the private assessment or extends MCP. The only private assessment import site is [the named feature adapter](../../apps/web/src/features/agent-routing/routing-adapter.ts). It imports the assessment and types from the root of `@nolia/agent-routing`. The routing application and domain do not import the shell, Core contexts, browser or transport. See [ADR-0020](decisions/0020-integrate-private-routing-in-nolia-web.md).

IAM security routes follow the same boundary as other IAM transport. API-specific Node cryptography, mail, archive and Audit access adapters live under `apps/api/src/adapters`. The Notifications recipient bridge lives in the Worker and uses public IAM-owned reads. Shared PostgreSQL preparation, process polling and Audit pseudonymization are selected through package exports.

The OAuth bridge lives in the [OAuth adapters](../../apps/oauth/src/adapters).
For a mutating protocol request, provider persistence and IAM authority share
that request's transaction. The bridge uses the public delegated authorization
contracts. The IAM domain and application **MUST NOT** depend on provider or
transport types. Only OAuth composition selects the issuer adapter. The Gateway
selects the provider-independent `@architecture/iam-persistence-kysely/oauth-credentials`
subpath for local MCP admission. That path uses a transaction-bound IAM reader
and access-token lookup. The Gateway owns the authoritative operation and
permission mapping. MCP tool registration, protocol types and presentation
stay in the isolated runtime's private adapter. The shared execution contract
contains runtime schemas for the exchange and the closed typed outcomes.
The existing `@architecture/mcp-resource` package owns the public
protected-resource descriptor.
The first-party client administration and connected-application routes depend
on `IamApplication`. Web consumes transport projections over HTTP.

## Direct answers

- An entity **MUST NOT** import a use case.
- An entity is defined by business identity and continuity; it **MAY** be
  transient or an aggregate child and therefore does not require a dedicated
  repository.
- A use case **MUST NOT** depend on Redis or Kysely.
- Infrastructure **MUST** depend on the application port it implements.
- A command repository **MUST** receive and save an aggregate root.
- A transaction spanning multiple aggregates **MUST** be controlled through an
  application port, never directly through Kysely in the use case.
- Business types shared by domain and application belong to the domain.
- Generic, truly cross-domain types **MAY** belong to Foundation.
- First-party HTTP DTOs belong to `apps/api`; matching client types belong to
  `apps/web`. Protocol transport stays in `apps/oauth`.
- Business packages **MAY** depend on Foundation, but applications and adapters
  **SHOULD** prefer a closer contract when one exists.

## Exports and imports

External consumers **MUST** use exported subpaths:

```ts
import type { SignIn } from "@architecture/iam/application";
import { EmailValueObject } from "@architecture/iam/domain";
```

They **MUST NOT** import files inside
`packages/contexts/iam/src/application/<capability>/<use-case>`. Within a package,
declared `#...` aliases **SHOULD** replace `../` parent imports. The current
ESLint rule reports parent imports as warnings.

Internal package aliases omit `.js`; relative imports intended for ESM output
generally include `.js`.

## Port compatibility

An implementation **MUST**:

1. depend on the public port;
2. declare `implements Port`;
3. preserve semantics as well as the signature;
4. test important behavior and technical errors;
5. be selected only in the composition root.

Adding a required method, changing parameters, return values, or semantics is a
breaking port change. Every adapter and test double **MUST** change together.
Adding a required contract field, removing a code, or changing its meaning is
also breaking.

## Current enforcement and limitation

Context ESLint presets reject application and technical imports in the domain and concrete database, cache, HTTP, crypto and provider dependencies in application code. The effective workspace presets also reject disallowed imports from the other bounded contexts. Application code may use the public Messaging contracts where the matrix permits them. IAM domain restrictions include its effective `#ports`, `#events` and `#test` aliases. API transport checks include webhook and SHA-256 adapters and relative imports from adapter directories. The SHA-256 adapter uses the public-contract adapter preset. Tests exercise rejected and legitimate imports through the effective configurations.

Package exports and TypeScript enforce public contracts. These targeted static rules do not resolve every possible dependency path or replace review against the complete matrix.

Warning-only ESLint companions flag selected literal IAM, Web, Foundation and adapter imports without replacing existing import checks. The [optional resolved report](../../scripts/spikes/architecture-report/README.md) distinguishes direct signals from indirect paths, missing targets and type-only cycles. Neither adds a rule to the matrix.

For the private-project qualification boundary only, Project owns desired membership and cleanup state; IAM consumes a narrow disposition/export contract. The worker communicates with the internal provider outside SQL transactions. See the [accepted boundary](../technical-designs/TD-AI-WORKSPACE-001.md) and [runtime witness](../development/private-project-qualification.md).
