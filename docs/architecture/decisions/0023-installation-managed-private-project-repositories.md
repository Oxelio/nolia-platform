# ADR-0023: Installation-managed private project repositories

> **Status:** Accepted structural target for [Work #239](https://github.com/Oxelio/nolia-platform/issues/239); not evidence of deployment or activation.
>
> Stephen [accepted revision 2](https://github.com/Oxelio/nolia-platform/issues/239#issuecomment-8282900768) after [independent counter-review](https://github.com/Oxelio/nolia-platform/issues/239#issuecomment-8282820956). [Provider qualification](https://github.com/Oxelio/nolia-platform/issues/239#issuecomment-8283078191) covered Forgejo in isolation. [Readiness A](https://github.com/Oxelio/nolia-platform/issues/239#issuecomment-8283426655) and [implementation authorization](https://github.com/Oxelio/nolia-platform/issues/239#issuecomment-8283556093) concern slice A only.

## Decision

Nolia owns project identity, membership, access decisions and account-lifecycle gates. Unmodified Forgejo is an installation-private Git object store and versioning service. An installation-controlled organization owns its private repositories; ordinary mirror identities enforce the requesting person's read authority in addition to Nolia's admission checks. No independent forge login or public Git ingress is part of this decision.

Separate the restricted provisioning credential from ordinary read credentials. Persist desired state and reconcile outside local SQL transactions. A project dependency must be resolved **before** IAM admits an owner's deletion; after admission IAM can erase only after verified completion for the **current attempt**. The project is local-first and introduces no runtime dependency on GitHub, external data transfer, generic execution, or configurable permissions framework.

| Alternative                                | Decision rationale                                                                                                                                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unmodified Forgejo service, narrow adapter | Recommended: reuse proven versioned storage, ordinary identities, repository ACL and Git infrastructure; preserve our UI, IAM and workflow ownership. Requires explicit cross-service consistency and operational verification. |
| Fork Forgejo                               | Rejected for first increment: maintenance, security updates, migrations and potential GPL distribution obligations; coupling product to provider internals adds no demonstrated value.                                          |
| Unmanaged bare Git repositories            | Rejected now: repository admission, ACL, collaboration and administration become a new Nolia forge. Reassess only if the selected service cannot meet a real requirement.                                                       |
| Hosted or remote product forge             | Excluded by product direction.                                                                                                                                                                                                  |

## Consequences and implementation boundary

[TD-AI-WORKSPACE-001](../../technical-designs/TD-AI-WORKSPACE-001.md) owns the target design, including failure recovery and credential custody. [SF-AI-WORKSPACE-001](../../specifications/SF-AI-WORKSPACE-001.md) owns approved behavior. The [R2 plan](https://github.com/Oxelio/nolia-platform/issues/239#issuecomment-8282714649) separates A (identity, management and lifecycle) from B (bounded repository/document observation); the feature must not be activated at the end of A. Enactment is established by integration and validation, not by accepting this ADR.
