# Private routing: first built-candidate trial

The maintainer is the operator. Do not start a runner for this guide, use a real
account, or put private text in a fixture. The agent's development build, unit
tests and the existing Core browser pilot are not this trial.

## Try the interface with invented text

After the candidate is available, from the repository root with its declared
Node and pnpm versions and frozen dependencies:

```sh
pnpm --filter '@nolia/ai-workspace-web...' build
node tests/private-routing/run.ts --demo --assets apps/ai-workspace-web/dist
```

Open the printed **loopback** link yourself. Type a made-up request, set
**Named resource** to `FixtureResource342`, allow Desk and Plan, select
**Explore a problem** or **Plan an agreed outcome**, and ask for advice.
Try changing the text after showing the original. No real account or service is
involved. Restart the preview if its one-minute fixture expires. Ctrl+C stops it.
The normal built root at the same origin deliberately has an empty catalogue.
The demonstration is **not** confidential-data handling or acceptance evidence.

## Candidate-bound qualification

1. Use a disposable Linux VM you control, with a non-root account, no secrets
   or host integration (no shared clipboard, host sockets, mounted home or
   proxy). If unavailable, stop and report **not demonstrated**, not success.
   Before going offline, obtain the exact current PR head, base and merge ref
   from the PR. For example, in a new disposable checkout (replace variables
   with the live PR number and reviewed identities):

   ```sh
   git fetch origin "refs/pull/$PR_NUMBER/merge"
   git switch --detach FETCH_HEAD
   TESTED_SHA=$(git rev-parse HEAD)
   test "$(git show -s --format=%P HEAD)" = "$BASE_SHA $PR_HEAD_SHA"
   pnpm install --frozen-lockfile
   pnpm --filter '@nolia/ai-workspace-web...' build
   pnpm --filter @nolia/private-routing-qualification exec playwright install --with-deps --no-shell chromium
   ```

   The qualification explicitly selects the pinned full Chromium channel in headless mode, not the separate headless shell: the sandbox check reads Chromium’s built-in sandbox status page. Keep the sandbox enabled; do not substitute a system browser. Install
   system packages during staging, not during observation. Keep the checkout
   pristine and built assets unchanged. No Core infrastructure is needed.

2. In that disposable VM only, have its administrator create a new Linux
   network namespace containing **only loopback** (Linux iproute2 example:
   `sudo ip netns add nolia342`, `sudo ip -n nolia342 link set lo up`).
   Start a shell as the **unprivileged** test account inside it, using an
   empty environment with only that account's HOME, PATH needed for the
   staged Node/pnpm/browser, LANG and a private TMPDIR. Keep any credentials,
   proxies, host services and sockets out. Example invocation:
   `sudo ip netns exec nolia342 runuser -u noliaqa -- env -i HOME=/home/noliaqa PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 /bin/bash --noprofile --norc`.
   Adapt paths/account to the disposable VM. Inside, cd to the clean checkout
   and set the three SHA variables to the reviewed values. Record
   `id -u`, `ip -brief link`, `ip -4 route show table all`,
   `ip -6 route show table all`, `node -v`, the pinned Playwright version
   and the VM/OS. Only loopback and no off-loopback route are acceptable. Do
   not test an external address. Do not disable Chromium or host protections.
3. As that account, run the **exact candidate** suite:

   ```sh
   node tests/private-routing/run.ts --candidate "$TESTED_SHA" --pr-head "$PR_HEAD_SHA" \
     --base "$BASE_SHA" --assets apps/ai-workspace-web/dist --fixtures tests/private-routing/fixtures
   ```

   The server and sandboxed Chromium share this namespace. The suite checks
   exact commit parents, clean checkout, asset identity, loopback and sandbox,
   then exercises the [TD controls](../../docs/technical-designs/TD-AI-ROUTING-001.md).
   The production shell is also tested unmodified. For the fictional catalogue,
   the fixture substitutes only the HTML composition entry; compiled screen,
   routing and CSS assets are unchanged. A debugger observes the actual exported
   function, not a replacement or a logger in product code. Clipboard seeding
   happens only in a test-owned page in the disposable browser.

4. Save outside the checkout: the PR/head/base/merge SHA, command and exit status, environment and
   versions, printed asset digests and each control/journey verdict. Keep
   synthetic summaries only. Recheck the live PR identities before accepting
   evidence; a changed candidate needs fresh affected checks. Independent QA
   compares the results with the TD (including exact input comparison, ambiguity,
   tie, expiry, edit/undo and keyboard-selected normalized text), and assesses
   whether all material surfaces have evidence. In particular retain the separate
   cache key and Response-body results, each empty sender-side destination
   check (including a cancelled-before-network request), and withdrawal
   immediately after editing and again after undo. A failed, missing or skipped
   control, unavailable sandbox, outdated identity or omitted material surface
   **blocks acceptance and integration**. A green ordinary CI is not a substitute.
   Dispose of the VM afterwards. This command does not deploy or publish.
