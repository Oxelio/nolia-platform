import type { RoutingCatalogue } from "../../../apps/web/src/features/agent-routing/routing-adapter.ts";

export const originTime = 1_800_000_000_000;
export type Scenario =
  "verified" | "tie" | "confirm" | "empty" | "expired" | "broken";
export const factMarker = "Nolia342SyntheticFact";
const scope = {
  resource: factMarker,
  action: "advise",
  purpose: "private advice",
};
export function fixture(s: Scenario): RoutingCatalogue {
  const base = {
    id: "Idea fixture",
    model: "QA-MODEL-342",
    harness: "Synthetic harness",
    effort: "medium",
    persona: "idea-analyst",
    account: "test-owner",
    location: "local" as const,
    capabilities: ["text" as const],
    destination: "QA desk",
    verifiers: { resource: "Test steward" },
  };
  const profiles =
    s === "empty"
      ? []
      : [
          base,
          {
            ...base,
            id: "Plan fixture",
            persona: s === "tie" ? base.persona : "project-planner",
          },
        ];
  const evidence = profiles.flatMap((p) =>
    (
      [
        "availability",
        "harness",
        "disclosure",
        "authority",
        "resource",
      ] as const
    )
      .filter((f) => s !== "confirm" || f !== "resource")
      .map((f) => ({
        ...scope,
        profileId: p.id,
        account: p.account,
        destination: p.destination,
        facet: f,
        decision: "confirmed" as const,
        source: "Test steward",
        reference: "synthetic:" + f,
        observedAt: originTime - 1000,
        expiresAt: originTime + (s === "expired" ? 1400 : 3_600_000),
      })),
  );
  return {
    revision: "QA-inputs-" + s,
    profiles:
      s === "broken" ? profiles.map((p) => ({ ...p, model: "" })) : profiles,
    evidence,
  };
}
