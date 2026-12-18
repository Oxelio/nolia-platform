# Technical Design — Nolia Core source release assurance

**Identifier:** TD-SOURCE-RELEASE-ASSURANCE-001

**Artifact status:** Proposed

**Content status:** Proposed

**Document type:** Technical Design

**Domain:** Delivery integrity / source dependency evidence

## Work context

**Work:** [#284](https://github.com/Oxelio/nolia-platform/issues/284)

**Work Type:** Technical Change

**Workflow Depth:** Standard

**Policy and design baseline:** `e7c05ddf801afa4222e4cb7a6e7e2467036b8c11`

**Adopted Method gitlink:** `703051af50189a70399d82c82ca0f2b17c35f998`

The [maintainer scope decision](https://github.com/Oxelio/nolia-platform/issues/284#issuecomment-7825911029)
accepts phase A in the [proposal](https://github.com/Oxelio/nolia-platform/issues/284#issuecomment-7825874177).
The [exploration](https://github.com/Oxelio/nolia-platform/issues/284#issuecomment-7825456448)
and [independent review](https://github.com/Oxelio/nolia-platform/issues/284#issuecomment-7825781007)
establish the evidence and its limits. Authority remains with the
[Project Method Profile](../project/project-method-profile.md), the
[delivery profile](../project/delivery-pipeline.md#13-automatic-coordinated-source-releases),
the [release guide](../development/releases.md) and
[testing and verification](../development/testing.md#candidate-bound-validation-evidence).
The design baseline is not the release subject.

## 1. Scope and preserved boundaries

Phase A is a one-off, opt-in design: verify the actual attached stamped
`v0.22.1` source release, then inventory the dependency graph declared by that
release's own authenticated lockfile. Compare outside evidence only if it can
be attributed to the same release and scope. No product behavior changes, and
the existing frozen installs, Action pinning, Dependency Review, Quality checks,
Sonar and release publisher remain as they are.

Advisory scanning (phase B), OCI images and deployment claims are deferred.
No new repository dependency, recurring monitoring, CI/rules, signing,
attestation, license determination, publication policy, or transfer of input or
raw evidence is authorized. This document contains no implementation or
authorization to run the pilot. There is no runtime service, product integration,
migration, or shared state to introduce.

## 2. Fixed release subject and trust

Use only the four named attachments of
[GitHub Release v0.22.1, ID 486953171](https://api.github.com/repos/Oxelio/nolia-platform/releases/tags/v0.22.1).
A mutable branch, new rebuild, another release, and GitHub's generated source
zip/tar are not substitutes.

| Identity                          | Fixed expectation                                                                                                                                                                                                                                                                               |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Annotated tag `refs/tags/v0.22.1` | [`47ba0a5f199136278427f629960efae230e6623c`](https://api.github.com/repos/Oxelio/nolia-platform/git/tags/47ba0a5f199136278427f629960efae230e6623c)                                                                                                                                              |
| Project source and tree           | Commit `ecc22b230c4921496ec8080fa586ade0e0577108`; [tree `7143e7b406caa0a90e624bbb17adef4a85c6c12a`](https://api.github.com/repos/Oxelio/nolia-platform/git/trees/7143e7b406caa0a90e624bbb17adef4a85c6c12a?recursive=1)                                                                         |
| Manifest plan                     | Schema `1`; `version=0.22.1`; `tag=v0.22.1`; `previousVersion=0.22.0`; `previousTag=v0.22.0`; `firstStable=null`                                                                                                                                                                                |
| Archived Method                   | Gitlink `external/software-engineering-method` at `703051af50189a70399d82c82ca0f2b17c35f998`; [tree `e8a61da9e0fc0ce053cb608ec065986f404ead12`](https://api.github.com/repos/Oxelio/software-engineering-method/git/trees/e8a61da9e0fc0ce053cb608ec065986f404ead12), 11 regular files           |
| Declared transformations          | The annotation names 33 version stamps: the root manifest and 32 release workspace manifests. Only the top-level `version` may change semantically, to `0.22.1`. The additional transformation is `CHANGELOG.md:generated-release-notes`; the bytes must match the attached `release-notes.md`. |
| Inventory inputs                  | `pnpm-lock.yaml` Git blob `af918cd5d906d51ae6f54b0a7c6f53d1ff9493fb`; `pnpm-workspace.yaml` Git blob `aae50394e54911075e2ca114bcb52b011b72999d`. Neither is a declared transformation.                                                                                                          |

| Attached asset                          | Expected bytes | Expected SHA-256                                                   |
| --------------------------------------- | -------------: | ------------------------------------------------------------------ |
| `architecture-web-0.22.1-source.tar.gz` |      1,265,010 | `9b848fa1a470cff66b75c36a90a02eb6ab73f796f4fb44b8167d1de7899b4197` |
| `release-manifest.json`                 |          2,857 | `3d3ea0c7b1b27a84a93b454aef471f028246ee376d6da86ee5a4b5c1da5b1992` |
| `release-notes.md`                      |            602 | `0cf69bf65c894d737dad249b9111001828b35d94aebd2ca2b1b8abfb78eaa729` |
| `SHA256SUMS`                            |            275 | `3f939b33c4988b39a19c27b5b99a585b1ffbdc3df5f67dcda1189ab5d6ee2717` |

These are pre-recorded metadata expectations, not measured downloads. Never
refresh expected digests or identities from received files during the pilot.
The GitHub API, annotated tag, manifest and checksums share the publisher's
trust domain. Rehashing pinned bytes and comparing their contents with fixed
Git trees would establish consistency. It would not independently authenticate
the builder, prove reproducible builds or establish GitHub-enforced immutability.

## 3. Verification before inspection

1. **Acquire opaque bytes.** Resolve the fixed release and tag with read-only
   access. Capture only the four expected attachments in private disposable
   storage, then check their complete byte counts and SHA-256 values against
   section 2 before decoding or decompressing any asset. Use the same verified
   bytes for inspection, not a second download or a replaceable input path.
2. **Check the bindings.** Read the verified manifest and checksum list
   strictly as data. Check the manifest schema, plan, Method revision,
   transformations and archive/note digests against the annotation. Require
   `SHA256SUMS` to contain exactly the archive, notes and manifest, with no
   duplicate or extra entries. The fixed table separately covers the checksum
   file itself. Verify the tag targets the expected source commit/tree and its
   Method gitlink resolves to the expected Method commit/tree.
3. **Stream the verified archive.** Read bounded entries under the expected
   `architecture-web-0.22.1/` prefix without general extraction. Reconcile
   unchanged regular entries, including the Method subtree, to their pinned
   Git blob identities using exact bytes. Derive the path set from the fixed
   trees and archive export rules; the only additional content is the declared
   changelog. For each of the 33 manifest exceptions, compare to the pinned
   source JSON allowing only the declared version change. Check the
   changelog against the verified note bytes. Reject unsafe paths, links,
   duplicate entries, unexpected entry types and undeclared differences.
   Do not execute archive contents, install dependencies, render notes,
   or load executable configuration.

The [release generator at the fixed source revision](https://github.com/Oxelio/nolia-platform/blob/ecc22b230c4921496ec8080fa586ade0e0577108/packages/tooling/delivery-automation/src/release/artifacts.ts#L198-L244)
is evidence for the transformation contract, not authority to generate a
replacement asset.

## 4. Inventory and comparison

Read both complete YAML v9 documents. Report the first as package-manager
bootstrap (`pnpm` and `@pnpm/exe` at `12.21.0`), not application dependencies.
Require all **33** importers in the release's second document, including root,
and reconcile them with its workspace manifests. The study baseline has **34**
importers because it also contains `tests/e2e`. Use the release snapshots to
preserve direct and transitive paths, dev and production-declared scope,
workspace links and optional/peer variants. Report unresolved edges explicitly.
Production-declared does not mean installed, bundled, deployed or reachable.

| Required witness from document 2                                                                                                                    | Expected attribution                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [`husky@9.1.7`](https://github.com/Oxelio/nolia-platform/blob/ecc22b230c4921496ec8080fa586ade0e0577108/pnpm-lock.yaml#L202-L224)                    | Direct dev dependency of root `.`                                                                        |
| [`react-dom@19.2.8(react@19.2.8)`](https://github.com/Oxelio/nolia-platform/blob/ecc22b230c4921496ec8080fa586ade0e0577108/pnpm-lock.yaml#L608-L639) | Direct production-declared dependency of `apps/web`, including the locked peer variant                   |
| [`scheduler@0.27.0`](https://github.com/Oxelio/nolia-platform/blob/ecc22b230c4921496ec8080fa586ade0e0577108/pnpm-lock.yaml#L9742-L9745)             | Transitive production-declared path `apps/web → react-dom → scheduler`; name-only presence does not pass |
| [`pg@8.22.0`](https://github.com/Oxelio/nolia-platform/blob/ecc22b230c4921496ec8080fa586ade0e0577108/pnpm-lock.yaml#L714-L766)                      | Direct production-declared dependency of `apps/worker`                                                   |

The verified release lockfile and predeclared witnesses are the reference.
An existing SPDX inventory may be compared only if it is attributable to the
exact release source and lockfile, with a matching stated scope. The
[GitHub repository SPDX endpoint](https://docs.github.com/en/rest/dependency-graph/sboms)
has no `ref` selector. A current export without release attribution is
**non-comparable**, not proof of a missed dependency. Do not request a new
GitHub export. The absence of attributable external evidence does not
invalidate the release-lock comparison.

Sort stable component identities, lock snapshot variants, importer paths and
typed edges deterministically. Compare the normalized digest of two
independently started runs on the same verified bytes and reader version.
Exclude timestamps, generated IDs, absolute paths and incidental ordering.
Matching witnesses or digests do not pass an incomplete inventory.

## 5. Controls and failure semantics

| Condition                                                                                                                | Required result                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exact release with both documents, all importers and witnesses                                                           | Identity and inventory verified; normalized digests match on both runs. Advisory status is **not assessed**.                                                                                                                                                    |
| Wrong digest or contradictory pinned identity                                                                            | **Rejected**. A wrong digest stops before parsing or archive inspection. No result may be attributed to that subject.                                                                                                                                           |
| Missing/truncated input, unsupported or partial parsing, missing witness, unresolved coverage, timeout or reader failure | **Inconclusive**, never clean. Preserve only independently completed stages and a diagnostic category.                                                                                                                                                          |
| Inert positive and clean twin                                                                                            | Use fictitious metadata-only inputs. A known added transitive edge must be attributed to its expected importer and snapshot in the positive fixture; the matching clean fixture has zero unexpected edges. Keep this evidence separate from the actual release. |
| Wrong-digest and incomplete-input controls                                                                               | Use harmless fixture bytes and require the distinct rejected and inconclusive outcomes, not an empty inventory treated as success.                                                                                                                              |

This phase does not make claims about known vulnerabilities, exploitation,
license clearance, artifacts shipped in images, or production reachability.
A separately authorized phase B would require an independently verified pinned
local tool and a fresh, frozen advisory database; stale or missing data would
be advisory-inconclusive. Reject phase B unless it preserves phase A's
coverage and measures a useful improvement over PR-delta evidence without
exceeding the approved privacy and operating limits. No scanner selection or
qualification is implied.

## 6. Execution boundary, evidence and readiness inputs

Proposed caps: at most two on-demand runs, 10 minutes per run, 2 GiB RAM and
1 GiB scratch. Bound archive processing to 16 MiB decoded and 2,000 entries.
No new spend. Measure acquisition and local analysis separately, peak scratch
and maintainer triage time (target at most 15 minutes). Each run record should
bind operator, environment, tool/fixture identity, exact release bytes and
source/tree/Method identities, stage results, coverage counts and normalized
digest. Discard raw files, caches and logs on success or abort.

| Open input                  | Proposed boundary to confirm before independent Readiness                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operator                    | The maintainer nominates an operator for this exact trial and design revision. Only unauthenticated or already approved read-only access to the named public inputs; no publisher, CI, repository-write or registry privileges or credentials. No operator is assigned here.                                                                                                                                                                                                                                                                                                                        |
| Environment                 | An authorized disposable, unprivileged cloud workspace with private temporary storage, no shared caches or ambient credentials, and no access to deployment systems. Limit acquisition to the already approved source endpoints, then disable network access before parsing. Confirm that the chosen environment can enforce resource and cleanup limits. No environment is approved here.                                                                                                                                                                                                          |
| Reader and verifier         | Candidate: the project-pinned Node.js `26.8.1` plus `tar@7.5.22` and resolved `yaml@2.9.1`, already referenced by [delivery tooling](../../packages/tooling/delivery-automation/package.json) and the [main lockfile](../../pnpm-lock.yaml). Use only data-reading operations from a separately prepared tool bundle, not code or dependencies installed from the archive. Confirm its exact platform, public origin, verified bundle digest and bounded parsing behavior, including duplicate-key rejection and no extraction. This is a candidate, not an approved binary or dependency adoption. |
| Evidence owner and audience | The maintainer designates the restricted store, its access list (operator, maintainer and designated independent reviewer only) and the person responsible for deletion. Retain the minimum detailed evidence for at most seven days. Only an authorized public-safe conclusion may appear on the Work; never upload source, inventory, images, raw metadata or findings. Confirm these boundaries before access or execution.                                                                                                                                                                      |

Section 3 must succeed before section 4. If any required execution input is
unresolved or isolation cannot be enforced, do not run the pilot. The next
activity is [independent Readiness Review](../../external/software-engineering-method/readiness-review.md)
after the open inputs are resolved. No test of the release, tool selection,
authorization to execute, or Readiness result is recorded by this design.
