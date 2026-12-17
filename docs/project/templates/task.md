# Template — GitHub Task Sub-issue

Keep a bounded Work directly executable at any depth unless Task Planning
is triggered. When it is, use the activated
[Task Sub-issue mapping](../delivery-pipeline.md#task-sub-issue). If unavailable,
report the limitation instead of creating a parallel Task file.

Use this outline in the Sub-issue body. Link to the exact section of the parent
Work, specification, design or test plan when it already answers a question.
Write only what distinguishes this unit; omit inapplicable lines.

```markdown
## Objective and limits

<verifiable outcome, affected boundary and exclusions>

## Owners and dependencies

<links to applicable constraints, prerequisites and sequencing>

## Acceptance and evidence

<criteria or references, expected checks and result to deliver>
```

Record ordering through the native dependency mechanism. The Task describes
what must hold, not how to implement it. Assign execution through the
[authorized handoff](../delivery-pipeline.md#authorized-execution-handoff).
