# Work #254 — Final targeted feasibility qualification

## Context and disposition

Technical Design / Technical Feasibility, Software Architect, 2026-12-09.
[Work #254](https://github.com/Oxelio/nolia-platform/issues/254) was open and
Oxelio [Project #3](https://github.com/users/Oxelio/projects/3), item
`322542229`, showed native Status **Preparing**. The maintainer directed this
supplement in the scope of the
[latest Preparing checkpoint](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7558261210).
Use the [original experiment](README.md) for the accepted architecture context
and prior F2 evidence.

| Context                             | Verified revision or environment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main and tested application sources | `bf4e46ae1ba391941b66e8ec63f9456380d68b2b`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Existing evidence parent            | `e8e6304aa0eae408e4f2e111ea1675cc5719b71e` on `spike/254-mcp-runtime-3c-plus`, based directly on tested main                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Candidate design                    | `6dd809a0e963117dd611a5178df32f7b6796bf58` on `work/254-mcp-runtime`. [TD-MCP-RUNTIME-001](https://github.com/Oxelio/nolia-platform/blob/6dd809a0e963117dd611a5178df32f7b6796bf58/docs/technical-designs/TD-MCP-RUNTIME-001.md), [ADR-0016](https://github.com/Oxelio/nolia-platform/blob/6dd809a0e963117dd611a5178df32f7b6796bf58/docs/architecture/decisions/0016-request-bound-mcp-runtime-isolation.md), [SF-MCP-001](https://github.com/Oxelio/nolia-platform/blob/6dd809a0e963117dd611a5178df32f7b6796bf58/docs/specifications/SF-MCP-001.md) and [approved P1/P2](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7557544687) |
| Project and Method owners           | [Project Method Profile](../../../docs/project/project-method-profile.md), [delivery pipeline](../../../docs/project/delivery-pipeline.md), [architecture principles](../../../docs/project/architecture-principles.md), [dependency rules](../../../docs/architecture/dependency-rules.md), adopted Method gitlink `703051af50189a70399d82c82ca0f2b17c35f998`                                                                                                                                                                                                                                                                                        |
| Web                                 | Actual [Web Dockerfile](../../../apps/web/Dockerfile) image, Nginx 1.31.3 Alpine 3.24, Linux amd64, Docker Engine 29.10.1. Nginx base digest `sha256:45b82ed5f285b90d63df07ba70430fdd8f25624b416617d9e6dc93412b2006dc`; built image ID in the ingress capture                                                                                                                                                                                                                                                                                                                                                                                         |
| Node                                | Ingress upstreams used the API Dockerfile's Node 26.8.1 Alpine 3.24 (`sha256:2d984a15c9b54fd0aeb608b8e0d0d83529eb34d2966db27a1fb4f1edc3d298a3`). SDK tests ran on Windows Node 26.13.1 with the existing pnpm 12.21.0 frozen-lockfile installation, SDK server/client/core 2.4.0, Vitest 4.1.10, local OpenSSL and Chromium for the focused callback suite                                                                                                                                                                                                                                                                                            |
| Built App                           | Existing checkout build at the tested application revision, `apps/api/dist/mcp-app.html`, SHA-256 `7803d6f777f5881618440166e84d8cff43b10e5ef5c9fb056c7b3b66105afbb1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

| Question                                         | Final feasibility disposition                                                                                                                                                                                                                                                                |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 — Ingress, binding and ordinary compatibility | **Resolved for preparation with the qualified projection and ingress configuration below.** Section 3's original projection alone fails compatibility. The differential verifies a correction that preserves baseline rejection and admission precedence.                                    |
| F2 — Authenticated callback mechanism            | Prior experimental disposition stands. The focused F3 regression uses that callback path. F2-specific tests were outside this run.                                                                                                                                                           |
| F3 — Finite SDK responses                        | **Resolved for the finite-response mechanism.** The actual SDK response and a public write lifecycle pass the focused tests. The original Gateway spike releases state immediately after calling `end()`; the supplemental writer validates a completion-based lifecycle for implementation. |

The tested corrections fit the accepted 3C+ split and P1/P2. No remaining
design blocker was identified for the tested profile. Recommend Technical
Design closure with these dispositions, then Task Planning and Readiness
Review. The maintainer's preparation handoff covers evidence and a checkpoint.

## A. Pinned ingress

The [original Web smoke](../../../apps/web/test/nginx-log-confidentiality.sh)
passed all 28 numbered probes, startup and DNS replacement, early-parser
requests and access/error log checks. Its [captured output](web-smoke-evidence.txt)
comes from the same Web image as the [targeted fixture](ingress-qualification.mjs).
The [targeted capture](ingress-evidence.txt) adds exact raw header lines, two
counted synthetic Node upstreams and retry fault injection.

- Distinct, identical, mixed-case and empty-then-credential Authorization
  lines, including a request for public resource metadata, got HTTP 400
  with zero upstream receipts, zero admissions and no challenge.
- A single valid credential got 204 from the synthetic protected stub.
  Missing, malformed and comma-combined single-line credentials each reached
  admission once and got 401 with the expected challenge. The stub accepts
  only the exact synthetic bearer; the real baseline route differential
  separately confirms the comma-combined value passes an empty artifact to
  admission and produces the genuine invalid-token outcome and denial Audit.
- Direct Node rejected duplicates with `headersDistinct`. Repeated
  Mcp-Method, Mcp-Name and Mcp-Protocol-Version reached Node and were refused
  before admission. Plain public metadata reached the stub without
  admission. Captured Web and upstream stdout/stderr and the config-test
  diagnostics were free of the synthetic credential marker.
- The baseline Web config made two upstream attempts when the first peer
  closed before returning headers on a GET to either MCP route. A disposable
  overlay added `proxy_next_upstream off;` to the existing shared MCP
  location. Each tested GET and the POST to `/mcp` then made one attempt and
  returned 502. Carry the explicit directive to both routes in implementation.
  Retain native early header rejection and the Node singleton defense.

The focused [3C+ regression capture](callback-regression-evidence.txt) also
preserves weighted Accept and encoded modern Mcp-Name, P1's pre-callback
400 across five credential states with zero admission/effect/Audit, and
P2's early rejection and separation from public discovery.

## B. Bootstrap and metadata

The [extended baseline fixture](baseline-route.test.mjs) compares the actual
baseline Fastify route and its real admission adapter with the 3C+ SDK
exchange using synthetic credentials, IAM outcomes, mutation and Audit sinks.
The [captured matrix](bootstrap-evidence.txt) records HTTP status, result or RPC
code, admission/callback count, challenge presence, denial Audit count and
negotiated legacy version. `candidate` uses the original projection,
`guarded` adds the baseline's public SDK predicates on the private side, and
`revised` adds the validation-preserving projection.

| Case                                                                                                                   | Baseline and revised result                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Valid `initialize` and `server/discover` with supported metadata and App declarations                                  | 200, one bootstrap admission, zero mutations. Modern requires the version and capabilities envelope, and accepted absent client info.                                                                                                                                                                                                  |
| Invalid legacy initialize schema (missing params/client info, wrong version type, malformed optional title/icon/roots) | 404 / -32601 before admission. The unguarded candidate instead produced HTTP 200 with an RPC error after one admission.                                                                                                                                                                                                                |
| Malformed modern general envelope, including non-object `_meta` and invalid progress token                             | 400 / -32602, no admission. The SDK exchange alone returned -32600 for these two presentations. The public SDK message predicate restores the baseline mapping.                                                                                                                                                                        |
| Unsupported version                                                                                                    | Tested legacy initialize body/header versions negotiated 2025-11-25 and admitted once. Modern unknown version returned 400 / -32022 before admission. An otherwise bindable legacy **tool call** with unsupported version follows approved P1.                                                                                         |
| Routing                                                                                                                | Legacy method mismatch gives 400 / -32602; modern header/envelope version and method mismatches give 400 / -32020. SDK 2.4.0 accepted an incidental Mcp-Name on modern discovery. Existing Gateway singleton/binding checks still apply.                                                                                               |
| Malformed unknown extension or experimental capability entry in either era, and malformed legacy task capability       | Omitting them makes the original candidate accept and admit once. The revised projection preserves refusal (legacy 404 / -32601, modern 400 / -32600) and zero admission. The modern SDK ignored retired task capability data.                                                                                                         |
| Object-shaped App extension with wrong `mimeTypes` type                                                                | Both paths accepted it in both eras. SDK 2.4.0 validates the extension value as an object, without interpreting the inner MIME field here. Preserve the supported field's shape. A malformed MIME declaration must confer no new behavior or authority.                                                                                |
| Genuine bootstrap denial or dependency failure                                                                         | Missing and comma-combined credentials yield their distinct 401 challenges, insufficient scope its 403 challenge, and dependency failure 503 without challenge. Both eras call bootstrap exactly once and mutate nothing. The baseline records genuine denial Audit for 401/403 and no denial fact for the simulated technical outage. |

**Recommended projection.** Keep the section 3 envelope, correlation,
per-method fields and strict bound tool arguments. Keep modern per-request
version and capabilities, optional client info and log level, and the
standard progress token where applicable. Keep schema-recognized client
info and icon fields when present, preserving invalid values that affect
validation. Keep the known roots, sampling, elicitation (including
`form.applyDefaults`) and App MIME capability shapes. Reduce object-only
sampling/elicitation leaves to their validation-relevant shape. Drop valid
unknown extension keys, experimental payloads and unrelated metadata.
For extension and experimental entries the pinned SDK is required to
validate, project malformed entries as an invalid container without copying
their names or payload. Preserve only the validation-relevant standard
legacy task structure and omit retired modern task metadata. These shapes
grant no capabilities to the application. Omit raw headers, bearer, cookies,
arbitrary extension containers and trace metadata from the peer projection.

At the private SDK boundary use SDK 2.4.0's public `parseJSONRPCMessage`
and `isInitializeRequest` with the baseline sanitized status and RPC code
mapping, before invoking the bootstrap factory. Keep modern envelope
validation in the normal SDK lifecycle. The Gateway can reserve a distinct
bootstrap reference while admission remains conditional on its one-shot
consumption. This preserves the baseline gate without putting the SDK in
Gateway. Keep the differential as a version-specific regression when
changing SDK, supported methods or projection. The tested matrix qualifies
these supported shapes without proving parity for arbitrary extensions.

## C. Finite response commit and bounded buffering

The [focused writer fixture](finite-response.test.mjs) uses the existing
`sdkExchange` with the actual SDK tool callback, synthetic typed outcomes
and a real loopback Node HTTP response. The separate
[focused callback regression](callback-regression-evidence.txt) exercises
the existing private authenticated hop, actual pinned clients and the built
App in Chromium. The [writer capture](finite-response-evidence.txt) records
the following results.

| Check                              | Result                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status before commit               | The public client observed no HTTP status during delayed admission. Both eras returned the final 401/403 challenge, 500 internal error or 503 unavailability as applicable. Ordinary success used SDK-generated legacy SSE or modern JSON. Post-admission operation unavailability preserved the legacy SSE tool error and modern HTTP 503. |
| Built App and ceiling              | 740,870 source UTF-8 bytes serialized to 774,304 bytes in legacy SSE and 774,431 bytes in modern JSON. Both accepted exactly 1,048,576 bytes of synthetic serialized body and refused 1,048,577 bytes. Public App reads used no business callback.                                                                                          |
| Concurrent accounting              | Eight exchanges held their public response slots concurrently, including five actual App responses. Peak retained public body bytes were 3,873,448. A ninth got 503 without admission. Slots and tracked bytes returned to zero.                                                                                                            |
| Delay, abort and original deadline | The fixture used socket corking to hold a real Node write pending independently of OS send-buffer size. A paused consumer later received its full response, a disconnected consumer released its exchange, a pre-commit deadline produced 503 and a queued post-commit write was aborted at deadline. Each admitted mutation ran once.      |

Use the SDK to produce the complete finite response and resolve the narrow
typed failure mapping before publishing the status or headers. Cap body
bytes and permitted headers at both hops. Reserve per-process exchange
capacity and count retained chunks, final buffers and outstanding writes.
Keep the original Gateway-local time budget and cancellation active until
`finish` or closed/aborted transport. `finish` means Node handed the bytes
to the underlying system. Client receipt and Nginx-to-client timing are
separate. On a committed response, abort a failed transfer without retries
or another admission. Keep invocation cleanup and outstanding execution
accounting consistent with FR-16 when business work has already started.
No new protocol formatter or open-ended stream is needed for this profile.

Eight 1 MiB bodies imply up to 8 MiB of retained body bytes per hop, or
16 MiB across the pair if each keeps one copy. Chunk/concat overlap can
double the payload component temporarily. SDK serialization, TLS, socket
queues, runtime memory and effective container resource use need independent
measurement. The cap test observes collector rejection after the SDK emits
the over-limit chunk. It does not bound the SDK's own single serialization
allocation. Enforce an App artifact size budget at build time and measure
copy and serialization overhead at the runtime limit.

## Runs and downstream evidence

| Run                                       | Final outcome                                                                                                                                                                                                                                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing Web confidentiality smoke        | 28 numbered probes passed plus setup, parser and sink checks. The Windows runner translated POSIX output/log paths for native curl and Python. Earlier attempts failed at curl output handling (exit 23).                                                                                                  |
| Extended pinned ingress                   | 20 checks passed, including expected baseline retry and confidential logging. An earlier run checked the second route inside Nginx's default failed-peer timeout and saw zero attempts. The final fixture waits out that interval.                                                                         |
| Extended baseline differential            | 49 tests passed. An initial run surfaced two RPC error-code mismatches. The captured final matrix retains all original-candidate mismatches and verifies the revised projection.                                                                                                                           |
| Existing targeted SDK callback regression | Eleven targeted F1/F3 tests passed, including pinned SDK clients and Chromium App. The test filter excluded F2 and unrelated F1 cases.                                                                                                                                                                     |
| Supplemental finite writer                | 2 tests passed with 14 delayed typed-outcome checks, two byte-scale checks and the concurrency and cancellation sequence. The first attempt encoded the App resource routing name and got HTTP 400 in modern mode. The final fixture uses the same canonical resource name as the existing client fixture. |

The runs used synthetic upstreams, credentials and IAM outcomes; they
qualify mechanisms. The ADR-0016 untrusted-host presentation,
same-origin live-slot consumption and availability residual risks remain
accepted. Required implementation/validation evidence includes:

- Effective deployed route/header/log policy, no upstream retry, preserved
  P1/P2 and baseline bootstrap and permission/Audit behavior, including
  real restricted IAM/PostgreSQL queries and the FR-16 ordering.
- Private response header/byte caps, real per-process memory and slot limits,
  slow consumers and disconnects across Web and Gateway, SDK allocation and
  concurrency measurements, real deadlines, restart/drain and no retry
  after expiry or committed effects.
- Network and workload identity boundaries, certificate provisioning and
  rotation, coordinated migration/cutover/rollback, Web and OAuth
  independence, and the approved hosted-client/App checks before
  activation. These are downstream evidence.

## Reproduction

From the evidence checkout with Docker, Bash, curl, Python and a prepared
SDK workspace, use the commands below. For dependency and App preparation
and the local OpenSSL/Chromium environment variables, see the
[original run instructions](README.md#c-experiments-and-reproduction).
Windows Git Bash needs POSIX file arguments translated for native binaries
(including curl's `/dev/null` to `NUL`).

```bash
docker build --file apps/web/Dockerfile --tag nolia-work254-web:bf4e46a .
bash apps/web/test/nginx-log-confidentiality.sh nolia-work254-web:bf4e46a
node scripts/spikes/mcp-runtime-3c-plus/ingress-qualification.mjs nolia-work254-web:bf4e46a
node node_modules/vitest/vitest.mjs run --config scripts/spikes/mcp-runtime-3c-plus/baseline-vitest.config.mjs --reporter=dot --silent=false
node --test --test-timeout=15000 --test-reporter=spec scripts/spikes/mcp-runtime-3c-plus/finite-response.test.mjs
node --test --test-timeout=15000 --test-name-pattern='F1.*(encoded modern|duplicate security-relevant|inconsistent routing|public metadata)|F3' --test-reporter=spec scripts/spikes/mcp-runtime-3c-plus/delta.test.mjs
```
