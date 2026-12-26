# Nolia AI Workspace — Product scope

> **Content status:** Canonical
>
> **Document type:** Scope
>
> **Domain:** AI Workspace product direction

## First increment: intelligent agent routing

In the first Web journey, a person describes an idea, task or problem. The
[functional specification](../../specifications/SF-AI-ROUTING-001.md)
defines the approved target: the private journey starts in the existing
signed-in Nolia Web app, not a second application. The router recommends a **predefined agent profile**
only when its suitability and eligibility can be established.
Each profile has a fixed execution environment (harness), model, reasoning
configuration and persona. The application explains the choice and shows the
configuration. The user manually transfers the request to the chosen agent;
recommending a profile never starts it.

Suitability for the task is not enough. Distinguish documented compatibility
and harness support from verified account or local availability. Do not present
a known unavailable or incompatible profile as usable. If an important fact is
unknown, say what needs confirming; if no suitable profile is available, say
so. Confidentiality matters before any remote analysis of the request, not
just before the user transfers it to the agent.

## Approved follow-on: private personal profiles

[Work #238](https://github.com/Oxelio/nolia-platform/issues/238) has a separate [approved functional specification](../../specifications/SF-AI-PROFILES-001.md) for private profile management in the existing Web app. It preserves the four starters and the private, recommendation-only router. It is not part of the original routing increment or a claim that personal profiles have shipped. Publication and sale remain a [separate future idea](https://github.com/Oxelio/nolia-platform/issues/363).

## Outside the first increment

- Creating or editing profiles, graphical profile administration or changing a
  profile's configuration to make it fit a request.
- Dispatch, conversations, execution sessions, project or Work management,
  configurable methods and workflows, or multi-agent orchestration.
- Persistent memory, adaptive learning, public CLI/API/MCP interfaces and
  commercial distribution.

The [product vision](vision.md) describes the longer-term direction. It does
not choose a provider, hosting arrangement, configuration format or routing
algorithm. The historical router is a source of research evidence, not an
implementation baseline or a compatibility requirement.

## Delivery boundary

Use the existing Works and milestones. [Work #235](https://github.com/Oxelio/nolia-platform/issues/235)
is the first selected investigation; it is not permission to implement
[the routing increment (#234)](https://github.com/Oxelio/nolia-platform/issues/234)
or create speculative Works for memory or autonomy. D1–D10 establish product
direction, not an Approved Functional Specification or a readiness decision.
Exact behavior and acceptance criteria belong to a human-approved
[Functional Specification](../../specifications/README.md).
