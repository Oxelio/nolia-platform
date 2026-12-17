# Architecture Web — Agent instructions

Start with the assigned Work or Task, Activity and Role. Use the
[Project Method Profile](docs/project/project-method-profile.md) to find the
owners for this decision and the applicable [Role contract](external/software-engineering-method/roles.md)
in the pinned Method. Do not load the entire Method or project by default.

## Route by assignment

- **Workflow Coordinator:** apply [human selection and WIP](docs/project/delivery-pipeline.md#6-planning-model)
  and the [execution handoff](docs/project/delivery-pipeline.md#authorized-execution-handoff).
  Use only activated, readable operational owners. Never infer Work State.
- **Analysis, design or planning:** locate the owning
  [Approved Functional Specification](docs/specifications/README.md) for product
  behavior. For architecture work, follow the [architecture criteria](docs/project/delivery-pipeline.md#16-architecture-web-architecture-criteria)
  and relevant ADRs. Check [Readiness](external/software-engineering-method/readiness-review.md)
  before implementation.
- **Developer:** follow the [authorized handoff](docs/project/delivery-pipeline.md#authorized-execution-handoff).
  Inspect affected code and contracts, apply [development conventions](docs/development/conventions.md)
  and run [proportional checks](docs/development/testing.md#proportional-verification).
  Deliver the candidate or report a blocker, then stop.
- **Review or validation:** apply the assigned [review or validation criteria](external/software-engineering-method/review-validation.md)
  to the current candidate and [its evidence](docs/development/testing.md#candidate-bound-validation-evidence).
  [Integration](docs/project/delivery-pipeline.md#native-work-integration) and
  [completion](docs/project/delivery-pipeline.md#completed-work) are separate decisions.

## Boundaries for every Role

Use a focused [Context Manifest](external/software-engineering-method/context-manifest.md).
Follow dependencies as they emerge. Surface missing, stale or conflicting
required context to its owner; do not resolve it from chat, historical code or
an implementation limitation. Make Role or Activity changes explicit and
refresh the affected context. Preserve [human authority](docs/project/project-method-profile.md#4-human-authority-policy).

Before any GitHub mutation check owner activation, tool capability, Role
authority, gates and [operational permission](docs/project/delivery-pipeline.md#10-ai-operational-permission-policy).
Keep repository [documentation](docs/project/documentation-conventions.md)
in English and link to canonical owners rather than copying their rules.
