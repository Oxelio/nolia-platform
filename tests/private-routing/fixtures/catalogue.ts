import type {
  Answers,
  Attestation,
  Catalogue,
  Facet,
  Profile,
} from "@nolia/agent-routing";
export const draftMark = "PrivateDraft342",
  factMark = "FixtureResource342";
export const at = 1800000000000;
export const scope = {
  resource: factMark,
  action: "advise",
  purpose: "private advice",
};
export const facets: Facet[] = [
  "harness",
  "availability",
  "resource",
  "authority",
  "disclosure",
];
export type FixtureName =
  "verified" | "tie" | "confirm" | "unverified" | "broken" | "frozen";
export function fixture(name: FixtureName, now = at): Catalogue {
  const base: Profile = {
    id: "Idea desk",
    harness: "Synthetic local editor",
    model: "fixture-alpha@1",
    effort: "medium",
    persona: "idea-analyst",
    account: "fixture-local",
    destination: "Desk",
    location: "local",
    capabilities: ["text"],
    verifiers: Object.fromEntries(facets.map((f) => [f, "Fixture steward"])),
  };
  const cloud: Profile = {
    ...base,
    id: "Plan desk",
    harness: "Synthetic cloud editor",
    model: "fixture-beta@1",
    persona: "project-planner",
    account: "fixture-cloud",
    destination: "Plan",
    location: "remote",
  };
  const frozen = (
    id: string,
    harness: string,
    model: string,
    effort: string,
    persona: string,
    capabilities: Profile["capabilities"],
  ): Profile => ({
    ...base,
    id,
    destination: id,
    account: "fixture-" + id,
    location: id === "L" ? "local" : "remote",
    harness,
    model,
    effort,
    persona,
    capabilities,
  });
  const historical = [
    frozen("W", "Web", "alpha@1", "low", "verifier", ["text"]),
    frozen("R", "read-only cloud", "beta@1", "medium", "architect", [
      "text",
      "hosted",
      "read-only",
    ]),
    frozen("F", "editing cloud", "beta@1", "medium", "fixer", [
      "text",
      "hosted",
      "edit",
      "unit",
    ]),
    frozen("L", "local text", "gamma@1", "medium", "architect", ["text"]),
  ];
  const profiles =
    name === "frozen"
      ? historical
      : name === "tie"
        ? [base, { ...cloud, persona: base.persona }]
        : [base, cloud];
  const mapped = profiles.map((p) =>
    name === "unverified"
      ? { ...p, verifiers: {} }
      : name === "broken"
        ? { ...p, model: "" }
        : p,
  );
  const evidence = mapped.flatMap((p) =>
    facets
      .filter(
        (f) =>
          !((name === "confirm" || name === "unverified") && f === "resource"),
      )
      .map((facet): Attestation => ({
        ...scope,
        profileId: p.id,
        account: p.account,
        destination: p.destination,
        facet,
        decision: "confirmed",
        source: "Fixture steward",
        reference: "synthetic:" + facet,
        observedAt: now - 60000,
        expiresAt: now + 60000,
      })),
  );
  return { revision: "fixture-" + name, profiles: mapped, evidence };
}
export function answers(
  intent: Answers["intent"],
  required: Answers["required"] = ["text"],
): Answers {
  return {
    ...scope,
    intent,
    required,
    allowedDestinations: ["Desk", "Plan"],
    preferReadOnly: false,
    priority: null,
  };
}
