# ADR-0022: Keep personal-profile management outside private assessment

**Status:** Accepted target, 26 December 2026. Not yet effective.

**Document type:** Architecture Decision Record

**Domain:** Nolia AI Workspace / private profile declarations and account-data rights

**Decision owner:** Maintainer. [#238](https://github.com/Oxelio/nolia-platform/issues/238) has [functional approval](https://github.com/Oxelio/nolia-platform/issues/238#issuecomment-8102626254) and [explicit architectural acceptance](https://github.com/Oxelio/nolia-platform/issues/238#issuecomment-8102927915), not implementation authority or a release. This is an accepted addendum to [ADR-0020](0020-integrate-private-routing-in-nolia-web.md); it does not change [ADR-0021](0021-consent-for-installation-managed-analysis.md).

## Context

A person must find a saved declaration on a second device. The private router must also remain usable without profile traffic, and a declaration must not outlive the account's final erasure. These are three different operations: save the owner's declared settings, assess the current task privately, and exercise an account-data right. Today the router has only four frontend starters and its domain does not depend on storage or IAM. Making a database call when the user types, or admitting a stored declaration as proof of access, would solve the wrong problem.

## Options considered

| Option                                                                                                                                | Cross-device and account rights                                                              | Consequence                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Store profiles entirely in browser storage, or export/import a file                                                                   | Cannot guarantee the owner's catalogue on another device or account-wide erasure             | Adds lasting browser data to the private path. Reject.                                                                                                                       |
| Put profiles inside IAM or make the routing context an authenticated CRUD service queried when opening the router                     | Can supply durable data                                                                      | IAM would own model/persona policy or the private assessor would acquire identities, I/O and network timing. A protected listing still makes private-route requests. Reject. |
| Give declarations a small owner inside the existing API; load an explicit account-scoped snapshot in management; keep assessment pure | Supports cross-device management, rights and private routing without a second app or service | Adds a persistence owner and a precise account-lifecycle bridge. **Recommend.**                                                                                              |
| Use the same management split but clean records only through asynchronous deletion events                                             | Simpler physical schemas                                                                     | A final erasure could leave readable private text, and the existing post-erasure fact uses a pseudonym, not a reversible owner selector. Reject as sole erasure mechanism.   |

## Accepted structural decision

1. A private profile-declaration context owns saved personal records. The existing Nolia API authenticates owner-only, first-party management operations. Its Kysely adapter uses the existing PostgreSQL database. The routing context remains calculation-only and does not import profile persistence, IAM, HTTP or Audit. A starter is not another owner's database row.
2. Keep the account dependency **narrow and explicit**: the profile table's immutable owner ID references the IAM account with final-delete cascade; this physical integrity constraint is not general permission to read IAM tables. An IAM-owned export-contribution port reads only the verified owner's disclosable current declarations via composition. No business-domain import of profile storage by IAM. The final deletion transaction, not a best-effort event or post-hoc search, removes the rows. No new service, consumer, public API, MCP tool or privilege for administrators to inspect personal profiles.
3. Only the authenticated management view can request the owner's active catalogue. It passes plain declarations through short-lived, account-bound, in-memory state to the existing Web router, never a repository, authenticated fetcher or query cache. Direct router entry uses four starters only. Evidence and the user's request travel neither to management nor into the account export. The optional analyzer remains a separate explicit action under ADR-0021.
4. Save no evidence in a profile. Separate tuple compatibility from authorization; retain the five independent eligibility checks. Routing does not launch, discover or connect a provider. Sharing, publication and sale remain outside this decision.

## Consequences, rollback and authority

The dedicated context requires a versioned schema and owner-scoped queries, plus real tests of export, cancellation and final erasure. A physical FK intentionally ties the lifetime of these rows to the same database/transaction as the account; a move to a separate database would need another design and equal erasure evidence. A disconnected device cannot instantly observe a remote edit: exposure is bounded by the explicit snapshot expiry, known local/session invalidation and checks before handoff. No polling, persistent snapshot, or renewal by typing may narrow that window.

Deployment may disable management and personal-catalogue admission without losing data or the four existing starters. Export and final erasure must still operate on previously stored rows; disabling the UI or reverting code is not permission to drop records. Remove the schema only through an explicit data disposition plan.

**Acceptance:** On 26 December 2026, the [maintainer accepted this decision as presented](https://github.com/Oxelio/nolia-platform/issues/238#issuecomment-8102927915): a separate management owner, an explicit ephemeral handoff and a narrowly scoped database/rights bridge. The [technical design](../../technical-designs/TD-AI-PROFILES-001.md) describes the target. Neither this acceptance nor the [approved SF](../../specifications/SF-AI-PROFILES-001.md) authorizes implementation or establishes effective architecture.
