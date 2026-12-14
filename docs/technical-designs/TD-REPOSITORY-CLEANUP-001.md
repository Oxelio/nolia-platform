# Technical Design — Repository cleanup and validation simplification

**Identifier:** TD-REPOSITORY-CLEANUP-001

**Artifact status:** Proposed

**Content status:** Proposed Target (not effective Current Truth)

**Document type:** Technical Design

**Domain:** Repository tooling / runtime packaging

**Work:** [#305](https://github.com/Oxelio/nolia-platform/issues/305)

**Baseline:** `09043448770c8a96bcc13f3c6e90b8b1feb514f8`

**Adopted Method:** `703051af50189a70399d82c82ca0f2b17c35f998`

## 1. Scope and authorities

Technical Change / Complex. Retire obsolete feasibility implementations and
their exclusive consumers; minimize retained build and runtime artifacts.
Preserve existing behavior, architecture, persisted data, secrets, and
validation policy. No new Functional Specification or ADR is triggered by
this bounded design.

Resolve the [Method Profile](../project/project-method-profile.md),
[architecture principles](../project/architecture-principles.md),
[dependency rules](../architecture/dependency-rules.md),
[package contracts](../architecture/packages.md),
[testing](../development/testing.md), [CI](../development/continuous-integration.md)
and [delivery policy](../project/delivery-pipeline.md).
Preserve [delegated authorization](../specifications/SF-DELEGATED-AUTHORIZATION-001.md)
and [MCP](../specifications/SF-MCP-001.md), including the technical guarantees
in [TD-DELEGATED-AUTHORIZATION-001](TD-DELEGATED-AUTHORIZATION-001.md),
[TD-OAUTH-001](TD-OAUTH-001.md), [TD-MCP-001](TD-MCP-001.md)
and [TD-MCP-RUNTIME-001](TD-MCP-RUNTIME-001.md).
Respect the effective runtime and ingress boundaries from ADR-0015–0017.

The [exploration checkpoint](https://github.com/Oxelio/nolia-platform/issues/305#issuecomment-7716430842)
records the static evidence and limitations. No dedicated exploration spike
is required. The Developer resolves local implementation details and checks
individual consumers before removal.

Exclude the retained Compose/configuration operating-model redesign (#313),
new browser testing infrastructure (#225), mutation testing (#281),
architecture-test expansion (#282), hosted client qualification (#302),
and ingress/connector artifact remediation (#309/#311).
Keep tested Bcrypt and Postmark alternatives, the manual OAuth client,
and active disposable test fixtures. Removal of intentionally supported
alternatives is not established by absence from the selected composition.
No new deployment tooling, generic Docker framework, schema reset, or
legacy compatibility path.

## 2. Retirement of historical implementations

The target removes both historical feasibility trees (23 tracked files at
baseline):

- [Delegated authorization](https://github.com/Oxelio/nolia-platform/tree/09043448770c8a96bcc13f3c6e90b8b1feb514f8/scripts/spikes/delegated-authorization)
- [MCP](https://github.com/Oxelio/nolia-platform/tree/09043448770c8a96bcc13f3c6e90b8b1feb514f8/scripts/spikes/mcp)

Retire their standalone npm manifests, locks, fixtures, launchers, Compose
and instrumentation with their exclusive consumers. Preserve material
assertions on the current owning implementations. Do not copy synthetic
provider internals or test mechanisms that no longer establish a useful
product guarantee.

Complete the historical assertion-to-current-evidence mapping during
execution. Reuse existing product tests and add only distinct missing
assertions, using the existing disposable test infrastructure.

| Boundary             | Focused evidence to resolve before retirement                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| OAuth transaction    | Post-commit response loss and replay; existing pre-commit disconnect/commit failure tests remain.                                           |
| OAuth request        | Incomplete input releases bounded resources under current ingress/request budgets.                                                          |
| Credential lifetime  | Exact current lifetimes, renewal cap, expiry, and grant independence.                                                                       |
| Cookie rings         | Pending interaction acceptance during overlap and refusal after retirement, without unintended credential invalidation.                     |
| Session independence | Access and renewal remain independent of first-party session expiry/sign-out and provider session removal.                                  |
| IAM persistence      | Account-wide grouped facts and real writer/fence ordering; retain existing client-wide fan-out and rollback evidence.                       |
| MCP client and App   | Actual SDK discovery/targeted extension and distinct browser admission, privacy, parity and stale-authority assertions not already covered. |

Compare against current owners, not historical fixture-specific constants.
A revealed functional or structural conflict returns to its owner; do not
silently change behavior or weaken the assertion.

### MCP retirement prerequisite

TD-MCP-001 section 18 requires production-facing evidence and design/validation
owner review before retiring its harness. The proposed retirement is conditional
on that existing requirement, not an override. Establish that outstanding
qualification in [#302](https://github.com/Oxelio/nolia-platform/issues/302)
does not depend on the standalone implementation. Preserve the historical
checklist via an immutable link, all FAIL/NOT RUN observations and existing
activation/compatibility gates. Do not count local tests as hosted qualification
or authorize hosted/real-account exposure.

Obtain and record the scoped design and validation disposition after the
replacement evidence is sufficient, before removing the harness. If it cannot
be established, stop that deletion and escalate to the owning activity;
do not quietly narrow the accepted Work. No unconditional retirement
approval is asserted by this design.

## 3. Coordinated validation cleanup

Remove spike-specific steps, installs, coverage inputs and type-context
references from repository validation and exclusive contracts in the coverage
merger, its tests and delivery automation workflow tests. Trace all remaining
consumers, including release packaging and documentation. Keep retained
workspace/native coverage discovery, missing/malformed report rejection,
source identity checks, coverage artifact roundtrip and candidate identity.
Retain real integration, browser, runtime and image checks; preserve required
Quality checks and the independently required external SonarCloud Code
Analysis result. No threshold, source-exclusion, provider or delivery-policy
change is authorized.

Replace deleted relative links in historical TDs/ADRs with exact immutable
Git references to the original evidence. Update the retention disposition
in its owning TD only after the required review. Synchronize current testing,
CI and operational instructions with the effective implementation, not ahead
of it. Preserve coordinated source archives and their versioning semantics.

## 4. Build context and runtime packaging

Retain separate Dockerfiles and existing runtime identities, networks,
secrets, health/readiness and process boundaries. Use the root build context
and its sensitive-file exclusions. Confirm supported build entrypoints before
retiring redundant API/Web-local ignore files. Exclude unnecessary docs,
generated outputs and engineering artifacts where no build or fixture requires
them; preserve the API builder-stage consumer and required manifests,
sources, locks, assets and migrations.

Minimize the runtime closure, not the source repository. Use a positive
package file allowlist for API comparable to the existing backend applications,
including compiled main and migrate-up and any required runtime metadata/assets.
Inspect transitive workspace packages and preserve actual import/export resolution,
compiled modules, migration discovery, required resources and dependency closure.
Do not globally impose a dist-only rule on packages with justified other files.
Keep source/typecheck workflows and source-release contents valid.

Prefer ordinary nonroot Distroless images over debug variants only where current
supported runtime/diagnostic contracts and validation remain satisfied. Retain
debug variants if justified. Do not change the qualified Caddy/cloudflared
artifacts or expand production eligibility. Verify actual images rather than
assuming manifest or Dockerfile changes establish their contents.

## 5. Additional cleanup

Remove other concrete orphan files/dependencies only after confirming absence
of legitimate consumers (including dynamic imports, package exports, scripts,
build hooks, CI and release tooling). Keep intentional alternatives and active
fixtures. Remove obsolete lock entries and build permissions when their final
consumer disappears. No new permanent scanning tool or broad speculative
refactoring. Route discovered unrelated defects or structural decisions to
their owners.

## 6. Validation and integration

Use the canonical testing commands and disposable fixtures. Record candidate
SHA, command, result, relevant environment and pass/fail/skip evidence.
At minimum, allocate validation by affected boundary:

- Build, application/test typechecks, lint, formatting, docs links, workspace
  tests and native tooling tests; actual CI coverage import and fail-closed
  merger/workflow contracts.
- Real PostgreSQL/Redis IAM/OAuth/Gateway integration and focused replacement
  assertions; relevant MCP SDK/Chromium evidence; coordinated
  `pnpm ci:test:oauth-runtime` and applicable Web ingress regression.
- Actual builds and runtime inventories for affected images: before/after
  size, entrypoints, nonroot execution, required migrations/assets,
  runtime dependency closure and exclusions. Distinguish build context,
  intermediate layers and final image size; no arbitrary reduction threshold.
- Full candidate-bound repository validation, required external Sonar result
  and Quality checks; relevant release tooling evidence. No skipped required
  integration or unexecuted assertion may be reported as a pass.

Preserve protected existing volumes, keys and credentials. Use only disposable
isolated projects and synthetic test data; no global Docker prune or active
deployment changes. No destructive migration is intended. If an artifact
change requires an operational cutover or incompatible data change, stop and
resolve its authority before proceeding.

Separate Code Review, Architecture Review, Functional Compliance Review and
Validation; include security/operational review for affected boundaries.
Historical evidence, local tests and current candidate execution have distinct
evidentiary status. Integrate only after the applicable gates and synchronize
affected current owners before Done.

## 7. Planning inputs

Use one Work integration branch and PR. The Technical Planner should establish
a small number of independently verifiable units:

- Preserve material current-runtime evidence and resolve the MCP retention
  prerequisite.
- Retire both historical suites and coordinate their CI/coverage/dependency
  and documentation cleanup after the required evidence disposition.
- Minimize retained build/runtime artifacts and remove other proven orphan
  artifacts within scope.

Packaging can proceed independently where shared files are coordinated.
These are planning inputs, not Task records or readiness approval. Readiness
must establish sufficient context and a concrete executable plan before
implementation. Scope changes and failed prerequisite dispositions return
to the appropriate owner.
