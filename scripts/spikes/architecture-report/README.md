# Advisory architecture report

Use this report to review a specific change against the [dependency matrix](../../../docs/architecture/dependency-rules.md). It is not a CI check, a new architectural constraint, or a replacement for independent review. The maintainers of that matrix own changes to its interpretation; extend the witnesses whenever a diagnostic changes.

## Run

Use a fresh checkout of the candidate with its **normal root dependencies and library outputs**. Install and build with the repository's [ordinary commands](../../../docs/development/testing.md#root-commands) first. Do not copy `dist` between revisions. The report does not run the root installer or build, and the repository does not run or install the report.

The report uses system Git at `/usr/bin/git` or `/bin/git` on Unix, or Git for Windows under `C:/Program Files/Git/{cmd,bin}/git.exe`. It does not search the caller's `PATH` for Git.

With the **preinstalled native pnpm 12.21.0 executable** on PATH and Node `^24.15.0 || ^26.8.1`, run this one command from the repository root:

```sh
node scripts/spikes/architecture-report/run.mjs
```

The command installs **only this directory's** frozen lock with `--ignore-workspace --ignore-scripts --pm-on-fail=error`, checks that dependency-cruiser and the TypeScript it resolves are inside this installation, and prints JSON to stdout. Installer diagnostics go to stderr. No dlx, bootstrap, root devDependency, workspace link, or implicit fallback to another package manager. The native executable is required on Windows too; a Corepack or npm shell shim does not qualify. Use `--offline` to replay with a previously populated pnpm content **and metadata** cache. Use `--exports-only` for the same built-in Node inventory without pnpm or the analyzer.

## Read the evidence

- `candidate` is the Git HEAD only for a clean checkout. `dirty: true` means the output describes local files, not that commit. The report records the tool lock digest, Node and tool versions, every expected workspace/source count, and counts and SHA-256 digests of the observed JavaScript and declarations in each library. The hashes identify the bytes, **not** which checkout built them. Use a fresh candidate build for that attribution.
- The **source** view starts at tracked JS/TS/TSX under every product workspace's `src`, including colocated tests, and follows resolvable local imports/re-exports, `#` aliases and workspace contracts using the `types/import/node/default` conditions. Public imports can therefore resolve to built declarations. Sources reached from another directory can appear as dependencies without being starting roots. The **emitted** view starts at built JavaScript in the libraries' `dist` directories, with runtime conditions and no declarations as starting points. It does **not** qualify bundled applications, arbitrary loader behavior or executed call paths. Neither view traverses external `node_modules`. Workspace tooling is not product source.
- `matchedLiterals`, `unrepresented`, and `unsupported` compare the graph with a separate TypeScript syntax walk over each view's expected inputs. `unrepresented` means an import/export literal wasn't recorded by the analyzer; `missing` means it was recorded but its target couldn't be resolved. Computed expressions have a file/line, **not** an invented destination. Dynamic loaders, generated code, arbitrary package conditions, build-time transformations and all non-ESM idioms are not exhaustively modeled.
- `direct` describes selected canonical boundary signals and production-to-test edges, **not** a complete implementation of the matrix. Missing imports from tests are marked separately. `cycles` distinguishes explicit type-only from value and mixed/declaration paths. Value **source** edges do not prove an execution cycle. `indirect` shows representative concrete multi-edge paths with each edge kind; it does not forbid indirect reachability. Shortest discovered paths are sampled by workspace pair, not enumerated exhaustively.
- `emittedOrSourceTestFiles` lists all test-related inputs in that view: named tests/specs, files in test directories, and `.fixture` support files. `testSupportFixtures` is the fixture subset, not an additional count. A fixture in `dist` is not an emitted spec or, by itself, evidence of a production import, package inclusion or execution. Look for an actual `production-to-test` edge in `direct` to establish an import.
- `exports` independently checks literal branches within the owning built library; it never loads package code. A missing file, an intentionally disabled branch and an unsupported form (wildcard or fallback array, for example) are different results. A missing export is a package-contract signal, not proof of a consumer outage.
- Findings are data, not a blocking exit status. Missing/empty expected roots, missing isolated tools or lockfiles, unreadable input or a failed analyzer are execution errors (nonzero exit); do not infer success from exit code alone. Report the exact candidate, counts, findings and limits. Do not suppress a finding because it predates the change.

## Maintaining the spike

The isolated manifest/lock belong together. After a deliberate tool update, generate the lock in this directory with the preprovisioned manager, workspace discovery and install scripts disabled. Verify exact registry tarball integrities, upstream/publisher provenance and license changes including transitives, then replay frozen online/offline on both supported Node lines. Do not copy an install, cache, output JSON or generated fixture to Git. In a source release, tracked spike files are inert, unstamped sources; `scripts/spikes` is excluded from Docker contexts.

The existing `pnpm ci:test:tooling` command runs the native TypeScript suites `diagnostics.test.ts` and `evidence.test.ts` against the same `lib/` modules as the report, using temporary fixtures and the root compiler for syntax examples. It does not install this isolated package, launch dependency-cruiser, or run the CLI or analyzer-backed witnesses. The installer, command orchestration and analyzer configurations remain in Sonar's source scope; the unit LCOV report does not claim coverage for those entrypoints.

After the separate frozen install, run the analyzer-backed witness suite with `node --test scripts/spikes/architecture-report/witnesses.test.mjs`. They materialize a small workspace in the OS temp directory, outside the root's TypeScript/lint inventory. The ESLint companions are exercised separately in the existing `@architecture/eslint-config` test suite. New exclusions, a required check or changes to the matrix need their own owner decision.
