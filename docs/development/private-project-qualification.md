# Private project repositories: slice A qualification

Use this procedure only on a fresh, disposable installation for [Work #239](https://github.com/Oxelio/nolia-platform/issues/239). Never connect a personal repository, an existing Nolia/Forgejo installation or real credentials. The [approved specification](../specifications/SF-AI-WORKSPACE-001.md), [structural decision](../architecture/decisions/0023-installation-managed-private-project-repositories.md) and [technical design](../technical-designs/TD-AI-WORKSPACE-001.md) own the target.

## Deployment boundaries

- Core does not enable this feature by default. The [optional overlay](../../compose.private-projects.yml) selects the Web view at build time and project API/worker handling at runtime. Only the worker gets provider credentials. Neither an ordinary API client nor a Nolia platform administrator inherits project membership.
- [Unmodified Forgejo 15.0.15 LTS](../../deployment/private-projects/compose.yml) is pinned by manifest digest, on internal Docker networks, with no published port, SSH, self-registration or runtime GitHub dependency. Image acquisition is an operator prerequisite, not a runtime project connection. Forgejo has a separate PostgreSQL store and non-superuser application role.
- A restricted provisioner performs lifecycle operations; a mirrored ordinary account reads through a token restricted to its one private repository. Stored token envelopes are bound to their authority and installation key. Never print/export credentials.
- Fresh admission requires an installation marker and pinned numeric organization ID. Only the installer/database owner registers them in Nolia. The worker verifies both against the private provider before admitting project operations; it cannot re-enable closed admission. Stale or conflicting mappings, a renamed bound object or a stale verification heartbeat cannot authorize a replacement. After a partial restore, **keep admission closed and keep both stores and installation secrets intact**. A full, paired restore is a separate acceptance gate. Never use the new-installation fixture to repair or re-admit a real installation.

## Repeat the synthetic qualification

Use the supported Node/pnpm and Docker Compose with Linux containers from a clean checkout. The fixture verifies the isolated Compose name and loopback-only random PostgreSQL mapping, provisions separate random databases and runtime roles, and uses synthetic accounts. Only the newly named fixture's Forgejo container is stopped/restarted. No developer database, GitHub token or personal project data are needed.

Example PowerShell, from the repository root:

```powershell
$fixture = 'nolia239-' + [guid]::NewGuid().ToString('N')
$env:NOLIA_PROJECT_SECRETS = Join-Path ([IO.Path]::GetTempPath()) $fixture
node scripts/private-projects/prepare.mjs $env:NOLIA_PROJECT_SECRETS
if ($LASTEXITCODE) { throw 'Private directory not prepared' }
$compose = @('compose','-p',$fixture,'-f','deployment/private-projects/compose.yml','-f','scripts/private-projects/fixture-compose.yml')
docker @compose up --detach --wait --wait-timeout 120
if ($LASTEXITCODE) { throw 'Disposable stack not healthy' }
try {
  node scripts/private-projects/bootstrap.mjs $fixture $env:NOLIA_PROJECT_SECRETS deployment/private-projects/compose.yml
  if ($LASTEXITCODE) { throw 'Installation binding failed' }
  pnpm install --frozen-lockfile
  if ($LASTEXITCODE) { throw 'Dependency installation failed' }
  pnpm build
  if ($LASTEXITCODE) { throw 'Build failed' }
  pnpm --dir apps/api exec tsx test/private-projects-qualification.mjs $fixture
  if ($LASTEXITCODE) { throw 'Qualification failed' }
} finally {
  docker @compose down --volumes
}
```

All Compose resources removed by that command belong to the newly generated project. Dispose of its generated secret directory after checking its absolute name and parent and confirming the stack is gone. Never remove an existing installation or print credential file contents. To stay offline once dependencies and images are cached, use Compose `up --pull never` and pnpm's frozen offline install.

## What to inspect

| Witness                                  | Expected result                                                                                                                                                                                                                                                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First use; HTTP/API                      | Current session sees pending then available. Only the authenticated actor can create/list/detail; alternate owner, admin nonmember, stale view and cross-origin requests cannot disclose the project. Client state retires when the account changes.                                               |
| Provider interruption                    | Replay after external creation still gives one private repository, one initial commit, a project README and a documentation entry. Provider failure stops project operations, not unrelated Core. Reads never use provisioner credentials.                                                         |
| Grant and withdrawal                     | Actual ordinary token reads its one private repo, cannot read a different private repo or write, and a known commit becomes unavailable on withdrawal. Regrant never revives the previous token.                                                                                                   |
| Account deletion before admission (AC6a) | Ownership must be explicitly transferred to a consenting member or explicitly removed. A refused request preserves the original session. Four barrier-controlled PostgreSQL interleavings test creation and incoming transfer versus deletion, in both orders.                                     |
| Cleanup after admission (AC6b)           | Local access stops immediately. Existing controls for grace, hold, and cancellation still apply. A new request on a reused IAM row invalidates stale proof. Outage, incomplete cleanup or stale worker completion cannot authorize erasure. Only current durable proof permits finalization, once. |
| Export and migration                     | An unused Core account retains its prior archive shape. Participating users export only their own mirror/membership references; no repository content, peer records or tokens. The migration refuses unsafe rollback on a nonempty installation.                                                   |

The fixture uses real PostgreSQL grants, provider accounts/repositories/tokens, and production Project, IAM and Worker code. Session resolution, cancellation email delivery and queue controls are synthetic; the HTTP journey uses Fastify injection without an external listener. UI component tests run in a simulated DOM, not a physical browser. Nothing here qualifies the rich browser/history/Markdown/Mermaid (slice B), a live user installation or a full paired restore. All existing repository CI and independent review requirements still apply.
