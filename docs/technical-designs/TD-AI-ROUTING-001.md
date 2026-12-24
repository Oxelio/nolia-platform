# TD-AI-ROUTING-001: The private router in the existing Nolia Web application

**Artifact status:** Reviewed implementation proposal for the accepted target

**Content status:** Proposed

**Document type:** Technical Design

**Domain:** Nolia AI Workspace / private agent routing

[Work #342](https://github.com/Oxelio/nolia-platform/issues/342) covers the
private, manual part of [#234](https://github.com/Oxelio/nolia-platform/issues/234).
The [functional specification](../specifications/SF-AI-ROUTING-001.md) owns
the approved V1 behavior and integrated Web amendment. On 20 December 2026
the maintainer [accepted the revised journey and structural boundary](https://github.com/Oxelio/nolia-platform/pull/348#issuecomment-7894799818).
[ADR-0020](../architecture/decisions/0020-integrate-private-routing-in-nolia-web.md)
supersedes [ADR-0019](../architecture/decisions/0019-private-ai-workspace-web-routing.md):
one authenticated route in the existing app, not a second site. This design
proposes how to implement and verify that target; it does not establish
Readiness or claim that the route exists.

**Related increment:** [Work #342](https://github.com/Oxelio/nolia-platform/issues/342)
has since delivered the private route; this document preserves that design.
[TD-AI-ROUTING-002](TD-AI-ROUTING-002.md) separately proposes the optional
installation-side analyzer. It adds no sender or requests to manual routing.

## Entry and authentication

Start the [ordinary managed installation](../development/getting-started.md#start-the-complete-local-stack)
with `pnpm infra up --dir .nolia/local --build` after its usual initialization.
Use the installation's canonical Web origin (default `https://localhost:5173`).
The existing [Caddy Web image](../../apps/web/Dockerfile) serves the same SPA
and its assets. No second workspace application, origin, port, preview
server, Compose profile or separately hosted page. Issuer and MCP can remain
disabled.

In the existing [React shell](../../apps/web/src/App.tsx), mount a lazy
`/ai/router` route and show **AI Router** / **Routeur IA** in the signed-in
navigation beside Profile and Notifications. Audit and administration keep
their existing access rules; this page requires an ordinary account, not
administrator privileges. Opening it does not start assessment.

- On a direct link or cold reload, wait for the existing session query,
  including when it is paused. Do not lose the path or show private state
  while identity is unresolved. If IAM confirms there is no session, use
  normal sign-in. An unavailable lookup is neither a confirmed identity nor
  a confirmed sign-out. Do not create a router session or query profiles.
- Carry only a fixed router continuation, proposed as
  `/signin?destination=ai-router`, never an arbitrary return address.
  Recognize that single literal marker on its own and map it to `/ai/router`.
  Do not accept query/fragment data from a requested router URL, duplicate
  markers or a supplied URL as that destination. After either password or
  required second-factor completion **and** in the already-signed-in redirect,
  use the same resolution. With no recognized destination keep today's
  fallback. Preserve the existing narrowly validated
  [OAuth consent continuation](../../apps/web/src/lib/oauth-continuation.ts);
  its protocol validator does not gain a router alternative.
- Key the private interaction to the confirmed shell identity and its session
  lifetime. Clear the draft, answers, decision, tie choice, handoff and
  pending callbacks on route exit, reload, sign-out, observed session loss or
  identity change. A successful unread-count response does not establish
  who is signed in.
- While the router is mounted, an ordinary protected shell request for the
  current session can return HTTP 401 with `authentication.unauthorized`,
  for example the unread-count query. Today the [shell](../../apps/web/src/App.tsx)
  does not pass that refusal to its [cached identity](../../apps/web/src/hooks/useCurrentUser.ts).
  On the first such response, clear the cached `currentUser` and the private
  interaction immediately, before retry, redirect or revalidation. Marking
  the query stale leaves its old value readable. Ignore completions from the
  retired session. Reopen only after IAM confirms the current identity,
  with a blank editor even for the same account. A timeout, offline error,
  5xx or resource-specific denial is not this session refusal. Do not add a
  poll or claim to detect a revocation that the shell has not observed.
- Clear private content on full-document departure as well as SPA route exit;
  do not rely on an unmount when the browser can freeze the entire document.
  On restoration keep the old UI unavailable from the first visible frame;
  do not trust a frozen identity or browser-restored form values. If the
  ordinary shell has not yet reconfirmed identity, keep the editor gated
  rather than starting a router probe. The history check below also covers
  an intentionally non-restorable document.

## Responsibilities and public contract

The Web feature owns the labelled editor and captured original in transient
tab memory. Without an analyzer it does not interpret arbitrary prose.
Ask a material question such as whether to explore a problem, plan a chosen
outcome or do something else; do not force the last into either role. No
draft, answer or decision belongs in React Query's cache, shared shell state,
history, logging, telemetry or persistent browser storage.

One feature-local adapter (target
`apps/web/src/features/agent-routing/routing-adapter.ts`) is its only
production import site for `@nolia/agent-routing`. The app imports this
feature, not a second application. The adapter imports only the **package
root's public assessment use case and its public contract types**. Map page
state to structured intent, hard needs, preferences and priority, admitted
catalogue and revision, scoped evidence and explicit evaluation time. Do not
pass the original, an excerpt, rewrite, digest, account identifier, browser
object or session credentials. The tab's monotonically changing revision
identifies an interaction, not its contents.

The TypeScript application in `packages/contexts/agent-routing` calls its own
domain and returns typed outcomes and reasons. No domain → application
dependency; neither layer imports React, browser APIs, other apps or
contexts, transport, SDK, Messaging or persistence. Only this named adapter
gets a Web → routing exception. No general Web → business-package permission;
no change to IAM, Audit, Notifications, OAuth, Worker or MCP contracts or
imports. No new service, HTTP path for routing, MCP tool or scope, database,
analytics event or analyzer adapter.

## Decision inputs and outcomes

A catalogue entry is one maintainer-admitted **complete profile**: identity
plus fixed harness, exact model label, reasoning configuration and persona.
Never mix settings from different entries. Admission identifies the profile;
it grants no rights. Restrict fictional profiles to test fixtures supplied to
the same routing contract. The ordinary runtime must neither contain fictional
defaults nor silently fall back to them when no real entry has been admitted.

Check capability and harness support separately from actual account/host
availability, access to the named resource, authority for the intended
operation, and permission for that destination to receive the **original**
for this purpose. Each attestation records its subject, responsible source,
applicable account/host, resource, action or destination/purpose, observation
date, validity limit or invalidating event, and a non-sensitive reference.
A confirmed hard mismatch or denial excludes the profile. Missing, expired,
conflicting or wrong-scope evidence is unknown, not confirmation or denial.

Return the [SF outcomes](../specifications/SF-AI-ROUTING-001.md#6-states-and-significant-transitions)
as follows:

- **Clarify:** ask one material question about the task or a competing
  preference. Follow an explicit priority; if an answer would not change the
  recommendation, do not ask.
- **Recommend:** rank verified eligible profiles only. Show all four fixed
  settings, why they fit, limits, unmet soft preferences and how current the
  decisive evidence is. Never relax a hard requirement. Show genuinely equal
  profiles without a default selection; catalogue order is not rank.
- **Needs confirmation:** when none is verified and a plausible candidate can
  be checked, retain every actionable fact and name who can verify it. Show
  other ownerless unknowns alongside those checks; no handoff. Reassess on
  new evidence, not on user optimism.
- **No match:** distinguish established incompatibility, unavailability or
  forbidden disclosure from **no verified match** when there is no actionable
  verification. A valid, empty admitted catalogue offers no profile.
- **Assessment unavailable:** an unreliable input set or assessment failure
  is not a no-match. Exclude an isolated malformed entry only if assessment of
  the remaining catalogue is reliable. Never leave an old handoff visible
  after failure.

## Revision, expiry and manual handoff

Every edit, including undo to identical text, withdraws advice, tie selection
and handoff. Discard late results for superseded revisions. Let the person
recheck applicable answers, never silently carry a choice across edits.
Changed answers, catalogue revision or decisive evidence also require fresh
assessment. Compute the next evidence boundary that changes the displayed
decision, including a refusal, confirmation or question. Withdraw stale
advice at that boundary, even without an edit. Recheck on return to the
result, at tie selection and immediately before offering handoff. A local
check cannot establish a remote revocation it has not observed.

Only a current verified recommendation, with an explicit human choice in a
tie, offers handoff. Keep the captured editor value separate from advice and
available for ordinary keyboard selection/copy. The person opens their own
destination. The app does not rewrite, copy to the clipboard, fill or submit
a form, open the destination, dispatch, start a session, or chain roles.
After assets load the shell still uses its ordinary authenticated functions;
private advice adds no transport, even an empty or same-origin attempt.
No routing material may leave through those calls, messages to other browser
contexts, URLs/history, persistence, logs or telemetry. The page never
contacts an analyzer, executor or MCP tool. No cold offline start or
browser-wide privacy claim follows.

## Delivery sequence after fresh Readiness and a new mandate

One bounded Developer mandate, with checkpoints A–D rather than native child
Tasks. Start the corrected candidate from current `main`, not by merging or
cherry-picking [#347](https://github.com/Oxelio/nolia-platform/pull/347) as a
whole. Its independent-client UI, preview, runner assumptions and dependency
map do not fit. Selectively re-evaluate the pure policy, typed contract,
expiry/confirmation fixes, frozen expectations and observer ideas. Prior
passes do not qualify the new composition.

1. **A · Contract, allowed import and packaging.** Declare routing as a direct
   Web workspace dependency and expose the use case through the package's
   real export. Build its public JS and declarations before Web's TypeScript
   and Vite steps, including in the [clean Web Docker build](../../apps/web/Dockerfile).
   The [Docker context](../../.dockerignore) excludes prebuilt `dist`; make
   no source alias or dependency on host artifacts to hide a missing build.
   Check the frozen install, actual export resolution, bundle and image
   without fixtures or a second app. Run allowed/rejected cases using the
   effective ESLint configs and actual repo-relative paths: only the named
   feature adapter may import the public entry; sibling pages, deep or
   relative paths, private aliases/re-exports and reverse imports from
   Core/routing must still fail. Cover identifiable static value/type/dynamic
   forms in both directions. Keep normal Vite configuration imports legal,
   including in a clone beneath a directory named `src`. The current
   [Web advisory](../../packages/tooling/eslint-config/advisory.mjs) and
   [context preset](../../packages/tooling/eslint-config/context.mjs) are
   not proof of this exception.
2. **B · Decision evidence.** With an explicit clock, replay the
   [frozen #237 oracle](https://github.com/Oxelio/nolia-platform/issues/237#issuecomment-7825441098)
   (11 cards and two controls in all 24 orders). Check outcomes, preference
   reasons, unmet trade-offs, unknowns and tied sets, not just profile IDs.
   Include V2-S versus V2-H, A1's tie, C2 versus C3 and A2's unknown harness.
   Test ambiguity, contrary preferences, denial, wrong scope, conflicting
   attestations, exact expiry of all material outcomes, mixed actionable and
   ownerless unknowns, empty versus malformed catalogue and late results.
3. **C · Web and installation.** Exercise the normal shell guard and both
   sign-in completion paths, localized navigation, ordinary user access,
   session/identity replacement, route exit and back/forward. Component
   tests cover labels, keyboard focus, clarification, all four settings,
   ties, expiry, no-verified-match and manual selection. Re-run shell
   regressions; no widening OAuth or redesigning unrelated routes. B and
   presentation-only parts of C can overlap only after A is stable and
   writes are independent.
4. **D · Candidate-bound evidence.** Build from the reviewed base/head and
   test the actual integrated feature as described below. Keep the existing
   full workspace validation and required Quality and external Sonar checks;
   no workflow, ruleset or required check is changed by this plan.

## D: what the built evidence must distinguish

**1. Unmodified installed product.** The maintainer starts the normal managed
stack, opens its canonical HTTPS origin, signs in with a disposable,
ordinary test account and follows **AI Router**. No second command to serve a
router, alternate port, admin promotion, MCP enrollment, preview or query
switch. Try direct entry, cold reload and sign-in return. Check loss of
session in a still-open tab and history restoration separately as specified
below. The normal catalogue contains only admitted entries; if it is valid but
empty, display no verified profile and no handoff. Inspect the built image
and dependency graph for exclusion of synthetic catalogues, harnesses and
hooks. This lane is the evidence for the shipped entry and normal composition.

**2. Controlled cases, clearly test-only.** On the same source candidate,
exercise the same signed-in shell, route, feature adapter and actual routing
use case with a test-only composition. Supply fictional catalogue/evidence
and a controlled clock outside ordinary composition. A separate test build
may substitute only those inputs and passive observation; list the exact
differences from the installed build. Do not add a demo URL, environment
toggle, exposed hook, synthetic profile, marker or fixture fallback to the
shipping bundle. Demonstrate plausible recommendation, genuine tie, named
confirmation, no match, expiry and unavailable states without qualifying any
real profile. A positive result in this lane is **not** a recommendation
observed with real entries or proof that the instrumented assets are identical
to the installed bytes.

**3. Privacy controls.** Use two distinct synthetic markers: one in the draft
and another only in a valid structured fact. No private accounts, requests,
credentials, session cookies or raw traces in a report. On both lanes record
what was actually covered; do not infer coverage from a common source tree.

- At the real exported assessment boundary in lane 2, observe the full
  argument list and let the call execute. Fix catalogue, answers, evidence
  and clock; compare two different drafts against exactly the same expected
  structured arguments, with no draft, digest or extra argument. Change
  only one structured answer as a positive control.
- On the installed build, record baseline observations on an otherwise
  equivalent signed-in shell page with the same clock/session/focus and
  polling schedule. During router actions, the ordinary application-level
  shell reads at this baseline are same-origin `GET /v1/iam/me` when the
  existing session query runs and `GET /v1/notifications/unread-count` when
  enabled for that user (currently on a 15-second interval). They have no
  query or body, no feature-supplied headers, and retain the established
  credentials mode. See the [shell](../../apps/web/src/App.tsx) and
  [Web API client](../../apps/web/src/services/api.ts). Separately inventory
  the exact same-origin static document/lazy assets in the built manifest
  and the exact reads for the ordinary sign-in/profile views before entering
  a draft (for example `GET /v1/iam/capabilities` when sign-in mounts).
  Match each request to its tab, view, initiator, phase, shape and frequency,
  not just its URL. No wildcard for the origin, `/v1/*` or same-path GETs.
  Distinguish browser-added metadata from application headers; reject extra
  or altered calls even without markers.
- **Explicit IAM actions.** Initial sign-in and later re-entry each allow one
  `POST /v1/iam/signin` only from the tab submitting the form, and one
  `POST /v1/iam/mfa/challenge/verify` only if a second factor is requested
  and submitted. A deliberate Profile sign-out allows one bodyless, queryless
  `POST /v1/iam/signout` in that tab only. The sign-in and challenge bodies
  have only the existing IAM fields (login and password; challenge ID and
  code, respectively). Keep all three calls same-origin with no query or
  feature-supplied headers; record no credential values. Reaching sign-in
  may load its inventoried reads/assets, not submit a form. No IAM action
  or page load allows routing material in a request.
- **Session loss without route exit.** After one disposable login, leave tab
  A on the marked router with a visible result; in the controlled lane also
  open the selectable original. Open Profile in tab B in the same session.
  Observe a successful ordinary unread-count read in A. Sign out in B and
  wait for server confirmation; **do not sign back in yet**. While A is still
  mounted with a fresh identity cache, keep or return focus to A without
  navigating. Observe its ordinary unread-count GET receive HTTP 401 with
  `authentication.unauthorized` from the local service, then its private
  content and handoff disappear without another identity result. Do not
  reload A or issue a probe. A mock 401, B's redirect or a clean remount is
  not this witness. In a component test, hold navigation and revalidation
  pending: the cache and private state must already be cleared, and late
  completions cannot restore them. Contrast a 5xx or transport failure with the refusal.
  Only after the mounted-tab witness, sign in as a second disposable account
  in B. A can reopen an empty editor only after its own successful IAM
  identity read for that account. Check same-account re-entry as well.
- **Document history.** Check React route exit/return and reload, but do not
  count either as a back-forward cache (BFCache) restore. In a separate case,
  navigate A from the populated router to a different top-level document;
  sign out in B while A is away, then use Back in A. Inventory those exact
  navigations as user actions. The
  [pinned Playwright Chromium defaults](https://github.com/microsoft/playwright/blob/v1.65.1/packages/playwright-core/src/server/chromium/chromiumSwitches.ts#L68)
  disable BFCache. Use a BFCache-capable launch with the same sandbox and
  confinement. Require a browser-issued `pageshow.persisted === true` on A's
  original document, with no prior content visible on restoration or after
  IAM resolves. If the product deliberately makes the router document
  non-restorable, establish the product-specific cause and a fresh document
  on Back; independently restore a cacheable control document
  (`pageshow.persisted === true`) under the same origin, browser, launch,
  instrumentation, session change and traversal. A reload or a false flag by
  itself proves neither path. Without the applicable witness, report **not
  demonstrated**.
- Exercise idle polling plus edit, assess and handoff, looking for attempted
  outputs before delivery or interception, including blocked requests,
  URL/history (including state), outgoing browser-context messages even
  without a receiver, storage and cache **keys and response bodies**,
  application logs, errors and telemetry. Ordinary session cookies, static
  asset caching and sanitized infrastructure events are not draft storage.
  Require no routing marker or derived data in ordinary traffic or these
  sinks and no routing-triggered network call, even if entirely unmarked.
  Compare full structured inputs and request shapes, not a marker scan alone.
- Prove each material observer with isolated sender-side positive controls.
  Distinguish an injected extra request identical in shape to a legitimate
  shell read, an altered query/header/body, and empty attempts to same-origin
  non-shell routes, an analyzer or an executor. Detect the initiating extra
  attempt even if blocked; never rely only on a server log. Exercise
  separate cache-key and response-body writes, cross-context sends, logs,
  history and navigation. Do not contact a real recipient or allow the
  test harness to deliver an unrecognized destination.
- Start the edit with both a recommendation and the selectable original
  visible; edit, then undo and verify both stay withdrawn. Also cover known
  expiry, account switch and recheck before handoff. For LF and CRLF paste
  cases with accents, indentation, tabs, trailing spaces, a blank line and
  final newline, compare the keyboard-selected handoff with the captured
  textarea value character for character after browser newline normalization.
  Check clipboard writes, submissions and launches with positive controls
  and require zero automatic actions in the private journey. The user's own
  copy or destination is not an application action.

## Operator, evidence and promotion

The [maintainer reserved the first browser trial](https://github.com/Oxelio/nolia-platform/issues/342#issuecomment-7877498733).
It is the first **integrated** built candidate, not the held standalone
preview. No agent runs that trial. Do not start a standalone preflight or a
one-off Actions job. The Developer supplies a concise runbook with candidate,
ordinary startup and test-only commands; independent QA reviews it before
the maintainer runs it. Record normal-product and instrumented evidence
separately. Existing unrelated browser CI does not substitute for either.

Plan observation in a disposable, isolated environment, with the candidate
images, locked dependencies and pinned full Chromium staged before observation.
Use the normal local Caddy/HTTPS, IAM and notification services with
disposable data. Keep the browser sandbox enabled; give the browser no host
credentials, proxy, mounted host home or host-control socket. Permit it to
reach only the local installation and test-owned loopback controls in the
respective lanes. An isolated VM with its external uplink disconnected and
OS-enforced loopback-only browser traffic can retain the stack's internal
service connectivity. Verify the confinement for IPv4 and IPv6, the actual
sandbox, the expected local ingress and receiver controls on that candidate,
without probing the public network. Request interception alone does not
establish confinement. Do not demand that normal Nolia run without IAM to
obtain a quiet trace.

Bind evidence to the exact live PR head, base and tested merge candidate,
including both parents, built image/revision, asset identities, browser,
test composition, commands and per-control outcomes. Report only redacted
results. A changed candidate requires renewed evidence under the
[candidate-bound policy](../development/testing.md#candidate-bound-validation-evidence).
Missing evidence, including an unavailable environment, is **not
demonstrated**; no waived control, merge, acceptance or release follows.

The [independent design re-review](https://github.com/Oxelio/nolia-platform/pull/348#issuecomment-7894384673)
preceded the maintainer's functional and structural acceptance. Before coding,
#342 still needs a fresh, independent [Readiness Review](../../external/software-engineering-method/readiness-review.md)
and a separate implementation mandate. [PR #347](https://github.com/Oxelio/nolia-platform/pull/347)
remains on hold; its CI is not evidence for the integrated route. Synchronize
the effective architecture owners when the integrated feature actually ships,
and perform Code, Architecture, Functional Compliance and independent QA
review on its own candidate. No reviewed proposal or green documentary PR
is a product result.

[#234](https://github.com/Oxelio/nolia-platform/issues/234) retains real
profile admission, the optional specifically consented remote analyzer (one
replaceable default per installation) and the four-person usability comparison.
This increment does not choose a provider or direct/relay topology, add a
routing API/MCP tool, exercise real accounts, migrate data, enable remote
analysis or complete those V1 obligations.
