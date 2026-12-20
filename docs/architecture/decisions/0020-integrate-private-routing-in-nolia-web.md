# ADR-0020: Host private agent routing in the existing Nolia Web application

**Status:** Accepted

**Content status:** Canonical

**Document type:** Architecture Decision Record

**Domain:** Nolia AI Workspace / Web integration

## Context

A person who has started Nolia should be able to sign in and open the router
from the same navigation as their profile and notifications. The maintainer
[rejected a second Web application](https://github.com/Oxelio/nolia-platform/issues/342#issuecomment-7893877274)
and [requested a design without a new V1 MCP tool](https://github.com/Oxelio/nolia-platform/issues/342#issuecomment-7894115338).
[ADR-0019](0019-private-ai-workspace-web-routing.md) recorded the previously
accepted separate-client target. It was never integrated into the product.

## Options and trade-offs

1. **Keep a separate client.** A browser trace without a Core session is
   easier to interpret, but a second entry, build and startup do not deliver
   the requested journey. Linking, embedding or reverse-proxying that second
   client would still leave two applications to ship.
2. **Use the existing Web shell and decide in the tab (selected).** One
   installation, sign-in and navigation serve the feature. The policy stays
   independent of React and IAM. The cost is a narrow exception to the Web
   import boundary and a harder privacy check: normal shell traffic exists,
   even when the router makes no request.
3. **Make the existing API or MCP evaluate recommendations.** This would add a
   data recipient and a runtime dependency for a decision that needs only the
   facts in the tab. Access to Nolia does not authorize that transfer. No
   routing endpoint, tool, scope or backend is needed for the private path.

## Decision

- Mount a React route and localized navigation link in `apps/web`. Use the
  existing Web image, Caddy origin, installation and ordinary IAM session.
  A non-admin account suffices. IAM only controls access to the page; it
  cannot establish profile eligibility or permission to disclose.
- Keep the original, answers, results and selection in account-bound,
  transient tab memory. Do not retain them across loss/change of identity.
  Opening the page or typing does not analyze or send anything. Neither
  private assessment nor handoff sends data, writes history or starts an
  agent. Normal shell authentication and notification activity continues.
- Allow **one private feature adapter in Web** to consume only the public
  use case and its contract types from `@nolia/agent-routing`. The TypeScript
  application calls its domain. The rest of Web gains no permission to
  import business packages. Routing knows nothing of IAM, React, HTTP,
  storage or any executor. No API, OAuth, Worker or MCP component imports
  routing, and the feature works when MCP is disabled.
- A shared origin is **not** a security sandbox for the draft. The guarantee
  is about the Nolia application's handling of routing material, not privacy
  from browser extensions, other compromised code or a human copy action.
  Ordinary static assets and the page visit need not be invisible.
- The [functional specification](../../specifications/SF-AI-ROUTING-001.md)
  still separates private routing from optional remote analysis. This decision
  selects no remote transport, provider or real catalogue entry. It does not
  add a public API, MCP tool or automatic dispatch anywhere in V1.

## Acceptance and effective architecture

On 20 December 2026 the maintainer
[accepted the integrated journey and this structural target](https://github.com/Oxelio/nolia-platform/pull/348#issuecomment-7894799818)
at reviewed head `59defac3de7a312b160bed571375de4b85e69eef`. This decision
supersedes ADR-0019's separate-client target in the [register](README.md).
It does not authorize implementation, a browser trial or merge.

After an accepted implementation makes the boundary effective, update the
[overview](../overview.md), [dependency matrix](../dependency-rules.md) and
[package map](../packages.md) to describe exactly the feature adapter and
public export that ship. Until then those documents describe the system on
`main`, not this accepted target. [TD-AI-ROUTING-001](../../technical-designs/TD-AI-ROUTING-001.md)
sets out the candidate checks, ordinary entry point and private evidence.
