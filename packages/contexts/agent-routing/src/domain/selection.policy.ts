import type { Verified } from "./eligibility.policy.js";
import type {
  Answers,
  Choice,
  Intent,
  Preference,
  RoutingDecision,
} from "./routing.types.js";
export const intentPersonas: Record<Intent, string | null> = {
  explore: "idea-analyst",
  plan: "project-planner",
  verify: "verifier",
  fix: "fixer",
  design: "architect",
  other: null,
};

function choices(
  items: readonly Verified[],
  intent: Intent,
  a: Answers,
): Choice[] {
  const persona = intentPersonas[intent];
  return items.map((v) => {
    const matches: Preference[] = [],
      unmet: Preference[] = [];
    if (persona) {
      const matchesIntent =
        v.profile.activity === undefined
          ? v.profile.persona === persona
          : v.profile.activity === intent;
      (matchesIntent ? matches : unmet).push("persona");
    }
    if (a.preferReadOnly) {
      (v.profile.capabilities.includes("read-only") ? matches : unmet).push(
        "read-only",
      );
    }
    return { ...v, matches, unmet };
  });
}
function prioritized(items: Choice[], first: Preference, second: Preference) {
  const best = (set: Choice[], p: Preference) => {
    const matches = set.filter((v) => v.matches.includes(p));
    return matches.length ? matches : set;
  };
  return best(best(items, first), second);
}
function sameSet(a: readonly Choice[], b: readonly Choice[]) {
  return (
    a.length === b.length &&
    a.every((v, i) => v.profile.id === b[i]?.profile.id)
  );
}
function pick(
  items: readonly Verified[],
  intent: Intent,
  a: Answers,
): RoutingDecision {
  const candidates = choices(items, intent, a);
  const byRole = prioritized(candidates, "persona", "read-only"),
    byHarness = prioritized(candidates, "read-only", "persona");
  if (!a.priority && !sameSet(byRole, byHarness)) {
    return { kind: "clarify", question: "priority" };
  }
  return {
    kind: "recommended",
    choices: a.priority === "read-only" ? byHarness : byRole,
  };
}
function signature(result: RoutingDecision) {
  return result.kind === "recommended"
    ? JSON.stringify(result.choices.map((c) => c.profile.id))
    : result.kind;
}
export function select(
  items: readonly Verified[],
  a: Answers,
): RoutingDecision {
  if (a.intent !== null) {
    return pick(items, a.intent, a);
  }
  const fallback = pick(items, "other", a);
  if (
    (Object.keys(intentPersonas) as Intent[]).some(
      (i) => signature(pick(items, i, a)) !== signature(fallback),
    )
  ) {
    return { kind: "clarify", question: "intent" };
  }
  return fallback;
}
