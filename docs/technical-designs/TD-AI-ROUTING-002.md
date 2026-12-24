# TD-AI-ROUTING-002: Optional intent analysis on the Nolia installation

**Artifact status:** Proposed technical design for independent Readiness

**Content status:** Proposed

**Document type:** Technical Design

**Domain:** Nolia AI Workspace / installation, Web and private API

[Work #354](https://github.com/Oxelio/nolia-platform/issues/354) adds one
optional operation to the existing signed-in router, not a second application.
[ADR-0021](../architecture/decisions/0021-consent-for-installation-managed-analysis.md)
records the accepted circuit and consent rule. The choices below are a
reviewable implementation proposal, not a deployed service. The [private design](TD-AI-ROUTING-001.md)
and [approved specification, AC4–AC6](../specifications/SF-AI-ROUTING-001.md#13-acceptance-criteria)
remain authoritative for manual routing, eligibility and handoff.

## 1. Enable the service, not permission to send

Keep `desiredAnalyzer` in [installation settings](../../scripts/installation-config.ts)
as a preference. Add a separate, default-off managed option. Only an enabled
configuration **and** a current qualification record for this installation,
image digest, exact model/digest, backend and configuration generation can
supply an analyzer. A changed, revoked or missing record means manual only.
Do not infer availability from a model name or an environment variable.

Select an optional overlay in [the installer](../../scripts/installation.ts);
verify the rendered topology and effective containers in its [Docker checks](../../scripts/installation-docker.ts).
Only API and Ollama share the dedicated [internal network](https://docs.docker.com/compose/how-tos/networking/#internal-networks);
Ollama joins no other network, publishes no port and has no host network,
host-control socket, proxy or general egress. Pin the runtime image by digest;
turn off [Ollama cloud features](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)
at server startup. A named volume holds provisioned model files, never
request history. An operator provisions the exact model offline under a
separate mandate: no downloads on start or request. Turning the option off
invalidates outstanding attempts, removes the sender/overlay, and leaves
unrelated services and volumes intact. Deleting model data is a separate action.

Project only non-secret presentation fields (installation name/origin,
recipient, model and configuration generation) into the initial Web document
as inert, escaped data. No per-user grant in public HTML, generic environment
injection, page-entry discovery, readiness probe or extra shell request.

## 2. Establish whose excerpt it is, then ask once

The first admissible case is an identified owner disclosing their own selected
excerpt. An operator may record the owner's decision but may not grant rights
they do not hold. A typed or pasted claim, a current session, permission on
another document, or knowledge of a reference alone is insufficient. This
increment does not admit a third-party document or an unverified delegate.

Propose a short-lived owner-approved receipt, provided out of band to the
owner and held in tab memory. It identifies the authenticated subject, actual
material scope, purpose, both recipients, configuration generation and expiry.
It must let Web verify that **this exact excerpt** falls in scope before any
request. The API independently checks the subject and same material scope
against current, revocable authority before forwarding. A concrete candidate is an offline,
owner-approved detached signature over the exact UTF-8 excerpt and the
scope fields, using an established format and verifier. Web and API verify
that binding; the API additionally resolves the random grant reference in a
read-only, revocable installation record of trusted owner, scope and validity.
Keep only the non-content grant record at rest. The detached proof travels to
Nolia only in the previewed request; never forward or log it. Do not treat it
as a bearer credential. No new IAM role, permission service or claim that a
signature alone establishes ownership. A record that merely names an account
is not sufficient. No preflight containing the text,
a fingerprint or private answers. If an authoritative material binding is
unavailable, **do not enable sending**; the private feature remains usable.

The owner sees the exact two application messages, their named recipients,
purpose and relevant connection metadata before affirmative confirmation.
Keep the original draft separate. Freeze the selected bytes, original
revision, session, recipients, descriptor and payload at preview; change to
any of them, including edit then undo, invalidates the confirmation. Consume
it once. Cancelling before the action sends nothing; afterwards it discards a
reply but does not recall data already delivered.

## 3. Contract at each hop

1. **Browser → Nolia.** Propose `POST /v1/agent-routing/interpret` via
   [the existing Caddy ingress](../../apps/web/Caddyfile). First-party only:
   use the ordinary [session guard](../../apps/api/src/auth.ts) and require
   the exact trusted origin, not administrator rights, a bearer token, a
   public SDK or an MCP tool. Proposed JSON: opaque random attempt ID,
   expiry, revision, configuration generation, owner authority reference
   with its detached material-binding proof, and `text`. Reject
   extra fields. Show the exact payload and explain that Nolia receives
   normal session/Origin and connection metadata without exposing stored
   credentials. Never place text in the URL or headers. No client-supplied
   endpoint, provider credentials, question, model override or execution action.
2. **API → installation Ollama.** A feature-owned HTTP adapter, wired in the
   API composition root, sends only `model`, `state` (the selected text) and
   one fixed `questions.intent` object to the internal [decision endpoint](https://docs.ollama.com/capabilities/decision#choose-a-label),
   `POST /v1/systemone`. Use `type: "choice"` and fixed installation-versioned
   instructions and criteria for `planifier` (organize an action), `explorer`
   (examine alternatives), `ambigu` (intent unclear), `autre` (unrelated).
   Web previews those actual instructions and criterion descriptions from the
   same version as the adapter. Do not copy browser headers, user/grant IDs,
   original draft, questionnaire or profile fields. Do not follow redirects.
3. **Return to the tab.** Require the configured model and the single
   expected choice in `answers.intent`; validate its type and allowlisted
   label. Bound and discard documented probabilities, confidence and usage.
   Reject unexpected shape or authority fields. Return only `{intent}`; no
   raw provider error or response. The existing [Web port](../../apps/web/src/features/agent-routing/analysis.ts)
   treats it as a hint, never a permission or an override of an explicit
   answer. No server import of the private assessment package. An outage is
   not a catalogue with no eligible profiles. Handoff remains the exact
   original, not the excerpt, and never starts or contacts an executor.

## 4. Bound failure, replay and retention

Proposed caps: 4 KiB of UTF-8 excerpt, 32 KiB per serialized request, 16 KiB
decompressed provider response. A 6-second API deadline includes all checks
and reading the upstream reply; keep it inside the existing ingress timeouts
(8 seconds) and Web attempt life (30 seconds). Enforce one active request per
session and two per installation; reject instead of queueing. Claim the
random attempt ID atomically in existing Redis, with a 60-second lifetime;
reject expiry outside the fixed window. Store only opaque replay/short-lived
lease metadata, no text, content-derived identifier, raw session credential
or result. Account/session aliases must be opaque to this replay store and
must not correlate unrelated activity. On uncertainty (including store restart/loss within the replay
window), deny sends for at least that window or until continuity is proven. No retry, redirect, fallback, model
download or automatic conversion to another sender.

Recheck live session, origin, receipt scope, configuration and expiry before
the second hop. No body tracing, prompt logging, history, telemetry or
provider response persistence; sanitize errors and exclude payloads from
ordinary shell requests. An edit, descriptor/identity change, cancellation,
timeout or late reply cannot restore advice. If the API already received the
excerpt or Ollama processing may have started, do not claim no data was sent.

## 5. Bounded delivery evidence

After separate Readiness and an implementation mandate, test the real built
Web page **through Caddy and the API**, against an isolated HTTP stand-in
that speaks the actual choice protocol. Use [the four fictional French cases](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7909300549).
Count sends independently at Web and API; neither a mock return from the
page nor a single receiver log demonstrates the boundary.

- Open/type/paste/preview, use private questions, refuse, lack authority or
  change the preview before confirming: **0 / 0**. Changing only the excerpt
  under a valid grant for another excerpt must also fail.
- Current owner, matching excerpt and exact confirmation, including a double
  click: **1 / 1**. Compare both payloads to their actual previews; unchanged
  private markers must not leak via either hop, shell traffic, storage or logs.
- Grant/session/configuration expires or exact-origin admission fails between
  sends: **1 / 0**. No forwarding, retry or substitute recipient.
- Invalid model/label, oversized/decompressed response, timeout, 429 or
  redirect at Ollama: at most **1 / 1**, no further attempt. Edit/undo,
  cancel or sign out during the call: ignore any reply. Exercise limits,
  duplicate IDs, store loss and legitimate private fallback.
- Exercise installer off → on → off with fictional evidence: no unrequested
  pull, port exposure or unrelated data loss. A fictional eligible profile
  shows its four fixed values and unmodified original. The installed empty
  catalogue continues to offer no verified profile or handoff. Run ordinary
  CI and quality gates on the actual candidate.

These are planned checks, not live inference or desktop/GPU qualification.
CPU CI verifies the transport only. Real Kev/backend performance, AMD or
NVIDIA compatibility, real profile admission, the optional separate remote
fixture lane and full V1 acceptance stay with [#234](https://github.com/Oxelio/nolia-platform/issues/234).
There is no live trial, paid provider or product activation in this design.
