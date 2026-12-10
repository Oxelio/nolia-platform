# Private account self-service through MCP

> **Identifier:** SF-MCP-001
>
> **Artifact status:** Approved
>
> **Content status:** Canonical
>
> **Document type:** Functional Specification
>
> **Domain:** Account self-service and notification preferences

## Work / authority context

**Work Type:** Product Behavior Change

**Approval:** Human Functional Approval recorded on 2026-11-28;
scoped compatibility amendment approved on 2026-12-09 (Work #254).
The scoped compatibility amendment was integrated with
[PR #301](https://github.com/Oxelio/nolia-platform/pull/301). Integration
does not establish hosted-client qualification or activation. AC-13 and
applicable activation obligations remain outstanding in
[Work #302](https://github.com/Oxelio/nolia-platform/issues/302).

**Source Exploration:** [Work #214 functional baseline](https://github.com/Oxelio/architecture-web/issues/214#issuecomment-7245154124)

## 1. Business context / problem

Users of approved MCP clients need limited account self-service from a private
conversation or interactive view. Connected applications already delegate access
through IAM. This specification defines the initial account and preference
operations available through MCP.

## 2. Functional objective

Let a user consult a minimal summary of their own account, read their optional
notification preferences and explicitly set one of those preferences through an
approved client. Provide a usable text experience and an interactive experience
with the same authorization and resulting state.

## 3. Actors and authorization

The account owner authorizes an approved application through the existing
first-party consent flow. The platform controls the client's permitted resources
and the required or optional status of permissions. Each operation acts on the
account bound to the effective delegated authorization.

## 4. Scope and non-goals

The increment covers private use and validation with ChatGPT and another
compatible MCP client. Sensitive account operations, identity changes, password
and MFA management, session management, account export and deletion,
administration, notification inbox content, connected-application mutations and
public distribution remain outside this scope.

## 5. Functional rules and invariants

- **FR-01 — Own-account access.** Each operation requires effective authorization
  for the account, approved client, resource and specific permission. An account
  identifier supplied by a caller cannot select the subject. Missing, expired,
  invalid or revoked authorization cannot read or change account data. Existing
  semantics for already-admitted operations apply.
- **FR-02 — Minimal account summary.** Return the username if present or a masked
  email fallback, the email verification state when applicable, and the account
  creation date. Exclude the full email, internal account identifier, role,
  full identity list, technical timestamps and credentials.
- **FR-03 — Optional preferences.** Return the effective optional email, Slack
  and SMS preferences. An absent preference is enabled. A preference describes
  the account's selection. Delivery also depends on configured providers,
  destinations and eligibility. The setting leaves mandatory security
  notifications and Audit governed by their existing policies.
- **FR-04 — Explicit desired-state change.** A user can request a desired
  enabled state for one supported channel. Repeating it keeps the same state.
  Report the confirmed resulting preference only after application success.
  The bounded change requires the user's explicit request. It has no systematic
  first-party step-up, bulk operation or autonomous mutation. Client confirmation
  may supplement application authorization.
- **FR-05 — Independent permissions.** Account summary, preference read and
  preference write require separately enforceable resource permissions. The
  approved initial client-policy direction is required preference read with
  optional account summary and preference write. The platform owns the actual
  client declaration. Read and write confer only their own authority. A partial
  grant leaves permitted operations usable. Additional permissions follow
  explicit first-party consent.
- **FR-06 — Equivalent presentation.** Conversations and interactive views
  use the same effective authority and confirmed results. Text-only clients
  retain supported functionality. A view with preference read and without
  preference write presents preferences as read-only. Connection-required,
  permission-denied, unsupported-channel and temporary-failure outcomes are
  distinguishable. First-party connection and revocation remain available.

## 6. States and significant transitions

An account may be unconnected, connected with a partial grant, or authorized
for every in-scope operation. Explicit additional consent may extend the grant.
Withdrawal, revocation and account or client ineligibility affect subsequent
admission under the delegated authorization lifecycle. A preference changes
only on a successful explicit set operation.

## 7. Functional dependencies and interactions

[SF-DELEGATED-AUTHORIZATION-001](SF-DELEGATED-AUTHORIZATION-001.md) owns consent,
client approval, effective admission, withdrawal and revocation.
[SF-NOTIFICATIONS-001](SF-NOTIFICATIONS-001.md) owns preference and delivery
policy. [SF-SECURITY-AUDIT-001](SF-SECURITY-AUDIT-001.md) owns existing Audit
behavior. Work #215 supplies the delegated authorization prerequisite.

## 8. Observable behavior / UX expectations

Display the permitted summary and preferences in the conversation or view. Make
an interactive preference change an explicit action on one channel. Display the
confirmed state on success and an appropriate refusal or failure elsewhere.
Users can continue with permitted operations after declining optional access.

## 9. Errors, edge cases and failure behavior

A missing or no-longer-valid connection leads to an authorization-required
outcome. A valid connection lacking the requested permission leads to a
permission denial. An unsupported channel is rejected. An unavailable
dependency produces a temporary-failure outcome. A refusal or technical failure
cannot report success or disclose another account's existence.

For the existing MCP resource, a tool request rejected for protocol
incompatibility before reaching its business-operation admission returns
a protocol rejection, even if its credential would otherwise be absent,
unusable or insufficient. It does not initiate admission, request
additional authorization or create a delegated-authorization-denied
Audit fact. A dependency that was not consulted cannot determine this
outcome. This rule does not change the separate protected connection
bootstrap or the admission outcomes of supported operations.

Reject repeated Authorization header lines before admission. Do not select
one credential or interpret the repetition as a missing credential.
Return a protocol rejection without an authorization challenge or
admission-denial Audit fact. Ordinary single missing, malformed or
unusable credentials on supported protected requests retain their
existing handling.

Actual admission refusals retain the delegated authorization and Audit
policies referenced in section 7. A protocol rejection alone is not an
authorization decision. These distinctions apply to this MCP resource,
not a new global IAM or Audit policy.

## 10. Security and privacy requirements

Derive the subject from admitted credentials. Keep credentials and internal
account identifiers out of the conversation and interactive view. Apply the
same authorization and minimal projection to both surfaces. Existing mandatory
delivery and Audit continue to follow their canonical owners.

## 11. Functional alternatives considered

The approved initial client policy makes preference read the baseline for a
coherent preferences view. Making account summary mandatory would require
profile disclosure even for preference-only use. Explicit single-channel set
operations preserve a user's requested result on retry, unlike toggles.

## 12. Open functional decisions

The exact display format of the masked fallback is open within the approved
requirement never to expose the full email. A host that cannot support the
approved experience must be raised with the functional owner. Exact permission
codes, client integration and presentation implementation belong to design.

## 13. Acceptance criteria

- [ ] **AC-01** Connect using an approved client in private validation and access permitted operations (FR-01).
- [ ] **AC-02** Derive the subject from the connection and prevent caller-selected or foreign account access (FR-01).
- [ ] **AC-03** Return only the permitted own-account fields, including masked fallback and verification state when applicable (FR-02).
- [ ] **AC-04** Show email, Slack and SMS preferences with enabled defaults for absent settings and explicit persisted values when present (FR-03).
- [ ] **AC-05** Preserve mandatory security notifications and Audit, and distinguish preference from delivery availability (FR-03).
- [ ] **AC-06** Apply an explicitly requested desired state to one supported channel and report the confirmed result (FR-04).
- [ ] **AC-07** Repeat the same desired state without inverting it or changing other channels (FR-04).
- [ ] **AC-08** Keep permitted operations usable under partial consent, and enforce account read, preference read and preference write independently (FR-05).
- [ ] **AC-09** Reject missing, invalid, expired or revoked authorization and apply additional permissions only after explicit consent (FR-01, FR-05).
- [ ] **AC-10** Distinguish connection, permission, channel and temporary failures without reporting an unsuccessful change as successful (FR-04, FR-06).
- [ ] **AC-11** Demonstrate authorization and result parity in interactive and text-only experiences, including read-only preferences (FR-06).
- [ ] **AC-12** Keep credentials, internal account identifiers and foreign-account existence out of results and failures (FR-02, FR-06).
- [ ] **AC-13** Validate the private experience with ChatGPT and at least one other compatible client (FR-06).

- [ ] **AC-14** Reject otherwise bindable tool requests that fail protocol compatibility before operation admission, without requesting authorization, dispatching an operation or recording an admission-denial fact (section 9).
- [ ] **AC-15** Reject repeated Authorization header lines without selecting a credential, admitting, challenging or recording an admission-denial fact; retain ordinary credential and genuine denial behavior (section 9).

## 14. Human approval

**Decision:** Approved

**Approved scope:** Initial private own-account summary and optional
notification-preference management on approved clients, with granular consent,
explicit single-channel changes, and interactive and text-only experiences.

**Authority / record:** Architecture Web maintainer, 2026-11-28.
[Human Functional Approval](https://github.com/Oxelio/architecture-web/issues/214#issuecomment-7245223476)

**Approved scoped amendment (Work #254):** P1/P2 compound protocol and
credential rejection precedence, section 9 and AC-14/AC-15. All other
approved behavior and activation constraints remain in force.

**Authority / record:** Architecture Web maintainer, 2026-12-09.
[Human Functional Approval relay](https://github.com/Oxelio/nolia-platform/issues/254#issuecomment-7557544687).
