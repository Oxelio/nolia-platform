import {
  reliableCatalogue,
  validAnswers,
} from "../domain/catalogue.validation.js";
import { collect } from "../domain/eligibility.policy.js";
import type {
  AssessRoutingInput,
  AssessRoutingOutput,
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
  Preference,
  Profile,
} from "../domain/routing.types.js";

/** Assess only structured facts. No clock read, browser, original or I/O. */
export function assessRouting(input: AssessRoutingInput): AssessRoutingOutput {
  if (!input || !Number.isFinite(input.at) || !validAnswers(input.answers)) {
    return { kind: "unavailable" };
  }
  const catalogue = reliableCatalogue(input.catalogue);
  if (!catalogue) {
    return { kind: "unavailable" };
  }
  const unconstrained = input.answers.allowedDestinations === null;
  const considered = unconstrained
    ? {
        ...input.answers,
        allowedDestinations: catalogue.profiles.map((p) => p.destination),
      }
    : input.answers;
  const { verified, checks, reason } = collect(considered, catalogue, input.at);
  if (unconstrained && (verified.length || checks.length)) {
    return { kind: "clarify", question: "destination" };
  }
  if (!verified.length) {
    return checks.length
      ? { kind: "confirm", checks }
      : { kind: "no-match", reason };
  }
  // A future attestation may create, invalidate or re-rank a choice just like expiry.
  const boundaries = catalogue.evidence
    .flatMap((e) => (e.invalidated ? [] : [e.observedAt, e.expiresAt]))
    .filter((t) => t > input.at);
  return select(
    verified,
    input.answers,
    boundaries.reduce((earliest, t) => Math.min(earliest, t), Infinity),
  );
}
