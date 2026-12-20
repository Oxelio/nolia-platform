import type {
  Answers,
  Attestation,
  Catalogue,
  Facet,
  MissingFact,
  NoMatch,
  Profile,
} from "./routing.types.js";
import { facets } from "./routing.types.js";

export interface Verified {
  profile: Profile;
  observedAt: number;
  expiresAt: number;
}
type Eligibility =
  | { kind: "verified"; value: Verified }
  | { kind: "unknown"; checks: MissingFact[] }
  | { kind: "excluded"; reason: NoMatch };
function scopeMatches(e: Attestation, p: Profile, a: Answers) {
  return (
    e.profileId === p.id &&
    e.account === p.account &&
    e.destination === p.destination &&
    e.resource === a.resource &&
    e.action === a.action &&
    e.purpose === a.purpose
  );
}
function refusal(f: Facet): NoMatch {
  if (f === "availability") {
    return "unavailable";
  }
  return f === "harness" ? "unsupported" : "forbidden";
}
export function eligibility(
  p: Profile,
  a: Answers,
  evidence: readonly Attestation[],
  at: number,
): Eligibility {
  if (!a.required.every((c) => p.capabilities.includes(c))) {
    return { kind: "excluded", reason: "unsupported" };
  }
  if (!a.allowedDestinations?.includes(p.destination)) {
    return { kind: "excluded", reason: "forbidden" };
  }
  const scoped = evidence.filter(
    (e) =>
      scopeMatches(e, p, a) &&
      !e.invalidated &&
      e.observedAt <= at &&
      at < e.expiresAt,
  );
  return assessScopedEvidence(p, scoped);
}
function assessScopedEvidence(
  profile: Profile,
  scoped: readonly Attestation[],
): Eligibility {
  const checks: MissingFact[] = [];
  let missing = false,
    actionable = true;
  let observedAt = Infinity,
    expiresAt = Infinity;
  for (const facet of facets) {
    const current = scoped.filter((e) => e.facet === facet);
    const confirmed = current.filter((e) => e.decision === "confirmed");
    const denied = current.some((e) => e.decision === "denied");
    if (denied && confirmed.length === 0) {
      return { kind: "excluded", reason: refusal(facet) };
    }
    if (confirmed.length > 0 && !denied) {
      observedAt = Math.min(observedAt, ...confirmed.map((e) => e.observedAt));
      expiresAt = Math.min(expiresAt, ...confirmed.map((e) => e.expiresAt));
      continue;
    }
    missing = true;
    const verifier = profile.verifiers?.[facet] ?? current[0]?.source;
    if (verifier) {
      checks.push({ profileId: profile.id, facet, verifier });
    } else {
      actionable = false;
    }
  }
  if (missing) {
    return { kind: "unknown", checks: actionable ? checks : [] };
  }
  return { kind: "verified", value: { profile, observedAt, expiresAt } };
}
export function collect(a: Answers, c: Catalogue, at: number) {
  const verified: Verified[] = [],
    checks: MissingFact[] = [],
    failures = new Set<NoMatch>();
  let unknown = false;
  for (const p of c.profiles.toSorted((x, y) =>
    x.id < y.id ? -1 : Number(x.id > y.id),
  )) {
    const e = eligibility(p, a, c.evidence, at);
    if (e.kind === "verified") {
      verified.push(e.value);
    } else if (e.kind === "excluded") {
      failures.add(e.reason);
    } else {
      unknown = true;
      checks.push(...e.checks);
    }
  }
  const reason: NoMatch = unknown
    ? "unverified"
    : ((["forbidden", "unavailable", "unsupported"] as const).find((v) =>
        failures.has(v),
      ) ?? "empty");
  return { verified, checks, reason };
}
