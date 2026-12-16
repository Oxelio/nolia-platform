# Technical Design — Installation configuration and development operations

**Identifier:** TD-INFRA-CONFIG-001

**Artifact status:** Prepared target; candidate verification outstanding

**Content status:** Target design, not effective Current Truth

**Document type:** Technical Design

**Domain:** Infrastructure composition / development operations

**Work:** [#313](https://github.com/Oxelio/nolia-platform/issues/313)

**Baseline:** `f520fef6c6afdd4b9d7aec5976ff5a123917a0ed`

**Adopted Method:** `703051af50189a70399d82c82ca0f2b17c35f998`

## 1. Scope and authority

Implement accepted [ADR-0018](../architecture/decisions/0018-installation-configuration.md)
D1/D2. Preserve [current architecture](../architecture/overview.md),
[dependency rules](../architecture/dependency-rules.md), [ADR-0017](../architecture/decisions/0017-single-web-ingress-and-private-access.md),
[TD-WEB-INGRESS-001](TD-WEB-INGRESS-001.md),
[TD-OAUTH-001](TD-OAUTH-001.md), [TD-MCP-RUNTIME-001](TD-MCP-RUNTIME-001.md)
and [TD-WORKER-001](TD-WORKER-001.md), including approved
[delegated authorization](../specifications/SF-DELEGATED-AUTHORIZATION-001.md)
and [MCP](../specifications/SF-MCP-001.md). Resolve project owners through the
[Method Profile](../project/project-method-profile.md). No new functional
behavior, business configuration model, production automation, runtime trust
boundary, artifact qualification, live tunnel mutation or real-account MCP
activation. Work #225, #302, #309 and #311 retain their scopes.

## 2. Configuration authority and projections

Use a small repository TypeScript/Node tool with the existing Node/pnpm
toolchain, shell-free subprocess arguments and testable pure resolution.
Prefer built-in libraries and existing tooling conventions; no new workspace,
daemon, generalized framework or Python runtime without a concrete need.

Use a protected installation directory excluded from Git, Docker build
contexts, coverage artifacts and ordinary release packaging. A local
installation has explicit, versioned operator settings and protected
persistent secret/identity records. Derived files are replaceable outputs.
Choose a simple data format and layout; separate public settings from restricted
material and separate runtime outputs. No source-controlled real secrets.
Resolve a specific installation directory and Docker context/project before
any mutation. Record the applied configuration generation and source/image
identity without exposing secret values. Reject unsupported formats,
unknown managed settings, partial generations and contradictory inputs.
Stage complete projections privately and atomically publish a coherent
generation; serialize concurrent mutating commands per installation. A crash
must be recoverable without regenerating keys or mixing generations.

| Input family / owner                                                  | Projection and constraints                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operator: execution mode, local HTTPS port, approved private hostname | One canonical origin; Web, API, OAuth and enabled resource consumers. Use HTTPS localhost and omit :443; private hostname implies HTTPS 443 and no published Web port. No independent origin override.                                                                    |
| Operator: dependency host ports, project identity                     | Compose loopback bindings; native PostgreSQL, Redis and Mailpit endpoints use the same host ports. Compose runtime endpoints use service DNS and container ports.                                                                                                         |
| Composition: fixed IPAM, listeners and peer identities                | Retain Compose networks, exact trusted Web addresses, isolated exchange bridge, private listeners and fixed authenticated peer mapping. If operator needs subnet/address overrides, validate jointly and derive corresponding JSON. No widened trust or host publication. |
| Operator: enabled issuer/MCP and Worker providers                     | Default issuer and MCP disabled. Issuer-only retained; MCP requires issuer and matching resource in API/OAuth/Gateway, issuer in Protocol. Preserve explicit Worker channel selection, required webhook settings and SMTP behavior.                                       |
| Persistent database identity                                          | Keep database/role names and five independent credentials (owner plus four restricted runtime logins). Owner and four credentials only in preparation; owner in PostgreSQL; each runtime only its own login. Protocol and Web have no DB identity.                        |
| Persistent API encryption                                             | API alone receives the same encryption key in either execution path. Preserve existing ciphertext.                                                                                                                                                                        |
| Persistent issuer identity                                            | OAuth alone receives private artifact, binding, cookie and ES256 signing key rings; OAuth and Gateway receive access-token ring. API gets issuer/resource declarations only. Use existing key formats and independence checks.                                            |
| Workload trust                                                        | Separate read-only directories per Gateway and Protocol, distinct leaf/key, correct identity SAN and valid common workload CA. Caddy CA and workload CA remain separate; no CA signing key in workloads.                                                                  |
| Connector token                                                       | Connector only, use existing token-file secret delivery and dedicated network. No token in arguments/logs or ordinary runtime projection.                                                                                                                                 |
| Synthetic test fixture inputs                                         | Retain independent disposable projects and values. Never import installation secrets.                                                                                                                                                                                     |

Operator precedence: explicit permitted settings changes are validated against
persisted settings and identity, then persisted; defaults apply only to new
installation or explicitly introduced non-identity fields with defined
migration. No silent override from ambient shell, root dotenv, application
dotenv or Compose control variables. Reject conflicting managed values, even
on Windows case-insensitive environment keys. Generated outputs have no
authoring precedence. Native debug processes use the projected per-runtime
environment with controlled entrypoint/IDE loading; retire duplicate manual
setup and prevent ambient values or stale .env from overriding managed
settings in the supported path. Keep direct runtime-owned configuration
interfaces for isolated tests and explicitly managed deployment.

Retain base Compose, the MCP profile and private overlay. Use explicit
project, file set and interpolation file; keep interpolation to non-secret
topology parameters and protected runtime-specific file inputs. Prefer
per-service raw env files (Compose >= 2.30) for exact values, including JSON
and dollar characters; omit disabled settings rather than passing empty
strings where parsers distinguish them. Ensure missing required inputs fail
rather than defaulting to predictable secrets. Keep fixed runtime contracts
and independent validation, including Web start script. Validate the merged
model without printing it; do not dump Compose config, inspect responses,
environment values or raw parser errors. Raw env files and native env files
have distinct serialization rules; test round trips. Reject unsupported
multiline/control characters rather than corrupting credentials. Docker
administrators can inspect container environments; this is a trusted local
operator boundary, not a secret manager.

Preflight capabilities: Node as pinned in the repository; Docker Compose

> = 2.30 for raw env files, Linux containers/Engine >= 28 for isolated bridge
> mode and loopback publication constraints. Use actual candidate capability
> checks and fail if required features are unavailable. See
> [Compose interpolation](https://docs.docker.com/reference/compose-file/interpolation/),
> [service env files](https://docs.docker.com/compose/how-tos/environment-variables/set-environment-variables/),
> [Engine 28 release notes](https://docs.docker.com/engine/release-notes/28/).
> Protect directories/files with owner-only POSIX permissions or verified
> restricted Windows ACLs, reject unsafe links/paths and avoid exposing values
> in subprocess command lines, stdout, stderr or telemetry.

## 3. Supported operating paths

| Path                  | Contract                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local full stack      | Web HTTPS through Caddy, API, OAuth process (issuer disabled by default), Worker, dependencies and successful preparation.                                                                                                                                                                                                                                                                         |
| Dependencies / native | Target PostgreSQL, Redis, Mailpit. Prepare database once using matching source candidate and the separate preparation projection. Stop corresponding container runtime before native launch. Native processes retain local-only debug semantics, not an alternative production ingress. Vite/native browser integration is not a new supported HTTPS route; use full Compose for browser journeys. |
| Issuer enabled        | Explicit enablement and complete stable issuer credentials; no MCP services/resource if disabled.                                                                                                                                                                                                                                                                                                  |
| MCP enabled           | Opt-in profile and matching issuer/resource plus valid distinct workload credentials. Native Gateway/Protocol executables remain isolated development/test paths; no new hybrid trust topology.                                                                                                                                                                                                    |
| Private full stack    | Existing authorized private overlay, dedicated tunnel network, no host Web publication or Swagger, matching canonical hostname/origin, TLS validation, existing approved token and artifact constraints. MCP may be configured but hosted client/real-account qualification remains separate.                                                                                                      |

The supported tool may expose init, prepare/diagnose and up operations;
exact syntax and ergonomic aliases are local choices. Repeated up uses the
same configuration and stable identities. Explicit feature initialization
for a never-enabled issuer may create its independent persistent rings and
ES256 key (cryptographic randomness, stable key ID); previously configured
or uncertain issuer state must not generate replacements. For MCP, require
a separately staged verified pair of workload leaf credentials and trust
material, using the existing controlled signing procedure; report missing,
wrong-identity or expiring material. Do not silently mint a replacement CA
or install trust. Preserve certificate enrollment and verification.

Native Compose status/logs/stop and targeted start of already-created
runtime/dependency containers of the same prepared, unchanged installation
remain available to a Docker-only host. Exclude the one-shot migrate service
from a routine restart; check readiness after resuming. Document exact project,
files, profiles and clean interpolation environment. The original local
prepared bundle can be used without Node during ordinary operation.
Initialization, reconfiguration, rebuild/update or any operation
that invokes preparation must first pass managed validation on the target
Docker context. For remote contexts, verify target-host paths and file
access separately; local path existence is not remote mount evidence.
The tool may run from a separate operator workstation only where it can
establish these prerequisites, otherwise use managed preparation on the host.
Raw privileged Docker commands are not a bypass-proof security boundary;
do not advertise unvalidated direct up as a safe alternative. Do not create a
wrapper for every Docker command.

## 4. Installation lifecycle and failure handling

**New only (breaking change):** The
[maintainer decision](https://github.com/Oxelio/nolia-platform/issues/313#issuecomment-7776673138)
supersedes conversion of unmanaged installations in the original Task criteria.
No legacy importer, migration aid or reset. Keep the current schema migrations.
Before initialization, inspect project containers, networks and volumes plus
all requested volume names. On conflict, leave existing state untouched and
require a distinct project, storage and directory. Persist a pending identity
and independent credentials; retries before creation retain them.

**One local authority:** Bind the identity to the original canonical directory
and filesystem identity. Reject copied, moved and old-format authorities.
Use the same directory lock and `applied.json` across configuration generations.
An absent journal allows automatic preparation only before any creation attempt
with pristine pending state and no matching resources. Recheck inventory under
the Engine reservation before creation on every initial preparation path.
Record creation intent before Compose create. Before starting dependencies,
bind the Engine ID and existing Compose volume metadata to the protected
identity. A crash without that binding must not admit unknown storage, even
with matching labels. No retained Docker witness, database marker or forced
database recreation. This assumes one trusted local operator, stable storage
and no concurrent out-of-band Docker or filesystem mutation; metadata is not
a tamper-proof resource identifier.

Invalidate prior admission before preparation, even on a same-generation retry.
Only a verified successful preparation admits the corresponding mode and
source. Native dependencies commit their own configuration without starting
Web; a recorded stopped runtime projection may survive a native A → B → A
transition but never admits a running stale service or a Compose restart.
A missing journal after creation requires explicit recovery.

**Ordinary restart/update:** Reconcile target Docker context, project labels,
volume names and stored identity; refuse missing expected persistent volumes,
foreign resources and mismatched persistent configuration before preparation.
Expected recreation of stopped/removed containers and networks is distinct
from recreation of persistent storage. For a stopped database, start only the
verified existing dependency against its existing storage before read-only
credential checks; do not run the migration service to discover identity.
Use unchanged credential/key material and validate existing DB logins
before role reconciliation. Preserve source-candidate alignment across all
six images and one-shot API preparation image. Start/wait dependencies,
serialize preparation, check its exit status and only then start affected
runtime set. Do not run migration concurrently with native or Compose
preparation; quiesce affected runtimes for update according to
[backend operations](../development/backend-runtime-operations.md).
Do not conflate ordinary restart with migration. Use bounded checks and
nonzero exit on failure. Compose running/healthy status does not establish
end-to-end application readiness: check applicable runtime startup
prerequisites and actual HTTPS/peer readiness where supported, with normal
trust and the existing Worker heartbeat/progress semantics. Where no
trust has been enrolled, report the verified scope and required explicit
CA verification/enrollment step, not a false end-to-end success.

**Mode changes:** Reject incompatible port/origin, project, credential,
provider or exposure changes until the explicit appropriate reconfiguration
or cutover path is selected. Never leave an old connector or MCP workload
silently active after a mode change; identify running services and stop/drain
as required by the owning operational procedure. First-time feature opt-in
does not authorize issuer replacement, real-account exposure or live
Cloudflare qualification. Preserve approved private artifact and policy
constraints. Token handling follows existing token-file delivery
([cloudflared reference](https://developers.cloudflare.com/tunnel/reference/run-parameters/)).
Do not automatically edit routes, trust stores or remote policies.

**Stop/recovery:** Non-destructive stop or down without volume removal.
Never remove unknown or persistent resources automatically. Surface a
failed preparation, interrupted apply, incompatible version, missing
secret or ambiguous recovery as a redacted actionable diagnostic.
No automatic snapshot restore after new writes; existing rollback/repair
forward policy remains authoritative. Retire redundant legacy authoring paths;
there is no old-format reader.

## 5. Execution boundaries and evidence

Sequence configuration/identity foundation, composition and operational
integration, then compatibility and evidence. Keep existing test Compose
files and isolated fixtures (IAM, manual OAuth, O2 Mailpit); only adjust
affected consumers. Use existing scripts, Node tests and repository
[testing policy](../development/testing.md), not a new validation framework.

| Boundary             | Required candidate evidence                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resolver/projections | Table-driven defaults, custom/443 port, private origin, native vs container endpoints, disabled/issuer/MCP combinations, malformed/conflicting inputs, shell/env precedence including Windows case, exact JSON and special-character serialization, required inputs and safe redacted failures.                                                                                                                                     |
| Persistent identity  | Fresh explicit initialization, repeat and interrupted initialization, missing/partial secrets, existing resources with no manifest, wrong project/context/volume/credential, interrupted projection; no writes or role reconciliation on failed preflight. Verify isolated fresh creation, unchanged credentials and MFA decryptability on managed data, issuer/key/resource and CA preservation, restart and non-destructive stop. |
| Composition          | Actual merged config for supported modes, no unexpected ports or networks, service-specific secret inventory (redacted), disabled workloads absent/stopped, preparation failure blocks dependent startup, one coherent candidate and isolated fixtures.                                                                                                                                                                             |
| Runtime              | Disposable full-stack HTTPS and native debug path with custom ports; retained OAuth/MCP smoke with authenticated workload pair, restricted role and network isolation; synthetic private overlay with normal TLS and no live connector/token. Use existing ingress tests and smoke evidence where applicable.                                                                                                                       |
| Operations/security  | Windows/Linux tooling and protected-file behavior, command failure/timeout, no secrets in output or artifacts, migration/update rehearsal on populated disposable state, documented direct Compose routine operations. Review security, migration, compatibility and operational risks independently.                                                                                                                               |

For [#319](https://github.com/Oxelio/nolia-platform/issues/319), verify
fresh-only authority and refusal of a copied directory. For
[#320](https://github.com/Oxelio/nolia-platform/issues/320), verify collisions
after init, interrupted creation, missing or failed journals and native
A → B → A without Web startup. For [#321](https://github.com/Oxelio/nolia-platform/issues/321),
rehearse refusal of a second installer and preservation after ordinary restart
on the new, populated disposable installation instead of legacy conversion.

Keep evidence bound to the exact candidate. Allocate runtime and migration
rehearsal to implementation/validation, not a duplicate preliminary spike.
Do not infer production qualification from synthetic success. Actual operator
installation inventory, backup, token/route qualification and cutover remain
separate operator responsibilities. Synchronize current-state owners only
with integration of the effective implementation; the prepared branch does
not change main. Independent code, architecture, applicable functional
compliance and security/operational review plus candidate validation remain
required before integration.
