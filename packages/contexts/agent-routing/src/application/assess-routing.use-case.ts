import {
  reliableCatalogue,
  validAnswers,
} from "../domain/catalogue.validation.js";
import { collect, prepare } from "../domain/eligibility.policy.js";
import type {
  Answers,
  AssessRoutingInput,
  AssessRoutingOutput,
  RoutingDecision,
} from "../domain/routing.types.js";
import { select } from "../domain/selection.policy.js";

export type {
  Answers,
  AssessRoutingInput,
  AssessRoutingOutput,
  Attestation,
  Capability,
  Catalogue,
  Choice,
  Facet,
  Intent,
  MissingFact,
  Preference,
  Profile,
} from "../domain/routing.types.js";

function decide(
  a: Answers,
  basis: ReturnType<typeof prepare>,
  at: number,
): RoutingDecision {
  const { verified, checks, reason } = collect(basis, at);
  const actionable = checks.some((fact) => fact.verifier !== null);
  if (a.allowedDestinations === null && (verified.length || actionable)) {
    return { kind: "clarify", question: "destination" };
  }
  if (verified.length) {
    return select(verified, a);
  }
  if (actionable) {
    return { kind: "confirm", checks };
  }
  return checks.length
    ? { kind: "no-match", reason, checks }
    : { kind: "no-match", reason };
}
// With fixed answers and catalogue, a given profile's settings and preference
// reasons cannot change. Compare only the time-dependent public result, never
// arbitrary catalogue objects (or the draft, which is not an input).
function meaning(decision: RoutingDecision): string {
  if (decision.kind === "recommended") {
    return JSON.stringify([
      decision.kind,
      decision.choices.map(({ profile, observedAt, expiresAt }) => [
        profile.id,
        observedAt,
        expiresAt,
      ]),
    ]);
  }
  return JSON.stringify(decision);
}
/** Assess only structured facts. No clock read, browser, original or I/O. */
export function assessRouting(input: AssessRoutingInput): AssessRoutingOutput {
  if (!input || !Number.isFinite(input.at) || !validAnswers(input.answers)) {
    return { kind: "unavailable", recheckAt: null };
  }
  const catalogue = reliableCatalogue(input.catalogue);
  if (!catalogue) {
    return { kind: "unavailable", recheckAt: null };
  }
  const a = input.answers;
  const basis = prepare(
    {
      ...a,
      allowedDestinations:
        a.allowedDestinations ?? catalogue.profiles.map((p) => p.destination),
    },
    catalogue,
    input.at,
  );
  const missingScope = (["resource", "action", "purpose"] as const).find(
    (field) => a[field] === null,
  );
  if (missingScope && basis.candidates.length > 0) {
    return { kind: "clarify", question: missingScope, recheckAt: null };
  }
  const decision = decide(a, basis, input.at);
  const expected = meaning(decision);
  const recheckAt =
    basis.boundaries.find((t) => meaning(decide(a, basis, t)) !== expected) ??
    null;
  return { ...decision, recheckAt };
}
