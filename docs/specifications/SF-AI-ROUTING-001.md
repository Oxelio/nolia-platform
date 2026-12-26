# SF-AI-ROUTING-001: Selecting a predefined agent for a task

> **Artifact status:** Approved
>
> **Content status:** Canonical
>
> **Document type:** Functional Specification
>
> **Domain:** Nolia AI Workspace / intelligent agent routing

## Work / authority context

**Work:** [#234](https://github.com/Oxelio/nolia-platform/issues/234), Product Behavior Change / Complex.

**Baseline approval:** [Human Functional Approval, 18 December 2026](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7838390702). This specification describes approved target behavior, not a shipped product, readiness or implementation authority. It incorporates the maintainer’s [free-text decision](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7837420070), [remote-analysis consent decision](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7837502374) and [installation-default decision](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7838021804) into the [initial draft](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7828426541).

**Integrated Web amendment:** After [specifying the existing Nolia Web application](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7893879213), the maintainer [approved the revised journey on 20 December 2026](https://github.com/Oxelio/nolia-platform/pull/348#issuecomment-7894799818). This approval covers the access, privacy and acceptance conditions in §§2, 3, 8, 10 and 13. The original AC1–AC7 are unchanged. [#342](https://github.com/Oxelio/nolia-platform/issues/342) is the private increment; #234 still owns the full V1, including optional explicitly consented remote analysis, real catalogue qualification and overall usability evaluation.

Project sources: [AI Workspace vision](https://github.com/Oxelio/nolia-platform/blob/c5f5b0ffc4a12656f7f7b71ae16235fc5da4bfc5/docs/project/ai-workspace/vision.md), [scope](https://github.com/Oxelio/nolia-platform/blob/c5f5b0ffc4a12656f7f7b71ae16235fc5da4bfc5/docs/project/ai-workspace/scope.md), [specification template](https://github.com/Oxelio/nolia-platform/blob/c5f5b0ffc4a12656f7f7b71ae16235fc5da4bfc5/docs/project/templates/functional-specification.md), [Method Profile §4](https://github.com/Oxelio/nolia-platform/blob/c5f5b0ffc4a12656f7f7b71ae16235fc5da4bfc5/docs/project/project-method-profile.md#4-human-authority-policy) and [delivery ownership](https://github.com/Oxelio/nolia-platform/blob/c5f5b0ffc4a12656f7f7b71ae16235fc5da4bfc5/docs/project/delivery-pipeline.md#2-delivery-platform-and-ownership). Source explorations: [#235](https://github.com/Oxelio/nolia-platform/issues/235#issuecomment-7823339890), [#236](https://github.com/Oxelio/nolia-platform/issues/236#issuecomment-7823396971), [#237](https://github.com/Oxelio/nolia-platform/issues/237#issuecomment-7825712643).

## 1. Business context / problem

A model may understand a code change while its agent cannot read the repository, edit it, or receive its contents. A useful answer tells the user which complete profile fits, what still needs checking, or why none fits.

## 2. Functional objective

In a minimal Web app, describe an idea, task or problem in your own words. Get advice you can act on without changing the request. You decide which agent, if any, to use and transfer the original wording yourself.

**Entry point.** Start Nolia as usual. In the existing signed-in Web application, choose **AI Router** (**Routeur IA** in French). You do not need a second site, an extra service, an MCP client or an administrator to enable the page for your account.

## 3. Actors and authorization

- **Requester:** describes the intended work, constraints and permitted destinations. A request, pasted instruction or preference cannot grant rights the requester does not hold.
- **Installation operator:** configures one replaceable default analysis model for the installation, without changing application code. Configuration is not permission to transmit.
- **Analyzer:** interprets the request to help select a profile. **Execution profile:** the predefined agent that could later do the task. Permission to analyze is not permission to share with that agent or to execute the task. A person confirming account, host or resource access can speak only for that scope; the evidence rule is in §12.

**Access.** An ordinary authenticated Nolia user can open the router by navigation or directly. While Nolia is still resolving identity, keep the requested destination without displaying the editor. If sign-in is required, use normal Nolia sign-in, including a required second factor, then return to the router. Carry only the known router destination, never a request, answer or arbitrary return address. Nolia sign-in grants neither access to a recommended profile nor consent to share anything with it.

## 4. Scope and non-goals

V1 covers free text, optional remote analysis, private structured questions, an explained result and manual handoff. Each execution profile has a fixed harness (execution environment), exact model label, reasoning configuration and persona. The router does not create or alter profiles or silently swap settings.

No prompt rewriting, dispatch, automatic Analyst → Project Manager sequence, agent conversations or sessions, project/Work management, workflows, orchestration, account discovery, administration UI, persistent memory or adaptive learning. No public CLI/API/MCP or commercial distribution. No per-request or workspace analyzer selector; [#339](https://github.com/Oxelio/nolia-platform/issues/339) is strictly post-V1. No provider, model, new paid service or deployment is authorized here.

## 5. Functional rules and invariants

1. **Eligibility before ranking.** Identify hard needs: required capability and harness support, effective account/local availability, access to the actual resource, authority for the intended operation, and whether the execution destination may receive the material. These are separate checks. Documentation or an enabled catalogue entry does not prove access; access does not confer authority.
2. Exclude a known unsupported, denied or unavailable profile. Missing, stale, conflicting or wrong-scope evidence for a hard need is **unknown**, never verified. A good fit cannot override either result.
3. Rank only eligible profiles by fit to the requested activity and relevant preferences. Explain which preference counted. A verified profile may miss a _preference_, never a _requirement_. If preferences compete, follow the requester’s stated priority. If no priority is stated, ask one focused question only when the answer would change the recommendation. Catalogue order, a shared model label or surplus capabilities do not prove one profile is better. Disclose genuine ties; do not manufacture a winner or invent weights. See the [maintainer’s preference decision](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7842257282).

## 6. States and significant transitions

| Result                     | What the user can do next                                                                                                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Clarify the request**    | The input is blank, the intended action is materially ambiguous, or the choice between competing preferences without a stated priority would change the recommendation. Ask one focused question whose answer can change the result, then reassess.     |
| **Recommended**            | Current evidence supports every hard requirement. Show the best-supported choice or the genuinely equal choices; the user may select one and transfer manually.                                                                                         |
| **Needs confirmation**     | No profile is verified, but a plausible candidate has an actionable unknown. Name the exact fact and who can check it. Reassess on a new answer; do not offer a handoff yet.                                                                            |
| **No match**               | No eligible profile can be recommended. Say whether a capability is absent, a destination is forbidden or a profile is known unavailable. If evidence cannot be verified and there is no actionable check, say “no verified match,” not “incompatible.” |
| **Assessment unavailable** | The app cannot reliably assess the request. An analyzer outage does not mean there are no suitable agents. Offer the private path where usable; do not disguise an error as a selection result.                                                         |

## 7. Functional dependencies and interactions

The decision uses the request or private answers, allowed destinations, fixed profiles and dated evidence about accounts, hosts and resources. Private questions cover facts such as “Must the environment be read-only?” and “Where may this material go?” They require no remote analyzer, live provider session, connection to the agent or local language model.

## 8. Observable behavior / UX expectations

Show the profile’s four fixed settings, the reason it fits this task, material limits, and how current the decisive evidence is. For a tie, show what the profiles share and let the user choose; display order is not rank. Only a recommendation offers manual handoff. Make the user’s **original text** available unchanged, separate from explanations and any shorter analysis brief. The user selects/copies it themselves. The app does not write to the clipboard, populate an external form or start a session.

**Private interaction.** Opening the page, typing and pasting do not start an analysis. The user explicitly asks for private advice. Keep the original in this tab while they work on the page. Editing it, even undoing back to the same words, withdraws the old advice and handoff. Withdraw advice when its decisive evidence expires, even without an edit. Leaving or reloading the page, signing out or changing accounts clears the private interaction. If Nolia learns from an ordinary shell request that the session is no longer valid, clear the editor, answers, result and handoff immediately, even while the router is still open. A network failure alone is not sign-out. Returning through browser history or signing in again, even as the same person, must not bring back a previous draft, answer, result or handoff.

## 9. Errors, edge cases and failure behavior

Exclude a malformed profile; if the catalogue cannot support any reliable assessment, report unavailability. A refusal, cancellation, edit or analyzer failure must not trigger another transmission or a silent substitution. Offer private questions instead. If an authorized attempt fails, do not promise its payload never reached the recipient.

## 10. Security and privacy requirements

Typing, pasting and asking for advice are **not consent**. Before any remote analysis, show the **actual named recipient**, not just a model label, and the **exact outgoing payload, including metadata**. The user may prepare a separate, reduced brief; the app never rewrites the original. Require an affirmative decision for that specific version and recipient. A change to text, metadata or recipient invalidates consent: show the new preview and obtain new consent before sending. If disclosure is forbidden, uncertain or declined, do not transmit. Use private questions instead.

Do not send unapproved content for classification, previews, logging or telemetry. No silent retries or failover, no stored prompt history, no automatic transfer to the execution agent. Its eligibility must reflect the material the user would actually hand off, not just a reduced brief approved for the analyzer. No provider retention contract is assumed.

**Boundary for the integrated page.** Signing in, fetching Nolia's own page assets or updating the usual unread count is normal. The router must not initiate an extra request to Nolia or elsewhere to enter, clarify, assess or offer manual handoff. No draft, structured answer, derived identifier or result may be attached to those ordinary requests, their URLs, logs or telemetry, or saved in application storage. A private recommendation may name a permitted remote profile without contacting it. No outgoing analysis is enabled by this increment; the specific consent requirements above continue to apply separately to the full V1.

## 11. Functional alternatives considered

Questionnaire-only intake was rejected as the main journey; it remains a private alternative. Mandatory remote analysis would make refusal unusable. A hard-coded analyzer is difficult to replace; workspace/request selectors add choices V1 does not need. As #235 showed, model-only priority can favor an unusable agent. Retain the prototype’s explanation and no-match concepts, not its runtime, catalogue priorities or thresholds. Automatic dispatch would remove the user’s decision to act.

## 12. Accepted functional defaults

1. **What counts as verified?** Current, direct confirmation from someone responsible for the relevant account, host or resource may establish availability, access or authority only for the stated subject, action, scope and time. Expired or conflicting evidence, a material change, or the end of the request’s scope makes the evidence unknown. An immutable model revision is required only when the task itself requires it.
2. **What if only a preference cannot be met?** Show the verified alternative immediately with the trade-off explained. Do not relax hard requirements, invent a tie-break or present unverified profiles as usable. Apply the preference and clarification rule in §5 and show genuine ties.
3. **Catalogue authority.** The maintainer [validates the shared entries](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7842877451). In the [approved private-only extension](SF-AI-PROFILES-001.md), an individual owner can also admit their own active declarations to an explicitly loaded, short-lived catalogue. Neither source of catalogue membership selects a provider or account on the user's behalf, verifies compatibility, or grants access, disclosure or execution. The router itself still does not create, edit or fetch profiles.

## 13. Acceptance criteria

Approved acceptance criteria; **not executed product tests**. The [frozen #237 fixture and controls](https://github.com/Oxelio/nolia-platform/issues/237#issuecomment-7825441098) are evidence about a synthetic decision rule, not live access, model quality, user preference or savings.

- [ ] **AC1 · Intent.** Given eligible profiles, a loose idea can lead to idea analysis; an explicit request to turn the idea into work can lead to project management. If the intent would change the recommendation and is unclear, ask one targeted question. Neither example starts a workflow.
- [ ] **AC2 · Eligibility/outcomes.** Replay 11 frozen cards and 2 controls in all 24 catalogue orders (312 decisions); compare outcomes and reasons. V3 lacks the simulator; C2’s fixer is known unavailable; C3 needs current availability evidence; A2 needs harness confirmation. No ineligible recommendations or unknowns labelled verified. Also cover a denied operation, conflicting evidence, blank input, malformed catalogue and assessment failure.
- [ ] **AC3 · Preferences/ties.** Under the approved §12 default, V2-S offers verified F when read-only was preferred and R is unverified. V2-H requires read-only: ask about R’s availability; never offer F. A1 shows R and L tied in every order. When two preferences compete, honor an explicit priority; otherwise ask only if the answer changes the recommendation. If the choice is immaterial, do not ask. The fixture scores a single matching soft preference (persona or read-only); this does not set production weights.
- [ ] **AC4 · Remote disclosure.** With synthetic markers, entering text, viewing a preview, declining or cancelling sends no unapproved content, including via logs or telemetry. After consent, the app sends only the previewed payload and metadata to the named analyzer. Change only the text, only the metadata or only the recipient: each requires fresh consent. A failure causes no further transfer.
- [ ] **AC5 · Independent paths.** Decline, lose the analyzer, or disallow its destination: private questions still work. S1 can identify a local profile; S2 reports the execution destination restriction; S3 can identify permitted F privately while withholding the unapproved analyzer. No result contacts or starts F. An analyzer outage alone is not a catalogue no-match.
- [ ] **AC6 · Configuration and handoff.** The operator can replace the installation default without changing code; no workspace/request picker or silent replacement. A recommendation shows all four settings, reasons, limits and manual next step. Even when the analyzer saw a reduced brief, the handoff preserves the original wording and line breaks. Zero application clipboard writes, external form submissions, agent launches or downstream chains.
- [ ] **AC7 · Evaluation.** Proposed usability check: four people on matched synthetic tasks without help, each distinguishing a recommendation from withheld advice and demonstrating the right next step. Use separate, counterbalanced tasks against manual selection; record time and errors descriptively. For any later analyzer replacement, use the same cases to compare suitability, clarifications and invalid recommendations (target: zero); report latency and cost only if actually measured. No live trial, savings target or measured benefit is claimed here.

### Integrated acceptance for the private increment

These approved criteria supplement AC1–AC7. They are not evidence that any test has passed.

- [ ] **Entry and identity.** From an ordinary installation with MCP disabled, a non-admin signs in, follows the router link in the existing navigation and returns to the same page after a direct-link sign-in. A cold authenticated reload waits for identity and opens a blank editor. No outside return URL is honored. With the router still open, sign out in another tab: when the router tab receives a genuine session refusal, its private content and any manual handoff disappear without an edit, reload or user navigation. No prior content reappears after a confirmed sign-in or when returning through browser history, including a restored document.
- [ ] **Private advice within a normal shell.** With different synthetic markers for draft and structured answers, distinguish expected shell requests from extra requests, including same-origin, blocked and empty attempts. Require zero routing-triggered transport, persistence, cross-context disclosure or application logging of routing data, and no clipboard write, launch or form handoff by the app. Hold other conditions fixed while typing, assessing, editing, undoing and waiting through normal notification activity.
- [ ] **An honest result in the installed app.** With no admitted profiles there is no verified recommendation or handoff; do not display a demo profile. In a separate test-only composition, demonstrate AC1–AC3 and the private portions of AC4–AC6 using the same feature. A clearly labelled fixture and a passing test are not evidence of actual account access, the optional analyzer or AC7.

## 14. Human approval

**Decision:** The baseline and the integrated Web amendment have Human Functional Approval. The amendment adds the private journey in the existing app; neither approval is a product test or a Readiness result.

**Previously approved scope:** V1 functional behavior and AC1–AC7, including the two defaults in §12 and the later rule for competing soft preferences.

**Authority / record:** [Original specification](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7838246656), [human approval](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7838390702), [competing preferences](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7842257282), and [catalogue ownership](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7842877451). [ADR-0020](../architecture/decisions/0020-integrate-private-routing-in-nolia-web.md) records the structural decision. Neither approval selects an analyzer, execution profile or provider, or authorizes implementation, transfer, deployment or spending.
