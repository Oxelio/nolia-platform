# ADR-0021: Consent for analysis on the Nolia installation

**Status:** Accepted (24 December 2026), addendum to [ADR-0020](0020-integrate-private-routing-in-nolia-web.md)

**Content status:** Accepted

**Document type:** Architecture Decision Record

**Domain:** Nolia AI Workspace / optional intent analysis

## Context

The [private router](../../technical-designs/TD-AI-ROUTING-001.md) already
works in the signed-in Nolia Web app without sending a draft. [Work #352](https://github.com/Oxelio/nolia-platform/issues/352)
added a desired analyzer setting and a Web port; neither supplies a sender.
[Work #354](https://github.com/Oxelio/nolia-platform/issues/354) concerns only
the optional action that asks a model to classify a separately selected brief.
On a shared installation, “local to Nolia” does **not** mean “on my PC.”

## Options and decision

- **Stay in the tab.** The private questionnaire continues to work without
  Ollama, eligible profiles or any new request. It cannot run the installation's
  model. Keep this as the default, not as a second transport.
- **Call Ollama on the visitor's workstation.** Browser loopback designates a
  different recipient on every client. It cannot reliably identify the service
  selected by the installation operator. This option was not selected.
- **Use Nolia's existing ingress and a private installation service.**
  The signed-in Web app sends the approved excerpt to the **Nolia server**
  over its own HTTPS origin. Its authenticated, origin-protected API is the
  only client of **Ollama on that installation's private Compose network**.
  Both recipients must be named, even when the containers run on the user's PC.
  There is no browser-to-Ollama call, public developer API, SDK, MCP tool,
  cloud provider, automatic retry or fallback destination.

On 24 December 2026 the maintainer [accepted the third circuit and the following consent boundary](https://github.com/Oxelio/nolia-platform/issues/354#issuecomment-8030065959).
The feature is off by default. The first permitted case is an excerpt
belonging to an identified owner with verifiable authority for that material,
this purpose and both recipients. A signed-in session does not prove that
authority. When it cannot be established, the excerpt stays in the tab.
When it can, show the user what each recipient would get, including the
relevant metadata, and require a new explicit confirmation for **each send**.
A previous confirmation, an operator setting or a checkbox asserting
ownership cannot approve another disclosure. This rule does not authorize
handoff to an execution agent.

## Consequences and status

One installation can serve several clients without exposing Ollama. The
trade-off is a real additional recipient: once the API receives the excerpt,
a later refusal or timeout cannot undo that disclosure. Returning a validated
intent hint does not move eligibility, profile selection or manual handoff
out of the tab. The [approved functional specification](../../specifications/SF-AI-ROUTING-001.md)
and ADR-0020 still govern the no-send path. This addendum does not supersede them.

The [focused design](../../technical-designs/TD-AI-ROUTING-002.md) defines the implementation and tests. The maintainer [accepted the circuit and consent rule](https://github.com/Oxelio/nolia-platform/issues/354#issuecomment-8031261227) and separately authorized implementation after Readiness. This does not authorize activation, a real-model trial or a merge. The [architecture overview](../overview.md)
and [dependency rules](../dependency-rules.md) continue to describe the
shipped system; synchronize them only after a separately accepted implementation.
