import {
  type Answers,
  assessRouting,
  type AssessRoutingOutput,
  type Catalogue,
} from "@nolia/agent-routing";

export type TaskFacts = Answers;
export type RoutingCatalogue = Catalogue;
export type Advice = AssessRoutingOutput;

/** Explicitly project only questionnaire fields: no editor, revision, DOM, session or arbitrary extras. */
export function assessTask(
  facts: TaskFacts,
  catalogue: RoutingCatalogue,
  at: number,
): Advice {
  const {
    intent,
    resource,
    action,
    purpose,
    required,
    preferReadOnly,
    priority,
    allowedDestinations,
  } = facts;
  return assessRouting({
    answers: {
      intent,
      resource,
      action,
      purpose,
      required,
      preferReadOnly,
      priority,
      allowedDestinations,
    },
    catalogue,
    at,
  });
}
