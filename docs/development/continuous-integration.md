# Continuous integration

The [delivery profile](../project/delivery-pipeline.md) owns branch policy,
permissions and gates. [Testing and verification](testing.md) owns validation
strategy and commands. CI does not establish review acceptance, Work State,
merge authority or Work completion.

Repository CI and the separate external SonarCloud result supply evidence for
the current head and base. Before integrating, verify the applicable independent
reviews, sufficient validation and any prior authority decisions. The
[delivery profile](../project/delivery-pipeline.md#native-work-integration)
defines the native squash path and candidate-specific authority. Record results
in the owning Work or PR.

After a squash merge, use the integrated commit SHA on `main` to find the
`push` runs for repository CI and source-release processing. The pull request
head SHA identifies the pre-merge candidate and can differ from the integrated
commit.

## Entry points and shared validation

The repository has three workflow files. `delivery-automation-validation.yml`
runs CI, `repository-validation.yml` provides shared candidate validation, and
`release.yml` plans, validates and publishes source releases. The
[delivery profile](../project/delivery-pipeline.md#6-planning-model) governs
human-directed Work coordination through native Project and Issue operations.

`delivery-automation-validation.yml` runs on all PRs into `main`, including drafts,
on pushes to `main`, and on manual dispatch. Edits containing only title/body
changes use lightweight metadata validation: no builds, tests, coverage,
Dependency Review or Sonar scan. Open, reopen, synchronize, ready-for-review,
base edits and unknown edits retain full validation, including drafts.
Edited runs cannot displace active or pending full runs. Quality jobs use
separate full/metadata concurrency groups; main runs are not deliberately cancelled.

`repository-validation.yml` is the shared read-only workflow used by CI and release
validation. Its required inputs are `candidate_sha` (a full immutable commit SHA)
and `comparison_base` (a full SHA, or empty to use the candidate's first parent).
The checkout is verified against the input. A missing parent for a root commit
uses the empty tree. PRs supply their base SHA, pushes supply their previous SHA,
and manual/release calls use the first parent. Whitespace is checked over this
explicit range, rather than over an already-clean working tree.

The shared validator starts three independent jobs. The Node 26 quality lane
installs locked dependencies, builds, and runs unchanged ESLint then Prettier
immediately after Build; only on success does it preview the version, check types,
and run the IAM and workspace tests. The parallel Node 26 Docker/installation
lane uses one runner and one Docker engine for all six images, the OAuth/MCP
smokes, the native tooling and the full installation/reconfiguration/restart
rehearsal. Neither lane cancels the other on a style failure. An in-progress
Docker run is intentional; a missing result is not a pass. The independent
Node 24 compatibility lane does not supply coverage for Sonar.

Coverage assembly requires both Node 26 lanes. It verifies the real Vitest
result of each declared test workspace before its temporary execution report is
removed, and accepts precisely the native LCOV from the full tooling lane.
It stages only the exact, digest-checked artifacts for this attempt; output from
the source's serial merger must match byte for byte. The read-only completion
job requires all three lanes and successful assembly/download verification.
These changes target overlap; no hosted speedup is claimed without comparable
measurements.

The immediate LCOV readback uses the upload's ID and archive digest, never its
name as a selector. Its same-run reader can make up to four attempts within
60 seconds: first immediately, then after 1, 2 and 4 seconds only if the
expected ID is temporarily absent from the inventory or the exact-ID download
lookup. A permission failure, conflicting identity, digest mismatch or different
LCOV bytes ends verification. The pinned artifact client's internal blob-transfer
retries are separate and fall under the same deadline. A timed-out reader is
terminated before temporary files are removed. A failed readback produces no
completion stamp.

The separate Node 24 job still builds, checks application, test and root
tooling types, and runs unit tests on the minimum supported version. Its
opt-in integration scenarios remain skipped.

`Quality checks` validates the live PR title using locked commitlint and stdin,
without shell evaluation. It rereads title/head/base/candidate before success;
a changed snapshot fails. Final GitHub squash-message enforcement is out of scope.
The live merge candidate is read from `refs/pull/<number>/merge` through the
Git refs API; REST version `2026-03-10` omits `merge_commit_sha` from PR responses.
Dependency Review fails for high/critical
vulnerabilities in changed dependencies. Its dependency graph prerequisite must
be activated separately; an unavailable service is a failure, not a clean review.

`Quality checks` always executes. Full PR validation requires shared validation,
Dependency Review and the current title to succeed. Metadata runs require the
current title plus original full-run evidence; their skipped expensive jobs are
not evidence. On pushes/manual runs, Dependency Review must be skipped and shared
validation must succeed. Failed routing, failures, cancellations, missing results
and unexpected skips fail the gate. Sonar is excluded from this aggregate result.
The separate external `SonarCloud Code Analysis` check is nevertheless required
for merge into `main`, under the strict policy owned by the
[delivery profile](../project/delivery-pipeline.md#required-checks-on-main).

The release workflow independently selects an immutable source SHA, calls the
same validation, then generates source assets and invokes its isolated trusted
publisher. All three validation lanes and coverage assembly must succeed in this attempt. Revalidation is deliberate:
recovery can select a different SHA from the triggering commit. No cross-run
reuse is added to releases. See [releases](releases.md).

## Metadata evidence and recovery

The [technical design](pull-request-validation-design.md) defines identity and
trust boundaries. Run-name markers are discovery hints, never proof. Run APIs
are not assumed to reveal effective workflow_call inputs. Before candidate
installation, each reusable PR job records actual inputs, verified checkout,
PR/repository/head/base/candidate, workflow ref/SHA and run/attempt/job in a small
immutable identity artifact. Every producer verifies the immutable candidate's tree and ordered parents.
All three producer jobs configure the pinned Node runtime with automatic package-manager
caching disabled before recording and publishing identity. Native TypeScript
identity generation requires no installed packages; pnpm setup and candidate
dependency installation follow identity publication.

The resolver requires the newest full PR run's latest attempt to succeed, with
the expected immutable workflow/reusable revision, all three independent lanes, coverage assembly, completion, the selected full route,
Dependency Review and Quality checks. It verifies provider and check-suite
association, then downloads the exact source run/attempt's identity artifacts.
Archive digests and JSON identities must match. Contents are never executed.
Truncation, ambiguity, missing data and API errors fail closed. Older green runs
cannot override newer unsuccessful full runs. Metadata runs cannot become new
sources of evidence.
Newer runs with a metadata discovery name must also expose a successful router's
exact selected-route step. An edit with an unknown field can execute full
validation despite that name; its pending, failed or cancelled result must not
be ignored. Missing route proof fails closed.

All three pre-install identities and the completion receipt request seven days
of retention. The latter ties artifact IDs/digests, both source-pack inventories,
merged LCOV and type-context digests to the exact candidate, control revision,
tree, parents, run and attempt. Bulk packs, type context and LCOV last one day:
metadata proof can outlive that bulk data but never the original receipts. Evidence older than seven days or
actually expired/deleted is rejected. Actual platform retention may shorten this
window. Metadata runs never extend source evidence lifetime. Older runs without
manifests and partial attempts without matching identities are ineligible.
Missing proof fails without automatically starting expensive recovery. A full
run still in progress is not proof; allow it to finish and repeat lightweight
verification if necessary.

For recovery, use **Re-run all jobs** on an original full **pull_request** run
only when its original candidate/base still match the PR. Otherwise request a
new full PR run by reopening the PR, or synchronizing after updating the branch.
Do not mix artifacts from different attempts. Reruns retain their original
SHA/ref and cannot refresh an obsolete base. Verify both required PR checks.
A **workflow_dispatch** on main or the PR head is not guaranteed to satisfy PR
required checks; see [GitHub's event eligibility rules](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks).
GitHub can regenerate the merge ref after a reopen event captures its SHA. If
that run fails candidate freshness, synchronize the PR branch to obtain a fresh
candidate-bound full run; reopening or rerunning an obsolete SHA is insufficient.

Real concurrency acceptance must start full validation, make the title invalid,
observe lightweight Quality checks failing, then let full validation finish.
Its final Quality checks must also fail and GitHub must retain the required-check
block. Record run/check IDs, attempts, title snapshots, timestamps and the actual
PR check state. Also verify title correction and full recovery. Mocks alone do
not establish native GitHub result selection; do not merge or weaken checks to
perform this verification.

## Tests and coverage

`pnpm ci:test` discovers test workspaces and requires each to declare
`test:coverage`. It removes old generated coverage, executes every workspace and
collects machine-readable Vitest execution reports. Missing reports, zero tests
and unsuccessful commands fail validation. The console/GitHub summary lists each
workspace and its result; GitHub test annotations remain enabled.

`pnpm ci:test:integration` runs that same suite against the dedicated
`compose.iam-test.yml` services. Startup failure prevents test execution; cleanup
runs after startup/test failure, and cleanup failure also fails a successful run.
The child test environment uses `TZ=UTC`, matching the hosted Linux runner.
Only disposable localhost endpoints are supplied. No application volume or
production credential is used.

Root executable tooling and its tests are TypeScript under `scripts/`, executed
by native Node type stripping without a runtime transpiler. The root
`pnpm typecheck:scripts` checks both using `tsconfig.scripts.json` and is included
in `pnpm typecheck`. ESLint and Prettier also cover these files. Configuration
and generated application JavaScript files are outside this migration.

`pnpm ci:test:tooling` runs the native Node tests and enables Node's built-in
V8 coverage with spec and LCOV reporters. It writes `coverage/scripts/lcov.info`
with repository-relative source paths. Tests of spawned CLI processes remain
instrumented. The primary job runs this collection before LCOV merging; the Node
24 job also exercises it for runtime compatibility but does not export a second
coverage artifact. No coverage-conversion dependency or separate analysis
pipeline is introduced.

The LCOV merger requires a nonempty valid report from every expected test
workspace and the native report containing all declared CI scripts, converts
source paths to repository-relative paths and rejects missing or escaping sources. The resulting artifact is uploaded, downloaded and compared
in the same run even when Sonar is unavailable. The tests cover the
runner, real command exit/launch failures, service lifecycle, CLI cleanup,
required-check acceptance, missing native/workspace reports and invalid LCOV
records/counters. Native coverage is merged using its repository source root;
Vitest reports retain their workspace roots and counters. Missing expected script
sources, duplicate sources or incomplete declared line counts fail collection.

Primary validation builds and checks the images for API, OAuth, Worker, Web,
MCP Gateway and MCP. The API image contents and dependency closure exclude
`oidc-provider` and the MCP SDK.
The OAuth image contains the pinned provider and the focused issuer runtime.
The Gateway image has the PostgreSQL client and lacks the MCP SDK. The
protocol image has the pinned SDK and bundled App with no PostgreSQL client,
issuer, Redis or privileged persistence packages.
It also runs the [coordinated OAuth and MCP runtime suite](testing.md#coordinated-oauth-and-mcp-runtimes)
against HTTPS ingress and the services using disposable configuration.

Use this order for local coverage validation:

```bash
pnpm build
pnpm ci:test:integration
pnpm ci:test:tooling
node scripts/merge-coverage.ts
```

Required native sources are declared by `CI_SOURCES` in
`scripts/merge-coverage.ts`, including the metadata evidence resolver.
`scripts/quality-gate.test.ts` is explicitly included in `ci:test:tooling`,
executed in both the Docker/installation and Node 24 compatibility jobs.
Local V8 percentages describe the executed test suite; Sonar's new-code coverage
is a separate server-side measure over the PR diff and its coverable conditions.
A successful local report does not prove its remote import or Quality Gate.

## Informational Chromium pilot

The `Browser E2E Chromium (informational)` job runs only on the full
validation route, including draft PRs, in the existing Repository CI
workflow. It verifies the immutable checkout used by the workflow (the
GitHub merge candidate for a PR), installs frozen dependencies and uses
the Playwright-pinned Chromium headless shell. A disposable hosted Linux
VM runs the existing isolated fixture as non-root, with local Docker,
sandboxed Chromium and no CI secrets. The `ubuntu-22.04` pilot runner is
selected for sandbox compatibility without changing host protections; any
replacement must preserve the fixture and sandbox checks.

Tolerance is applied to the browser job, not its steps; its journey
step still returns the real result and the job still shows a failure. A pilot
failure alone does not invalidate a full workflow for metadata evidence
reuse. The strict evidence resolver, `Quality checks`, Sonar and release
validation are unchanged. A green workflow, an unavailable fixture or a
skipped job is not browser pass evidence. Metadata-only events do not run
the pilot. The pilot retains only minimized scenario summaries, fixed
failure categories, timing and candidate/run identity, not browser traces
or raw fixture output.

Collect three independent clean runs for the same #225 candidate as
specified by [TD-E2E-001 §6](../technical-designs/TD-E2E-001.md#6-ci-pilot-and-evidence-boundaries).
Record the run, attempt and job for each fresh execution. An isolated browser
job rerun can provide journey evidence, but it does not refresh the original
full PR run's metadata evidence; finish with a complete original PR run
attempt on the same candidate. Firefox/WebKit results are optional and must
not be inferred from Chromium. See the [fixture guide](../../tests/e2e/README.md)
for local prerequisites and evidence limits.

## SonarQube Cloud: informational job and required external check

`SonarQube Cloud analysis` is a separate read-only Actions job with
`continue-on-error: true`. It imports the assembled coverage and primary type context by exact artifact ID from the same
workflow run, waits for the remote Quality Gate and reports scan/gate errors
through warnings and a job summary. Transfer or scanner failures stay visible.
Neither the `Quality checks` aggregate nor the source-release publisher depends
on this job.

`SonarCloud Code Analysis` is the check published by the SonarQube Cloud
integration. It is required for merging into `main`, independently of the
informational Actions job. The [delivery profile](../project/delivery-pipeline.md#required-checks-on-main)
owns the exact check/provider identities and strict merge policy. An Actions run
can succeed while the external Sonar check blocks merge. The job summary's
statement about repository validation/source publication describes those workflow
boundaries; it does not waive the required external merge check.

When analysis does not succeed:

- A completed analysis with a failed Quality Gate requires examination of the
  dashboard conditions and affected sources, correction of the underlying issue,
  and fresh analysis of the current candidate. Keep the configured quality
  thresholds; a tolerated Actions failure does not turn the external result green.
- Missing configuration, a non-HTTPS endpoint, coverage-transfer failure,
  authentication/scanner errors or a service outage may prevent an external
  result. Inspect the warnings, job summary, artifact and scanner logs, then
  restore the approved configuration or service and rerun the eligible analysis.
  An absent/pending/cancelled result is not successful validation or permission
  to merge. A scanner timeout/error and the server-side Quality Gate are distinct:
  verify the actual external check for the current candidate.
- After a candidate/base change, confirm current results for both required checks
  under strict verification. A successful local scan or an older PR analysis is
  insufficient. Configuration and analysis-path changes need their own applicable
  authorization; do not bypass the required check to recover mergeability.

Fork PRs and PRs authored by `dependabot[bot]` never enter the secret-bearing job,
including when another actor reruns them. They currently have no analysis path
compatible with the required external Sonar check, so these PRs cannot satisfy
the merge policy through the existing CI. Rerunning as a maintainer does not
remove the exclusion. Surface the blocker for a separately accepted and activated
solution; do not pass secrets to untrusted candidates or switch to a privileged
trigger. Non-main manual dispatches also skip analysis.
The scan job does not install dependencies or run candidate lifecycle scripts.
It imports dependency directories and workspace build outputs prepared by the
primary validation job in the same workflow run. The compressed type-context
artifact preserves pnpm's relative dependency links. Its input paths are limited to
dependency and workspace `dist` directories; repository-root configuration and
environment files are outside that input set. Importing it does not execute its contents.
This supplies dependency types and public workspace declarations for accurate
TypeScript inference, including Promise forwarding. Missing declarations or broken
dependency links fail analysis preparation rather than silently reducing type
information. The analysis credential remains scoped to configuration checking and
the scanner step, never to the job that installs or builds candidate code.
No `pull_request_target`, privileged `workflow_run` or inherited secret set is used.

Provision/configure separately:

| Setting              | Kind                | Intended value                        |
| -------------------- | ------------------- | ------------------------------------- |
| `SONAR_PROJECT_KEY`  | Repository variable | `Oxelio_architecture-web`             |
| `SONAR_ORGANIZATION` | Repository variable | `oxelio`                              |
| `SONAR_HOST_URL`     | Repository variable | `https://sonarcloud.io`               |
| `SONAR_TOKEN`        | Repository secret   | Analysis token scoped to this project |

Missing configuration or a non-HTTPS endpoint produces a visible warning/skip.
Never log or commit token values. Before enabling CI analysis, deactivate the
project's automatic analysis: the two modes cannot run concurrently. Confirm the
subscription supports the intended PR analysis and verify LCOV source resolution
in a configured run. The existence of a token name or a green automatic-analysis
check proves neither CI activation nor coverage import. See the official
[CI integration guidance](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/ci-based-analysis/overview-of-integrated-cis)
and [JavaScript/TypeScript coverage guide](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/test-coverage/javascript-typescript-test-coverage).

## Reference and platform activation

The reference was [Forge Publish at fc109e0](https://github.com/Oxelio/forge-publish/tree/fc109e0bb7734d59c445f811de02f99e5adbc17e),
including its CI, integration, compatibility, Sonar and release workflows. Reused
practices are locked tooling, pinned actions, read-only validation, dependency
review, supported-runtime checks, real isolated services and same-run coverage.
Architecture Web keeps the Actions Sonar job informational while requiring the
external Sonar check for merge under the delivery policy. Python tooling,
Forgejo/PyPI publication, Windows matrices and Python distribution
SBOM/attestation contracts are not copied into this source-release project.
No arbitrary global coverage threshold is introduced.

The maintainer-activated required checks and strict `main` policy are recorded
in the [delivery profile](../project/delivery-pipeline.md#required-checks-on-main).
`Quality checks` is the GitHub Actions aggregate (App `15368`).
`SonarCloud Code Analysis` is the external result (App `12526`).
Dependency graph availability, analysis credentials/configuration and actual
check publication must still be diagnosed when unavailable. Changes to
protections, secrets, merge settings or analysis paths require their own applicable
authorization. Activation of these checks does not approve other governance
decisions or establish Work State.

The [advisory architecture report](../../scripts/spikes/architecture-report/README.md) is opt-in. The validation and release workflows do not install it or consume its findings as required evidence.
