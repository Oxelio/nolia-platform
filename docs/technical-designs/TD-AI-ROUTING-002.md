# TD-AI-ROUTING-002: Optional intent analysis on the Nolia installation

**Artifact status:** Accepted design for the bounded #354 implementation

**Content status:** Accepted

**Document type:** Technical Design

**Domain:** Nolia AI Workspace / installation, Web and private API

[Work #354](https://github.com/Oxelio/nolia-platform/issues/354) adds one
optional operation to the existing signed-in router, not a second application.
[ADR-0021](../architecture/decisions/0021-consent-for-installation-managed-analysis.md)
records the accepted circuit and consent rule. The choices below are an
accepted implementation boundary, not a qualified live service. The [private design](TD-AI-ROUTING-001.md)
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

In the enabled overlay, the installer provisions one receipt issuer for the
installation. In the initial Web document served by the existing HTTPS
ingress, publish only inert, escaped public data: installation ID/name and
canonical origin, recipient, model, configuration generation, and the issuer
ID and public verification key for that generation. The key comes from
operator-controlled installation configuration, **not** from an imported
receipt. Its private signing key stays with offline provisioning, never in the
Web, API or Ollama container. Bind the descriptor to the page's actual origin;
rotating the key changes the generation and invalidates earlier receipts. No
per-user grant, signing secret, generic environment injection, discovery
request or new endpoint is part of this bootstrap.

## 2. Establish whose excerpt it is, then ask once

The first admissible case is an identified owner disclosing their own selected
excerpt. An operator may record the owner's decision but may not grant rights
they do not hold. A typed or pasted claim, a current session, permission on
another document, or knowledge of a reference alone is insufficient. This
increment does not admit a third-party document or an unverified delegate.

During offline provisioning the installation issuer records a decision from
the independently identified owner for a specific source and scope. It
attests that decision with a short-lived detached signature binding the exact
UTF-8 excerpt, random grant reference, owner's account subject, material scope,
purpose, both recipients, installation ID/origin, generation and expiry.
Deliver this owner-approved receipt out of band; the tab holds it only in
memory. Do not send a draft or its fingerprint anywhere to obtain or refresh
a receipt. Without an existing applicable proof, use the private questionnaire.

Before enabling confirmation, the tab verifies the signature with a standard
verifier using **only the public key in its own HTTPS bootstrap**. Require the
configured issuer, actual installation/origin and generation, the signed-in
subject from the existing shell, the exact selected bytes and all scope,
recipient, purpose and time constraints to match. Never accept a key or key URL
from the receipt or fetch a missing key. Missing trust, an unknown signer or
any mismatch keeps the excerpt in the tab. A valid signature records the
issuer's attestation; it is not consent for this send or a bearer credential.

Before forwarding, the API independently verifies the same binding against
its own installation configuration and the authenticated subject. It resolves
the grant reference against the current read-only, revocable record of owner,
scope and validity; neither a client assertion nor a valid offline signature
alone proves the grant is still active. Keep only the non-content grant record
at rest. Only the previewed request carries the detached proof to Nolia;
never forward or log it. No new IAM role, permission service or preflight.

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
  change the preview before confirming: **0 / 0**. Keeping the same subject,
  excerpt and model, try a receipt from an untrusted signer (including one
  supplying its own key), then one from another installation: **0 / 0** in
  each case, with no lookup. Changing only the excerpt under a genuine grant
  for different bytes must also give **0 / 0**.
- A genuine, current receipt from this installation for the signed-in owner
  and exact excerpt, followed by fresh confirmation (including a double
  click): **1 / 1**. Compare both payloads to their actual previews; unchanged
  private markers must not leak via either hop, shell traffic, storage or logs.
- Revoke a genuine grant in the API's record after local verification but
  before forwarding: **1 / 0**. The first hop cannot be undone. An expired
  session/configuration or failed exact-origin admission also gives **1 / 0**. No forwarding, retry or substitute recipient.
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

Operator setup and offline receipts are described in [managed intent analysis](../operations/managed-intent-analysis.md).
