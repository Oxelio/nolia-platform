# Installation configuration

> Candidate implementation of [ADR-0018](../architecture/decisions/0018-installation-configuration.md)
> and [TD-INFRA-CONFIG-001](../technical-designs/TD-INFRA-CONFIG-001.md).
> This branch does not change effective `main` or authorize an operator cutover.

## Prerequisites and authority

Use the repository's Node/pnpm versions, Docker Compose >= 2.30 and a Linux
Engine >= 28. Managed commands verify the selected Docker context and reject
remote endpoints: a local file check cannot establish a remote mount's safety.
Run the tool as a non-root operator on Linux. On Windows, the tool uses the
current user's restricted ACLs and verifies effective access. PowerShell 7 is
used when installed; Windows PowerShell remains the fallback.

Choose a directory below the repository's ignored `.nolia` directory, or give
the full absolute path of a separate local directory. Use explicit file paths
for settings, secrets, backups and snapshots. The tool rejects parent path
components, links and ambiguous Windows path spellings. Keep installation state
out of builds, source releases, coverage uploads and shared storage. The operator
owns the whole directory; each container receives only its runtime projection
or its own credential mount.

Run the CLI from a trusted operator environment. Git, Docker and PowerShell
use fixed installation paths, not a search of the inherited `PATH`. On Windows,
pass trusted non-standard executable locations explicitly on each invocation,
for example:

```powershell
pnpm infra diagnose --dir .nolia/local --git-exe 'D:\Tools\Git\cmd\git.exe' --docker-exe 'D:\Tools\Docker\docker.exe' --powershell-exe 'D:\Tools\PowerShell\pwsh.exe'
```

Only specify the overrides you need. Use absolute local drive paths to the
named executable (PowerShell also accepts `powershell.exe`), without links or
parent components. The operator must verify provenance and restrict write
access to these executables and their parent directories. The tool checks
path shape and file type, not publisher signatures.

`authority.json` selects one protected `authorities/<id>` bundle containing
`settings.json`, `secrets.json` and `identity.json`. Settings and secrets are
inputs. Identity records bind them to the project, context and volumes and track
initialization, applied configuration and CA preservation. New configuration
bundles are staged before the authority pointer changes. A failed/interrupted
write does not publish partially changed inputs.

`generations/<id>` holds verified per-service raw Compose env files and native
JSON environments. `current.json` identifies a complete projection. A separate
`launch/<id>/compose.env` contains non-secret topology inputs and paths.
These are outputs; edit requested settings in a protected separate file and use
`reconfigure`. Editing projections, losing an expected volume or removing a
persistent secret causes refusal rather than defaulting or regenerating it.

The [configuration source](../../scripts/installation-config.ts) defines the
versioned fields. Public settings include project/context, exact volume and
database identities, ports, jointly validated `/28` networks, enabled features,
private hostname and per-runtime mail destinations. Restricted inputs contain
the five distinct database passwords, API encryption key, separate API/Worker
SMTP credentials, selected webhooks, issuer rings/private JWKS and optional
connector token. Runtime parsers remain independent owners of their contracts.
The built-in private IP ranges are local Compose defaults. The tool checks
them against the selected Docker context and requires explicit joint subnet and
peer-address settings if an existing network overlaps them.

## Fresh local installation

**Breaking change:** this installer starts new projects only. There is no
import, upgrade or reset of an older database, volume or installation
directory. The normal schema migrations still initialize a new database.
Choose one permanent, protected local directory per installation. Its canonical
path and filesystem identity bind the authority and its sole `applied.json`;
moving or copying that directory does not transfer control. Use the same
operator, filesystem, directory and local Engine on subsequent runs.

From a clean source candidate and a shell without managed environment overrides:

```sh
pnpm install --frozen-lockfile
pnpm infra init --dir .nolia/local --project nolia-local --context desktop-linux
pnpm infra up --dir .nolia/local --build
pnpm infra diagnose --dir .nolia/local
```

Select the actual local context (`docker context ls`); Linux commonly uses
`default`. Initialization checks existing project-labeled resources and volume
name collisions before saving independent random credentials. The default local
origin is `https://localhost:5173`, with issuer/MCP disabled. No trust store or
Cloudflare account is changed. The configuration is retained across starts.

On a collision, leave all existing resources untouched. For example, choose
a different unused directory and project (which derives three new volume
names) with the actual local context:

```sh
pnpm infra init --dir .nolia/local-fresh --project nolia-local-fresh --context default
```

If other stacks are running, choose unused ports and non-overlapping subnets
in new settings as well. Never point new settings at the old storage.

For non-default initial settings, create a protected JSON input using
`newSettings` from the configuration source, change the relevant fields, then
pass `--settings <file>` to `init`. Do not use fresh defaults to reconstruct an
existing installation. Port 443 derives `https://localhost`; a custom port
derives its canonical suffix. Private mode requires a canonical hostname, port
443 and explicitly supplied protected secrets. It removes host Web publication
and Swagger. Its connector is never automatically activated by managed startup.

