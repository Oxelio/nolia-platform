# Private project repositories: slice A qualification

Use this procedure only on a fresh, disposable installation for [Work #239](https://github.com/Oxelio/nolia-platform/issues/239). Never connect a personal repository, an existing Nolia/Forgejo installation or real credentials. The [approved specification](../specifications/SF-AI-WORKSPACE-001.md), [structural decision](../architecture/decisions/0023-installation-managed-private-project-repositories.md) and [technical design](../technical-designs/TD-AI-WORKSPACE-001.md) own the target.

## Deployment boundaries

- Core does not enable this feature by default. The [optional overlay](../../compose.private-projects.yml) selects the Web view at build time and project API/worker handling at runtime. Only the worker gets provider credentials. Neither an ordinary API client nor a Nolia platform administrator inherits project membership.
- [Unmodified Forgejo 15.0.15 LTS](../../deployment/private-projects/compose.yml) is pinned by manifest digest, on internal Docker networks, with no published port, SSH, self-registration or runtime GitHub dependency. Image acquisition is an operator prerequisite, not a runtime project connection. Forgejo has a separate PostgreSQL store and non-superuser application role.
- A restricted provisioner performs lifecycle operations; a mirrored ordinary account reads through a token restricted to its one private repository. Stored token envelopes are bound to their authority and installation key. Never print/export credentials.
- Linux file-backed Compose secrets retain installer file ownership. A root, network-isolated, one-shot initializer copies only the four Worker inputs into its dedicated volume with ownership 65532:65532 and mode 0400. The packaged nonroot Worker mounts that volume read-only; API and Web never mount it or receive provider credentials. A PostgreSQL launcher copies only its service inputs to an ephemeral owner-only directory before running the official entrypoint. Treat the Worker projection volume as credential material; remove it only with its disposable fixture, never copy or share it.
- Fresh admission requires an installation marker and pinned numeric organization ID. Only the installer/database owner registers them in Nolia. The worker verifies both against the private provider before admitting project operations; it cannot re-enable closed admission. Stale or conflicting mappings, a renamed bound object or a stale verification heartbeat cannot authorize a replacement. After a partial restore, **keep admission closed and keep both stores and installation secrets intact**. A full, paired restore is a separate acceptance gate. Never use the new-installation fixture to repair or re-admit a real installation.

## Repeat the synthetic qualification

Use the supported Node/pnpm and Docker Compose with Linux containers from a clean checkout. The fixture accepts only a bounded disposable project identifier and derives its exact protected directory under the system temporary directory; it does not accept a caller-selected path or Compose file and uses the installed local Docker executable and socket. The fixture verifies the isolated Compose name and loopback-only random PostgreSQL mapping, provisions separate random databases and runtime roles, and uses synthetic accounts. Only the newly named fixture's Forgejo container is stopped/restarted. No developer database, GitHub token or personal project data are needed.

Example PowerShell, from the repository root:

```powershell
pnpm install --frozen-lockfile
if ($LASTEXITCODE) { throw 'Dependency installation failed' }
pnpm build
if ($LASTEXITCODE) { throw 'Build failed' }
$prior = $env:NOLIA239_PROJECT_QUALIFICATION
try {
  $env:NOLIA239_PROJECT_QUALIFICATION = '1'
  pnpm --filter api exec vitest run test/private-projects-qualification.test.mjs
  if ($LASTEXITCODE) { throw 'HTTP qualification failed' }
  pnpm --filter @nolia/project-workspaces-installation test:coverage
  if ($LASTEXITCODE) { throw 'Packaged qualification failed' }
} finally {
  $env:NOLIA239_PROJECT_QUALIFICATION = $prior
}
```

The two tests use the same local-only disposable fixture lifecycle. Do not run
raw Docker or Compose commands for this qualification; the fixture fixes the
local pipe/socket, approved Compose inputs and per-run identifiers before any
Docker operation. Startup is inside its cleanup boundary, including partial
startup or an interrupted build. Cleanup removes only the per-run resources
and the exact Worker image tag labelled with the fixture identity. A failed
cleanup is reported and private material is preserved; do not remove an
existing installation or print credential file contents.

The explicit project qualification switch is independent of the IAM database
integration URLs. The normal full CI integration runner sets it and rejects
missing or skipped passing witnesses from the API and adapter reports. An IAM-only
local run does not start the project fixture. The API journey exercises HTTP and
account behavior without building an image; the adapter qualifies both packaged
Worker modes as well as the real provider and SQL lifecycle.

## What to inspect

| Witness                                  | Expected result                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First use; HTTP/API                      | Current session sees pending then available. Only the authenticated actor can create/list/detail; alternate owner, admin nonmember, stale view and cross-origin requests cannot disclose the project. Client state retires when the account changes.                                                                        |
| Packaged startup                         | A candidate Worker image completes exactly the three Core loops with normal progress by default, and exactly those plus projects when opted in. A Linux UID mismatch test proves a private installer file is unreadable directly by UID 65532 but readable after the role-specific projection; an unrelated UID is refused. |
| Provider interruption                    | Replay after external creation still gives one private repository, one initial commit, a project README and a documentation entry. Provider failure stops project operations, not unrelated Core. Reads never use provisioner credentials.                                                                                  |
| Grant and withdrawal                     | Actual ordinary token reads its one private repo, cannot read a different private repo or write, and a known commit becomes unavailable on withdrawal. Regrant never revives the previous token.                                                                                                                            |
| Account deletion before admission (AC6a) | Ownership must be explicitly transferred to a consenting member or explicitly removed. A refused request preserves the original session. Four barrier-controlled PostgreSQL interleavings test creation and incoming transfer versus deletion, in both orders.                                                              |
| Cleanup after admission (AC6b)           | Local access stops immediately. Existing controls for grace, hold, and cancellation still apply. A new request on a reused IAM row invalidates stale proof. Outage, incomplete cleanup or stale worker completion cannot authorize erasure. Only current durable proof permits finalization, once.                          |
| Independent cleanup and admission        | A provider refusal gets durable backoff on its own attempt; eight non-actionable rows cannot starve a healthy attempt. Only the installation database owner can reopen admission; Worker close/heartbeat remain available.                                                                                                  |
| Export and migration                     | An unused Core account retains its prior archive shape. Participating users export only their own mirror/membership references; no repository content, peer records or tokens. The migration refuses unsafe rollback on a nonempty installation.                                                                            |

The fixture uses real PostgreSQL grants, provider accounts/repositories/tokens, and production Project, IAM and Worker code. Session resolution, cancellation email delivery and queue controls are synthetic; the HTTP journey uses Fastify injection without an external listener. UI component tests run in a simulated DOM, not a physical browser. The opt-in packaged startup witness uses actual Linux containers, the production Worker image and real Compose credential projection, without starting the API/Web placeholder services. The explicit adapter qualification always builds and tests its own labelled candidate image; the HTTP-only journey does not include that packaged witness. The slice A witnesses alone do not qualify the rich browser/history/Markdown/Mermaid or a full paired restore. The Linux B extension is described in [the separate reader and recovery procedure](private-project-reader-qualification.md); neither qualifies a live user installation. All existing repository CI and independent review requirements still apply.
