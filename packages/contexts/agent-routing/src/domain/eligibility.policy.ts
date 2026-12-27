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
    !e.invalidated &&
    e.profileId === p.id &&
    e.materialRevision === p.materialRevision &&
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
function staticExclusion(p: Profile, a: Answers) {
  if (a.localOnly && p.location !== "local") {
    return "forbidden";
  }
  if (!a.required.every((c) => p.capabilities.includes(c))) {
    return "unsupported";
  }
  return a.allowedDestinations?.includes(p.destination) ? null : "forbidden";
}
/** Only the scoped evidence of a compatible, permitted profile can change advice. */
export function prepare(a: Answers, c: Catalogue, at: number) {
  const candidates: { profile: Profile; evidence: Attestation[] }[] = [],
    failures = new Set<NoMatch>(),
    boundaries = new Set<number>();
  for (const profile of c.profiles.toSorted((x, y) =>
    x.id < y.id ? -1 : Number(x.id > y.id),
  )) {
    const reason = staticExclusion(profile, a);
    if (reason) {
      failures.add(reason);
      continue;
    }
    const evidence = c.evidence.filter(
      (e) => scopeMatches(e, profile, a) && e.expiresAt > at,
    );
    for (const e of evidence) {
      if (e.observedAt > at) {
        boundaries.add(e.observedAt);
      }
      boundaries.add(e.expiresAt);
    }
    candidates.push({ profile, evidence });
  }
  return {
    candidates,
    failures,
    boundaries: [...boundaries].sort((x, y) => x - y),
  };
}

function assessScopedEvidence(
  profile: Profile,
  scoped: readonly Attestation[],
): Eligibility {
  const checks: MissingFact[] = [];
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
    } else {
      checks.push({
        profileId: profile.id,
        facet,
        verifier: profile.verifiers?.[facet] ?? current[0]?.source ?? null,
      });
    }
  }
  return checks.length
    ? { kind: "unknown", checks }
    : { kind: "verified", value: { profile, observedAt, expiresAt } };
}
export function collect(basis: ReturnType<typeof prepare>, at: number) {
  const verified: Verified[] = [],
    checks: MissingFact[] = [],
    // Static exclusions explain the absence of any compatible, allowed route.
    // Once such a route exists, only its own evidence can explain a refusal.
    failures = new Set<NoMatch>(basis.candidates.length ? [] : basis.failures);
  for (const { profile, evidence } of basis.candidates) {
    const current = evidence.filter(
      (e) => e.observedAt <= at && at < e.expiresAt,
    );
    const e = assessScopedEvidence(profile, current);
    if (e.kind === "verified") {
      verified.push(e.value);
    } else if (e.kind === "excluded") {
      failures.add(e.reason);
    } else {
      checks.push(...e.checks);
    }
  }
  const reason: NoMatch = checks.length
    ? "unverified"
    : ((["forbidden", "unavailable", "unsupported"] as const).find((v) =>
        failures.has(v),
      ) ?? "empty");
  return { verified, checks, reason };
}
