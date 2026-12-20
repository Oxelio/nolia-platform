# ADR-0019: Separate private AI Workspace routing from Core Web

> [ADR-0020](0020-integrate-private-routing-in-nolia-web.md) supersedes this separate-client target. The original decision below was accepted on 19 December 2026 but never became effective.

**Status:** Superseded

**Content status:** Canonical

**Document type:** Architecture Decision Record

**Domain:** Nolia AI Workspace / private agent routing

## Context

The [approved routing specification](../../specifications/SF-AI-ROUTING-001.md)
lets a person ask for advice without disclosing a draft or contacting an
executor. Core Web [loads the Core session when its shell mounts](https://github.com/Oxelio/nolia-platform/blob/a48c0d5c92790ec98782840e33ab473038492454/apps/web/src/App.tsx#L66-L72).
Core is not the assumed backend of AI Workspace under the
[Project Method Profile](../../project/project-method-profile.md).

## Decision

The maintainer [accepted the private boundary and preparation order](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7875088185)
and [assigned the private increment to Work #342](https://github.com/Oxelio/nolia-platform/issues/234#issuecomment-7875551270).
This is an **accepted target**, not the effective runtime architecture.

Use a separate AI Workspace Web client. The tab owns the editor and its
original text. The client calls the exported application contract of a
distinct TypeScript routing module; the application calls its domain rules.
Pass structured answers, admitted profiles, scoped evidence and evaluation
time, never the draft or a digest of it. Neither the Core Web shell/session
nor any service, analyzer or executor participates in private assessment.
The person opens the selected destination and transfers the original.

## Alternatives and consequences

- **Mount the page in Core Web:** reuses a shell, but introduces a session
  lookup the private page does not need and couples two products' lifecycles.
- **Decide on a server:** centralizes execution, but adds a trust and
  availability dependency for a decision that needs only the local facts.
- **Separate client and routing module (selected):** the decision can be tested
  without a browser or I/O, and the private page needs no Core credentials.
  The cost is another entry point and explicit packaging and dependency checks.
  Two workspaces alone do not prove isolation or prevent browser output.

## Target and synchronization

The [technical design for the separate client](https://github.com/Oxelio/nolia-platform/blob/6faa5e992a8f7ca3d5a918d1e8325937ff4239d0/docs/technical-designs/TD-AI-ROUTING-001.md) proposed
the private contract and its evidence. Preserve Core's existing dependencies
and public contracts. Synchronize the [architecture overview](../overview.md),
[dependency rules](../dependency-rules.md) and [package map](../packages.md)
only when implementation makes the new boundary effective. This record selects
no analyzer, provider, profile or deployment and does not authorize coding.
