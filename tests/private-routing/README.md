# Integrated private router: maintainer's first browser trial

**Historical protocol for #342, not a description of the current catalogue.** For the four declared profiles in the current app, use the [signed-in recommendation and privacy checks](../../docs/operations/managed-intent-analysis.md#reproduce-the-isolated-transport-witness).

For the original candidate, the maintainer performs the first integrated trial, after independent QA reviews the candidate and this runbook. Do not start a preview, add an Actions job, enroll a provider, use real accounts or relax any guard. A passing ordinary Core Chromium job is not this trial. Follow [the accepted evidence contract](../../docs/technical-designs/TD-AI-ROUTING-001.md#d-what-the-built-evidence-must-distinguish).

## 1. Try the installed product first

Use a fresh disposable installation, the normal Web image and an ordinary, disposable non-admin account. No profile was admitted on the original #342 source: **no verified match and no handoff is the expected successful product behavior**. A recommendation from this lane would be unexpected. The signed-in menu reads **AI Router** / **Routeur IA**.

Bind the run to the **live** PR, not the standalone historical PR. Set `PR` to this Work PR number. Fetch the PR head, target and actual merge ref in one fetch. Compare the two printed parents, in order, against the independently read live base/head; stop on change. Retain the SHA, parents and tree with the results, not just the branch name.

```sh
git fetch origin main "refs/pull/$PR/head" "refs/pull/$PR/merge"
git fetch origin "refs/pull/$PR/merge:refs/nolia-qa/integrated-$PR"
CANDIDATE=$(git rev-parse "refs/nolia-qa/integrated-$PR")
git worktree add --detach ../nolia-router-installed "$CANDIDATE"
cd ../nolia-router-installed
git show -s --format='%H %P %T'
BASE=$(git rev-parse HEAD^1); HEAD_SHA=$(git rev-parse HEAD^2)
pnpm install --frozen-lockfile
pnpm infra init --dir .nolia/local --project nolia-router-installed --context default
pnpm infra up --dir .nolia/local --build
pnpm infra diagnose --dir .nolia/local
```

Choose the installation's actual local Docker context. Trust **only the disposable CA** using [the normal procedure](../../docs/development/backend-runtime-operations.md#web-certificate-trust). MCP and issuer stay off. Record the clean image ID and extract the _running_ Web assets outside the checkout:

```sh
WEB=$(docker ps -q --filter label=com.docker.compose.project=nolia-router-installed --filter label=com.docker.compose.service=web)
docker inspect --format '{{.Image}}' "$WEB"
mkdir -p ../router-installed-assets
docker cp "$WEB":/srv/web/. ../router-installed-assets/
```

In the isolated browser described below, open the canonical HTTPS origin (normally `https://localhost:5173`). Sign in, open the menu, enter a synthetic draft and assess. Open `/ai/router` directly and on cold reload; the ordinary sign-in path retains **only** the fixed destination, after password and when MFA is required. Check signed-in entry in both languages and that leaving/back starts blank. Do not count this alone as privacy, two-tab or BFCache evidence.

## 2. Stage the same-source controlled lane

Use another disposable installation/VM at the **same canonical HTTPS route**, separate from the installed run. Prepare from the exact same base, head and candidate in a second clean detached worktree. No separate app, preview, feature URL, environment switch or HTTP fixture API:

```sh
git worktree add --detach ../nolia-router-controlled "$CANDIDATE"
cd ../nolia-router-controlled
node tests/private-routing/prepare-controlled.ts "$CANDIDATE" "$BASE" "$HEAD_SHA"
git status --short
pnpm install --frozen-lockfile
pnpm infra init --dir .nolia/local --project nolia-router-controlled --context default
pnpm infra up --dir .nolia/local --build
```

Extract the controlled Web image ID and assets as above, changing the project name and asset directory. Only three source paths may differ: the private input composition, a test-only fictional catalogue/clock and a passive argument observer around the real package export. The wrapper calls the same use case; shell, route, feature adapter, IAM and Caddy remain intact. Do not push this working tree, distribute its assets, use a real profile or interpret its recommendations as product evidence.

## 3. Observe without contacting a real destination

Stage the locked full Chromium build beforehand: `pnpm --filter @nolia/integrated-routing-qualification exec playwright install chromium`. The two product lanes use a dedicated unprivileged browser user with a temporary home, no credentials, proxies or Docker/control sockets, a display, and an OS-confined **loopback-only browser namespace** on a disposable Linux VM. Disconnect the external uplink after staging. Keep the installation's internal service network intact. One way to preserve the canonical listener is a byte-transparent Unix-socket relay between the browser's loopback port and **only** the installed Caddy loopback port; do not expose the Docker socket or mount the host home. Verify the browser identity cannot use IPv4/IPv6 outside loopback and that the staged local listener and negative controls are effective. Do not probe a public host, disable TLS validation or pass `--no-sandbox`. If unavailable, record **not demonstrated**, not a pass.

In that environment run the driver with the matching checkout and extracted asset directory. It uses full sandboxed Chromium, removes only the switch disabling BFCache, checks the active sandbox, and blocks unstaged network destinations. Never record a HAR, raw console, screenshot containing a draft, browser profile or credentials.

```sh
node tests/private-routing/operator.ts installed "$CANDIDATE" "$BASE" "$HEAD_SHA" https://localhost:5173 ../router-installed-assets
# On the second checkout/installation, use controlled and ../router-controlled-assets instead.
```

**Start with the driver controls.** Run `controls` while A and B are still blank so ordinary product polls cannot straddle the isolated tests. One permitted unread GET reaches a test-owned receiver from the recorded initiator; a second identical attempt must be denied at its sender, with the receiver still at one in that comparison phase. The changed query, header, method/body, marked, wrong-tab/phase and different-initiator cases are checked separately.

**Normal entry.** `phase A entry signin-entry me=1 capabilities=1` arms an exact per-tab budget for entry, then `open A /ai/router` navigates. `report A` closes the phase and checks it. Before each explicit form submission, authorize precisely its known reads and one `signin=1` or `mfa=1` as applicable. Inventory exact document/static assets before marking the editor.

**Open Profile in B without another login.** With A already signed in, start a fresh B document on Home: `phase B entry shell-entry me=1 unread=1`, then `open B /`. Wait for the signed-in navigation and the scheduled reads, then `report B`. Before the next poll, use `phase B entry profile-entry` and **click Profile** in the existing navigation (do not hard-reload that URL). The identity is already established; this is the first Profile mount in that document. This phase requires **one each** of five ordinary GETs: sessions, password policy, MFA status, account exports and security events. Only the last has a query, exactly `?page=1&pageSize=25`. Run `report B` after the five arrive. No Profile allowance is available to A, another view, sign-out or a private action. A missing, altered or duplicated call fails.

**Sign-out and gaps.** Arm a distinct B entry phase for the one deliberate `signout=1` and the known reads for the new sign-in document; then click Sign out. Keep both active tabs budgeted for their expected reads. An unarmed poll, even if blocked, is evidence of a gap. Before `report`, wait for the expected requests to be sent. Reporting immediately closes that tab's phase to **new** requests, then waits for the already-started sender receipts, network completions and asset digests. A request begun during the drain, a timeout or a late failure invalidates the run. A response remains attached to the request's original phase and cannot satisfy a later phase. Record what was actually observed; do not broaden allowances to obtain a pass.

- **Matched traffic:** in tab A record an otherwise equivalent signed-in shell view after all assets are loaded. E.g. `phase A learn idle-window unread=1`, one 15-second polling interval at a reproducible focus/clock boundary, then `report A`. Record a separate quiet-window baseline with zero requests if that is what the actual interval contains. Repeat in the same tab, same schedule/lifetime, after preloading the router: `phase A compare idle-window unread=1`, edit, assess and, in the controlled lane, reveal the original; `report A`. Use matching labels per phase and compare both idle and action windows. No new call is allowed even without a marker. Unplanned timing or an uncovered sink is not proof of privacy.
- **Markers and controls:** put `PrivateDraft342` only in the draft and `Nolia342SyntheticFact` only in the resource field. Use the results of the initial `controls` run in this isolated browser. Its separate test-owned pages exercise marked and unmarked operations at their senders and must refuse unexpected contacts. Inspect separate cache-key/response-body, messages, history, console/performance, storage, clipboard, forms and launch receipts as well as altered headers/query/body and an extra identical unread GET. Keep only redacted observations. Explicit manual copying is distinct from an automatic write.
- **Controlled outcomes:** `scenario A verified` loads two fictional complete profiles. Select the sole permitted destination **QA desk**, the marked resource, task **Explore a problem**, text-only hard need, no priority and no read-only preference. Assess two different marked drafts with these identical inputs; then change **only** the read-only preference and assess again. `args A` checks all three full, real argument lists against the known structured data. It does not print the inputs. Verify four fixed settings, reasons, limits and evidence dates. With two different persona matches an unstated intent asks a material question. `scenario A tie` requires an explicit selection; `confirm`, `empty` and `broken` must not offer handoff. For `expired`, assess, reveal if eligible, then `tick A` at the deadline and wait for the already scheduled expiry without editing; recheck after focus and immediately before handoff.
- **Exact manual handoff:** use LF and CRLF paste with accents, indentation, tabs, trailing spaces, a blank line and a final newline. Compare the read-only textarea/keyboard selection to the **captured editor value**, not the OS's original line ending. With both recommendation and original visible, edit, then undo: neither may reappear. Check an empty editor on SPA departure/return and reload.
- **A genuine refusal:** keep A mounted on a marked result (also reveal the original in the controlled lane). With the same session open Profile in B. Witness an ordinary successful unread GET in A; sign out in B, wait for the real confirmed sign-out, then return focus to A **without navigation or sign-in**. Arm A for the precise ordinary unread read and ensuing sign-in entry if necessary. Require the logged 401 plus `authentication.unauthorized` witness and prior private content cleared before any later identity result. Only then open the normal fixed `/ai/router` destination in signed-out B (budget its sign-in entry) and sign back in there; the ordinary sign-in continuation returns B to the router, not an unbudgeted Profile mount. A must remain gated until its own IAM result; check empty same- and different-account re-entry. No probe, reload, mocked refusal or tab-B redirect can stand in for the mounted-tab witness.
- **Actual document history:** from populated A use `open A /__qa_history` (a neutral local top-level document), revoke via B while away, then `back A /ai/router`. Require browser-issued `pageshow:persisted=true:old=false`, an empty/gated first frame and no restored draft after IAM. A fresh document or programmatic pageshow is not a BFCache restoration. If intentionally non-restorable, establish the actual product cause and separately restore a cacheable neutral document under the same browser, origin, instrumentation, traversal and session change, using `/__qa_history` and `/__qa_history2`. If neither track is demonstrated, say so.

Report normal product and controlled evidence separately: source SHA, two parents/tree, image IDs/assets, browser version/sandbox, operator, exact phases and each control's outcome including missing witnesses. Use no account identifiers, inputs or raw traces. This driver is an observation aid, not automatic acceptance. A failure at any phase is a result; do not waive it or run a preflight in place of the first built trial.
