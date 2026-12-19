# TD-AI-ROUTING-001: The private Web routing journey

**Artifact status:** Proposed

**Content status:** Proposed

**Document type:** Technical Design

**Domain:** Nolia AI Workspace / private agent routing

[Work #342](https://github.com/Oxelio/nolia-platform/issues/342) is a Product
Behavior Change / Complex. [SF-AI-ROUTING-001](../specifications/SF-AI-ROUTING-001.md)
owns the approved behavior; [ADR-0019](../architecture/decisions/0019-private-ai-workspace-web-routing.md)
records the accepted structural target. This design covers only the private
increment at baseline `a48c0d5c92790ec98782840e33ab473038492454`. It is not
a Readiness decision. [Work #234](https://github.com/Oxelio/nolia-platform/issues/234)
retains the full V1, including real profile qualification, the optional
consented analyzer and four-person V1 usability evaluation. None is a
dependency of private assessment with synthetic fixtures.

## Responsibilities and public contract

- **Web client** (proposed `apps/ai-workspace-web`): owns the labelled
  multiline editor, original value, interaction revision, structured answers,
  result and tie selection in transient tab memory. Blank input is handled in
  the editor. Without an analyzer the page does not claim to interpret prose:
  when it matters, ask whether the person wants to explore a problem, plan an
  agreed outcome, or do something else. Do not force the last answer into one
  of the first two.
- **Routing application** (proposed `packages/contexts/agent-routing`):
  exposes one public assessment entry. Inputs are the structured intent and
  constraints (hard needs, preferences and explicit priority), admitted
  catalogue and its revision, applicable evidence, and explicit evaluation
  time. No original, excerpt, rewrite, digest or browser object enters this
  contract. The client keeps its revision token; it does not identify a draft
  by its contents.
- **Routing domain:** determines eligibility and fit from those values. The
  application returns typed outcomes and their reasons. The allowed dependency
  path is Web client → exported routing application contract → routing domain.
  The client cannot import Core or routing internals; the domain cannot
  depend on the application. Neither routing layer imports UI, browser, transport, SDK,
  adapter, Core context or another app. Core does not import the new client or
  routing module. Neither a shared workspace glob nor an advisory warning
  enforces this contract. No I/O port, database, queue, public API, MCP,
  session, analyzer stub or messaging integration is needed.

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
  be checked, name the precise missing fact and who can verify it. Reassess
  on new evidence, not on user optimism.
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
assessment. While the result is visible, withdraw it at known expiry even if
the user has not edited. Recheck on return to the result, at tie selection
and immediately before offering handoff. A local check cannot establish a
remote revocation it has not observed.

Only a current verified recommendation, with an explicit human choice in a
tie, offers handoff. Keep the captured editor value separate from advice and
available for ordinary keyboard selection/copy. The person opens their own
destination. The app does not rewrite, copy to the clipboard, fill or submit
a form, open the destination, dispatch, start a session, or chain roles.
After initial assets load, neither draft nor structured facts may leave the
page through application-controlled network, cross-context messages,
URLs/history, persistence, logs or telemetry. The private page must not
contact Core, an analyzer or an executor, even without sending user data.
No cold offline start or browser-wide privacy claim follows.

## One candidate: implementation and evidence plan

The Technical Planner scopes **one Developer mandate**. A–D are ordered
checkpoints for that mandate, not independently assigned Tasks. After A,
B and presentation-only C may overlap only if they do not change the same
contract or files. Both feed D. No existing Core contract or data migrates.

1. **A. Boundary.** The Developer verifies actual package exports, build and
   effective lint configuration. Accept the public import; reject direct
   domain/deep/relative imports, routing → UI/Core/Messaging and Core → AI
   Workspace. Include allowed and forbidden controls for both directions.
   The [existing context preset](../../packages/tooling/eslint-config/context.mjs)
   enumerates four contexts and permits application-layer Messaging; the
   [Core Web advisory](../../packages/tooling/eslint-config/advisory.mjs)
   is warning-only. Neither is evidence for the new boundary.
2. **B. Decisions.** Use deterministic TypeScript cases with an explicit
   clock. Compare the [frozen #237 oracle](https://github.com/Oxelio/nolia-platform/issues/237#issuecomment-7825441098)
   (11 cards and two controls in all 24 orders, 312 decisions) without
   changing its labels. Compare outcomes, reasons, explicit unknowns and tied
   sets, not just a first profile. In particular test V2-S vs V2-H, A1's tie,
   C2 vs C3 and A2's unknown harness. Add separate cases for two intents on
   the same subject, blank/material ambiguity, competing priorities, denial,
   wrong resource, conflict, exact expiry and malformed vs unusable catalogue.
3. **C. Interface.** Wire B to the private editor. Exercise clarification,
   a four-setting recommendation (including a permitted cloud destination
   advised without contact), real choice within a tie, confirmation, no
   verified match and assessment failure. Include keyboard-only use, labels,
   visible focus, result changes, edit/undo, a late result, expiry without
   edit and recheck at handoff.
4. **D. Built-browser evidence.** Exercise the built client on loopback with
   independent synthetic markers: one in the draft and another in a valid
   structured fact (for example a fixture resource ID absent from the draft).
   Verify that the journey exercises both inputs.

   - **Routing call.** Observe the full argument list at the real exported
     assessment entry when the built Web client calls it. Let the actual call
     run; keep the observer in the test harness, with no product logging or
     new disclosure. Assess two different nonblank drafts with identical
     structured answers, catalogue and revision, evidence and evaluation time.
     Both calls must be observed. Require their arguments to equal the same
     expected inputs exactly, including nested fields and values: no draft,
     excerpt, digest or extra argument. As a positive control, keep the draft
     fixed, change one structured answer and require the observer to see
     exactly that change at the same entry.
   - **Page output.** Observe attempted requests (including blocked and
     same-origin calls), navigations and URLs/history, storage writes,
     application logs/telemetry, and outgoing messages to other browser
     contexts (for example `postMessage` on a `BroadcastChannel`, window, port
     or worker). Observe at the sender before delivery or blocking, even with
     no listener. After asset loading, require zero attempts to
     emit either marker on these surfaces throughout the private journey.
     In separate isolated controls, emit each marker on each material-bearing
     surface; for messaging, use a test-owned channel and verify that the
     observer detects the attempted send, not just receipt.
   - **Excluded destinations.** From startup through handoff, independently
     require zero attempted contacts with Core, an analyzer or an executor.
     Classify by destination, including same-origin routes, not by payload:
     marked, unmarked, empty and blocked attempts all count. In separate
     controls, attempt an empty request to a synthetic same-origin route for
     each of the three targets; require the observer to identify each target
     before the harness blocks delivery. An empty server log is not proof.
   - **Manual handoff.** Observe clipboard writes, submissions and launches.
     Prove each observer detects its action in an isolated control, then
     require zero automatic handoff actions in the journey. Paste CRLF and LF
     versions with accents, tabs, indentation, trailing spaces, a blank line
     and final newline; compare keyboard-selected handoff text character for
     character with the captured textarea value. Its line breaks are normalized
     to LF; this proves neither pre-paste byte identity nor the destination's
     handling.

   Use only synthetic controls; none may contact a real service or transmit
   outside loopback. A missing positive control or unobserved surface is not
   a pass.

## Runner, responsibilities and open evidence

The proposed execution route is a disposable non-root cloud Linux worker
using the repository's locked dependencies and sandboxed Chromium, as in the
[existing hosted Chromium job](../../.github/workflows/delivery-automation-validation.yml)
(`ubuntu-22.04`). Its [baseline run](https://github.com/Oxelio/nolia-platform/actions/runs/50544152182/job/155958496811)
passed sandbox prerequisites and the Core journeys. Install dependencies
before the observed run. Serve only the built AI client on loopback, in a
clean browser context with no account, credentials, outside access or Core
services. Keep fixtures and observer controls outside ordinary runtime
composition. The
[existing browser runner](../../tests/e2e/README.md) runs Core journeys: its
green result, or merely seeing a browser binary, does not verify #342.

Before Readiness, the Technical Planner and QA / Test Architect must name
the authorized operator and exact invocation for the private suite on a
disposable worker. Confirm that sandboxed Chromium, a loopback-only run and
observation of blocked attempts are available. No change to CI, real account, paid runner
or relaxation of sandboxing is presumed. If that path is unavailable, report
the missing prerequisite; do not substitute a mocked browser or a hosted
profile. During validation, QA independently verifies the built candidate
and positive controls. Record the exact tested SHA (distinguish PR head from
the CI merge candidate), comparison base, commands, runner/browser version,
observed surfaces, outcomes and unavailable evidence.

The Software Architect reviews separation and privacy; the Product / Domain
Analyst checks compliance with the approved SF, and the Code Reviewer reviews
implementation quality. The Developer supplies the focused evidence; QA
checks it against [candidate-bound validation policy](../development/testing.md#candidate-bound-validation-evidence).
Public exports require full-workspace validation and the
[required Quality and external Sonar checks](../project/delivery-pipeline.md#required-checks-on-main).
Next, independently review this preparation and perform a distinct
[Readiness Review](../../external/software-engineering-method/readiness-review.md)
for #342. This document neither passes that gate nor records any product test.
