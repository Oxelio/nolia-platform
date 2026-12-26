import type {
  Answers,
  Attestation,
  Catalogue,
  Profile,
} from "./routing.types.js";
import { capabilities, facets, intents } from "./routing.types.js";

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function label(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}
function finite(v: unknown): v is number {
  return (
    typeof v === "number" &&
    Number.isFinite(v) &&
    Math.abs(v) <= 8640000000000000
  );
}
function oneOf(values: readonly string[], v: unknown): boolean {
  return typeof v === "string" && values.includes(v);
}
function textArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(label);
}
function hasScope(
  v: Record<string, unknown>,
  accepts: (part: unknown) => boolean = label,
): boolean {
  return [v.resource, v.action, v.purpose].every(accepts);
}
function capabilityList(v: unknown): boolean {
  return Array.isArray(v) && v.every((c) => oneOf(capabilities, c));
}
export function validAnswers(v: unknown): v is Answers {
  return (
    record(v) &&
    hasScope(v, (part) => part === null || label(part)) &&
    (v.intent === null || oneOf(intents, v.intent)) &&
    capabilityList(v.required) &&
    typeof v.preferReadOnly === "boolean" &&
    (v.localOnly === undefined || typeof v.localOnly === "boolean") &&
    (v.priority === null || oneOf(["persona", "read-only"], v.priority)) &&
    (v.allowedDestinations === null || textArray(v.allowedDestinations))
  );
}
function validProfile(v: unknown): v is Profile {
  if (
    !record(v) ||
    ![
      v.id,
      v.harness,
      v.model,
      v.effort,
      v.persona,
      v.account,
      v.destination,
    ].every(label) ||
    !oneOf(["local", "remote"], v.location) ||
    (v.activity !== undefined && !oneOf(intents, v.activity)) ||
    (v.origin === "personal" &&
      (!label(v.name) ||
        !Number.isSafeInteger(v.materialRevision) ||
        Number(v.materialRevision) < 1)) ||
    !capabilityList(v.capabilities)
  ) {
    return false;
  }
  return (
    v.verifiers === undefined ||
    (record(v.verifiers) &&
      Object.entries(v.verifiers).every(
        ([f, s]) => oneOf(facets, f) && label(s),
      ))
  );
}
function validEvidence(v: unknown): v is Attestation {
  return (
    record(v) &&
    hasScope(v) &&
    [v.profileId, v.account, v.destination, v.source, v.reference].every(
      label,
    ) &&
    oneOf(facets, v.facet) &&
    oneOf(["confirmed", "denied"], v.decision) &&
    finite(v.observedAt) &&
    finite(v.expiresAt) &&
    v.observedAt < v.expiresAt &&
    (v.invalidated === undefined || typeof v.invalidated === "boolean")
  );
}
export function reliableCatalogue(v: unknown): Catalogue | undefined {
  if (
    !record(v) ||
    !label(v.revision) ||
    !Array.isArray(v.profiles) ||
    !Array.isArray(v.evidence) ||
    !v.evidence.every(validEvidence)
  ) {
    return undefined;
  }
  const ids = v.profiles
    .filter(record)
    .map((p) => p.id)
    .filter(label);
  if (new Set(ids).size !== ids.length) {
    return undefined;
  }
  const profiles = v.profiles.filter(validProfile);
  if (v.profiles.length && !profiles.length) {
    return undefined;
  }
  return { revision: v.revision, profiles, evidence: v.evidence };
}