Explicit initial `issuer: true` creates independent persistent issuer rings and
an ES256 key. MCP requires issuer enablement and separately staged workload
material under `workloads/gateway` and `workloads/protocol`, each containing only
its own `ca.pem`, `cert.pem` and `key.pem`. Use the
[existing signing procedure](backend-runtime-operations.md#workload-certificate-issuance-and-rotation).
Keep the signing key elsewhere. The Web CA is separate. Each non-CA leaf must
have only its own DNS SAN and must not share a public key with a trust anchor
or the other workload.

The tool rejects conflicting ambient managed variables, including Windows case
variants and Compose controls. Root/application dotenv files have no authoring
precedence in managed operation. Generated native environments bypass the API's
dotenv loader. Values containing control characters are unsupported; raw Compose
env files preserve JSON, dollar signs, quotes, backslashes and spaces exactly.
Do not print merged Compose config or container environments: they contain secrets.

## Startup, update and native debugging

Managed startup checks the actual merged model, persistent resources, effective
credentials and source alignment. All six images share the exact source SHA;
preparation uses that same API image. `--build` builds the coordinated set.
Commit source changes before building. A changed candidate needs `update`, not
an ordinary restart of images from another source.

Only a fresh pending identity with no prior creation, no journal and no matching
Engine resources may prepare automatically on `up`. All initial preparation
paths recheck inventory under the Engine reservation. Before first startup,
the tool records the Engine and the three newly created local volumes by their
existing names, ownership labels and creation metadata. An interruption before
that binding is saved requires explicit inspection, not another claim on the
volumes. If an earlier journal is missing or preparation was interrupted,
inspect the installation and follow the explicit recovery procedure below.

Before preparation, authenticate all existing runtime roles without changing
them. A stopped verified database can be resumed first. Missing or conflicting
secrets/identities block role reconciliation. The managed command quiesces the
runtime set, waits for dependencies, checks preparation's exit status and only
then starts runtimes. Native and managed preparation serialize through an
installation directory lock and an Engine reservation keyed by PostgreSQL
volume. First creation also reserves `nolia-first-creation` across the local
Engine before rechecking project, volume and network availability. Concurrent
first starts must retry after the holder finishes, even for unrelated projects.
Both reservations use never-started, network-isolated containers from the
local candidate API image and release only their own container IDs. A running one-off migration also blocks admission.
Do not run external preparation/migration commands concurrently. Do not
replace, restore or edit storage, the authority or its journal out of band.
The metadata checks detect drift, not tampering by a Docker administrator.

Each provisioned login must authenticate and independently reject a synthetic
negative control. Expect one password denial per checked role per verification pass in database
logs, including the post-migration check of all five logins.
An ambiguous response or unavailable database blocks preparation. Native debug
and administration also require the single running project database, matching
volume, current configuration, active loopback binding and verified credentials.

```sh
pnpm infra update --dir .nolia/local --build
pnpm infra dependencies --dir .nolia/local
pnpm infra native api --dir .nolia/local --build --inspect
# Alternatively: native oauth or native worker
```

Native `--build` compiles the API/OAuth/Worker dependency graph and records the
source and compiled artifact fingerprints. Changed or unstamped output requires
a rebuild. Invoke the build through `pnpm infra` for shell-free Windows/Linux
package-manager execution.

Native operation is isolated debugging on local loopback; use the complete
Compose stack for browser journeys. It is not a native/private or hybrid MCP
ingress mode. The launcher retains the installation lock until the process exits
and uses the per-runtime projected environment. Stop container runtimes before
launching their native equivalents. Restart after rebuilding dependencies.
The optional inspector binds `127.0.0.1:9229`. Independent Gateway/Protocol
executables and synthetic fixtures retain their own direct runtime interfaces.

Full-stack startup checks HTTPS using the intended Caddy root without installing
it on the host. It checks API/issuer/resource routes as applicable, private MCP
peers when enabled, and fresh Worker heartbeat/progress. These checks do not
establish real-account MCP eligibility, provider delivery or private route
qualification. Follow the [CA enrollment procedure](backend-runtime-operations.md#web-certificate-trust)
for browsers. Keep normal certificate, hostname and expiry verification enabled.

## Reconfiguration and feature enrollment

Back up the active configuration and persistent storage first. Stop/drain all
application and connector containers using the active prepared bundle. Keep the
verified database available for read-only credential checks. Prepare a protected
requested settings file, and a requested secrets file only if provider or token
inputs change. The backup input is protected JSON containing the exact active
`settings` and `secrets`; `--snapshot` names the protected recoverable snapshot.
The tool checks presence/protection and configuration agreement; the operator
must separately establish snapshot recoverability and schema compatibility.

```sh
pnpm infra reconfigure --dir .nolia/local --settings <requested-settings.json> \
  --backup <configuration-backup.json> --snapshot <protected-snapshot>
pnpm infra update --dir .nolia/local --build
```

An optional non-secret `desiredAnalyzer` in the requested settings records
which local Ollama model the operator would prefer. For example:
`"desiredAnalyzer": { "kind": "ollama", "model": "kev:4b-q4_K_M" }`.
Use a local model name with an optional tag, not a URL, path or command.
Only the managed `web.env` receives `NOLIA_DESIRED_ANALYZER_KIND` and
`NOLIA_DESIRED_ANALYZER_MODEL`. This does not install a model, expose its
settings to the browser or enable analysis. Omit the preference to remove it.

For a never-configured issuer in an installation initialized by this tool,
explicitly add `--initialize-issuer`; its saved
keys survive later enable/disable operations. MCP additionally requires verified
distinct workload credentials. A previously staged reconfiguration must be
applied or explicitly recovered before another is staged. Stopped containers may
match the recorded previous configuration while the new generation is applied.
A successful `dependencies` completes the native transition without Web
activation. Stopped runtime containers can retain the last Compose projection;
it cannot authorize stale running services, a dependency or Compose restart.
Running stale optional workloads are refused; they are not silently orphaned.

Project, database/role/volume identities, existing encryption keys and issuer
keys cannot be changed through reconfiguration. An origin change with any prior
issuer material requires the separately controlled cutover. Workload/CA and
credential rotation likewise remain explicit controlled operations. No command
edits tunnel routes, Access policy, device trust or a live account.

## Prepared Docker-only operations

`diagnose` reports the exact project, context, source and launch bundle without
credential values. The original prepared installation can perform
ordinary operations without Node. Use a clean operator shell, the same local
context, exact project/file set, unchanged bundle and existing containers/storage.
Do not inherit `NOLIA_*`, `COMPOSE_*`, application/credential or Docker context
overrides. For private/MCP installations include the same private file/profile.
Require `applied.json` with state `prepared`, mode `compose` and the matching
source and generation. Never restart from a failed, interrupted or uncertain
preparation; `current.json` alone is not proof of success.

```sh
docker --context <context> compose --env-file <bundle>/compose.env -p <project> \
  -f docker-compose.yml ps
docker --context <context> compose --env-file <bundle>/compose.env -p <project> \
  -f docker-compose.yml logs --since 5m worker
docker --context <context> compose --env-file <bundle>/compose.env -p <project> \
  -f docker-compose.yml stop api oauth worker web
docker --context <context> compose --env-file <bundle>/compose.env -p <project> \
  -f docker-compose.yml restart --no-deps postgres redis mailpit
```

After the dependencies are healthy, resume the existing runtime containers:

```sh
docker --context <context> compose --env-file <bundle>/compose.env -p <project> \
  -f docker-compose.yml restart --no-deps api oauth worker web
```

Use `restart --no-deps` for these targeted operations. Plain Compose `start`
may traverse the preparation dependency even if `migrate` is not named. Include
`mcp-gateway mcp` for an existing MCP-enabled runtime set. Check runtime/HTTPS/Worker readiness after
resuming. Only trusted, already-created, unchanged installations qualify for
these operations. Reconfiguration, rebuild, update, first startup and anything
invoking preparation require managed validation on the target context. Privileged
raw Docker commands are not a bypass-proof boundary. Never use unvalidated direct
`up` as a replacement for managed preparation.

## Backup, interruption and rollback

Protect configuration backups with the same custody as the live authority.
Preserve PostgreSQL, Redis and Caddy volumes, all authority bundles, active/previous
issuer material, workload credentials and the prior coherent image set. Outputs
can be regenerated from a complete matching authority; missing authority secrets
must be recovered, not regenerated.

`pending-initialization`, `pending-reconfiguration`, an unselected authority or
an installation lock after interruption require explicit inspection. Establish
that no managed/native/preparation process is active before removing a stale
lock. If a stale Engine reservation remains, identify the exact never-started
`nolia-operation-…` container for the PostgreSQL volume (see `operationName`
in [the Docker adapter](../../scripts/installation-docker.ts)) or the shared
`nolia-first-creation` container. Confirm no first creation is running on this
Engine, verify image and ownership, and remove only that container by ID without
force or volume removal. Do not remove an unknown reservation.
Select only a complete verified authority matching the intended operation.
Keep staged keys during recovery. Once resource creation starts, a missing
expected volume is refused even when initialization did not finish. An empty or
missing expected Caddy CA is not an ordinary first run.

Managed preparation replaces prior admission with `preparing` before changing
services, even on the same source and settings. After failure keep affected
runtimes quiescent. Resolve the cause and run a controlled `update` or
`dependencies` to completion. Only a successful preparation restores admission
to the corresponding mode; do not edit the journal to bypass recovery. Roll back only to a
coherent configuration/image/schema combination. Do not automatically restore a
snapshot after new writes. The existing
[repair/rollback policy](backend-runtime-operations.md#progress-and-incident-recovery)
remains authoritative. Stop/down never authorizes volume removal or data reset.
