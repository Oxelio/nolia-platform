import {
  type Answers,
  assessRouting,
  type AssessRoutingOutput,
  type Catalogue,
} from "@nolia/agent-routing";

export type TaskFacts = Answers &
  Record<"resource" | "action" | "purpose", string>;
export type RoutingCatalogue = Catalogue;
export type RoutingProfile = Catalogue["profiles"][number];
export type Observation = Catalogue["evidence"][number];
export type ObservationFacet = Observation["facet"];
export type Advice = AssessRoutingOutput;

// An unanswered field has no scope. Preserve actual answers exactly for evidence matching.
const scopeAnswer = (value: string) => (value.trim() ? value : null);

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
      ...(facts.localOnly === undefined ? {} : { localOnly: facts.localOnly }),
      intent,
      resource: scopeAnswer(resource),
      action: scopeAnswer(action),
      purpose: scopeAnswer(purpose),
      required,
      preferReadOnly,
      priority,
      allowedDestinations,
    },
    catalogue,
    at,
  });
}
