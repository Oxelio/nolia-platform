import { expect, it } from "vitest";

import {
  cloudId,
  declaredProfile,
  localId,
  localVariant,
  plannerCloudId,
  plannerLocalId,
} from "./declarations";
import { initialFacts, Interaction } from "./interaction";
import { observationFacets, observationLifetime } from "./observations";
import type {
  Observation,
  RoutingCatalogue,
  TaskFacts,
} from "./routing-adapter";
import { routingInputs } from "./routing-inputs";

const draft =
  "  Nous perdons nos décisions de réunion.\nUn journal partagé pourrait-il nous aider ?  ";
const facts = {
  ...initialFacts("fr"),
  intent: "explore" as const,
  allowedDestinations: ["ChatGPT Web", "Ollama (local)"],
};
const catalogue = routingInputs.read();
function journey(
  allowed = facts.allowedDestinations,
  inventory: RoutingCatalogue = catalogue,
  intent: TaskFacts["intent"] = "explore",
) {
  let at = 100;
  const inputs = { read: () => inventory, now: () => at };
  const page = new Interaction();
  const task = { ...facts, intent, allowedDestinations: allowed };
  page.assess(draft, task, inputs);
  function confirm(id: string, except?: string) {
    page.observe(id, { context: "current" }, inputs);
    for (const facet of observationFacets.filter((v) => v !== except)) {
      page.observe(id, { facet, answer: "confirmed" }, inputs);
    }
  }
  return {
    page,
    inputs,
    task,
    confirm,
    tick: (delta: number) => {
      at += delta;
    },
  };
}
it("admits exactly four full text configurations without connection or access claims", () => {
  expect(catalogue.evidence).toEqual([]);
  expect(
    catalogue.profiles.map((p) => [
      p.id,
      p.harness,
      p.model,
      p.effort,
      p.persona,
      p.capabilities,
    ]),
  ).toEqual([
    [cloudId, "ChatGPT Web", "GPT-6.2 Sol", "Medium", "idea-analyst", ["text"]],
    [
      localId,
      "Ollama",
      "Qwen3 Abliterated 8B",
      "Thinking on",
      "idea-analyst",
      ["text"],
    ],
    [
      plannerCloudId,
      "ChatGPT Web",
      "GPT-6.2 Sol",
      "Medium",
      "project-planner",
      ["text"],
    ],
    [
      plannerLocalId,
      "Ollama",
      "Qwen3 Abliterated 8B",
      "Thinking on",
      "project-planner",
      ["text"],
    ],
  ]);
  expect(localVariant).toBe("huihui_ai/qwen3-abliterated:8b-v2-q4_K_M");
  const { page, inputs } = journey();
  expect(page.result?.decision.kind).toBe("confirm");
  page.reveal(inputs);
  expect(page.result?.visible).toBe(false);
  expect(page.panels.map((f) => f.profile.id)).toEqual([
    cloudId,
    localId,
    plannerCloudId,
    plannerLocalId,
  ]);
});
it("keeps local-only local when model settings are unknown, refused or supported", () => {
  const { page, confirm, inputs } = journey(["Ollama (local)"]);
  confirm(cloudId);
  expect(page.panels.map((p) => p.profile.id)).toEqual([
    localId,
    plannerLocalId,
  ]);
  page.observe(plannerLocalId, { context: "current" }, inputs);
  page.observe(plannerLocalId, { facet: "harness", answer: "denied" }, inputs);
  confirm(localId, "harness");
  expect(page.result?.decision).toMatchObject({
    kind: "confirm",
    checks: [{ profileId: localId, facet: "harness" }],
  });
  page.observe(localId, { facet: "harness", answer: "denied" }, inputs);
  expect(page.result?.decision.kind).toBe("no-match");
  page.reveal(inputs);
  expect(page.result?.visible).toBe(false);
  page.observe(localId, { facet: "harness", answer: "confirmed" }, inputs);
  expect(page.result?.decision).toMatchObject({
    kind: "recommended",
    choices: [{ profile: { id: localId, effort: "Thinking on" } }],
  });
  page.observe(localId, { facet: "authority", answer: "unknown" }, inputs);
  expect(page.result?.decision).toMatchObject({
    kind: "confirm",
    checks: [{ facet: "authority" }],
  });
});
it("shows only verified advice, asks for a real choice on a tie, and does not infer a fact from a preference", () => {
  const { page, confirm, inputs, task } = journey();
  confirm(cloudId);
  expect(page.result?.decision).toMatchObject({
    kind: "recommended",
    choices: [{ profile: { id: cloudId } }],
  });
  confirm(localId);
  expect(page.result?.decision).toMatchObject({
    kind: "recommended",
    choices: [{ profile: { id: cloudId } }, { profile: { id: localId } }],
  });
  page.reveal(inputs);
  expect(page.result?.visible).toBe(false);
  page.choose(localId, inputs);
  page.reveal(inputs);
  expect(page.result).toMatchObject({ original: draft, visible: true });
  page.assess(draft, task, inputs);
  expect(page.result).toMatchObject({
    selected: null,
    visible: false,
    decision: { kind: "recommended" },
  });
  page.observe(localId, { context: "alternate" }, inputs);
  page.observe(localId, { context: "current" }, inputs);
  expect(page.result?.decision).toMatchObject({
    kind: "recommended",
    choices: [{ profile: { id: cloudId } }],
  });
  page.observe(cloudId, { facet: "disclosure", answer: "denied" }, inputs);
  expect(page.result?.decision.kind).toBe("confirm");
});
it("conflicting direct evidence stays unknown; an unknown observation does not erase another source", () => {
  const p = catalogue.profiles[1];
  if (!p) {
    throw new Error("Missing declared local profile");
  }
  const opposing: Observation = {
    profileId: p.id,
    account: p.account,
    destination: p.destination,
    facet: "harness",
    decision: "confirmed",
    source: "fixture-owner",
    reference: "fictional",
    observedAt: 90,
    expiresAt: 1000,
    resource: facts.resource,
    action: facts.action,
    purpose: facts.purpose,
  };
  const { page, confirm, inputs } = journey([p.destination], {
    ...catalogue,
    evidence: [opposing],
  });
  page.observe(plannerLocalId, { context: "current" }, inputs);
  page.observe(plannerLocalId, { facet: "harness", answer: "denied" }, inputs);
  confirm(localId);
  page.observe(localId, { facet: "harness", answer: "denied" }, inputs);
  expect(page.result?.decision).toMatchObject({
    kind: "confirm",
    checks: [{ profileId: localId, facet: "harness" }],
  });
  page.observe(localId, { facet: "harness", answer: "unknown" }, inputs);
  expect(page.result?.decision.kind).toBe("recommended");
});
it.each([
  "edit undo",
  "input change",
  "expiry",
  "change of task scope",
  "descriptor change",
])("withdraws locally observed access on %s", (kind) => {
  const { page, inputs, task, confirm, tick } = journey(["Ollama (local)"]);
  confirm(localId);
  page.reveal(inputs);
  expect(page.result?.visible).toBe(true);
  if (kind === "expiry") {
    tick(observationLifetime);
    expect(page.current(inputs)).toBe(false);
  } else if (kind === "descriptor change") {
    expect(
      page.current({
        ...inputs,
        read: () => ({
          ...catalogue,
          profiles: catalogue.profiles.map((p) => ({ ...p, effort: "other" })),
        }),
      }),
    ).toBe(false);
  } else if (kind === "input change") {
    page.invalidate();
  } else if (kind === "change of task scope") {
    page.assess(draft, { ...task, action: "new" }, inputs);
  } else {
    page.assess(draft + "!", task, inputs);
  }
  page.assess(draft, task, inputs);
  expect(page.result?.decision.kind).toBe("confirm");
  page.reveal(inputs);
  expect(page.result?.visible).toBe(false);
});
it("does not describe an excluded profile as a conditional or offer a confirmation panel", () => {
  const { page, inputs, task } = journey();
  page.assess(draft, { ...task, required: ["simulator", "edit"] }, inputs);
  expect(page.result?.decision).toMatchObject({
    kind: "no-match",
    reason: "unsupported",
  });
  expect(page.panels).toHaveLength(0);
  page.assess(draft, { ...task, allowedDestinations: [] }, inputs);
  expect(page.result?.decision).toMatchObject({
    kind: "no-match",
    reason: "forbidden",
  });
});

it.each([
  ["explore", [cloudId, localId]],
  ["plan", [plannerCloudId, plannerLocalId]],
] as const)(
  "prefers the eligible declared role for %s and leaves the tie unselected",
  (intent, ids) => {
    const { page, inputs, confirm } = journey(undefined, catalogue, intent);
    for (const id of [cloudId, localId, plannerCloudId, plannerLocalId]) {
      confirm(id);
    }
    expect(page.result?.decision).toMatchObject({
      kind: "recommended",
      choices: ids.map((id) => ({
        profile: { id },
        matches: ["persona"],
        unmet: [],
      })),
    });
    page.reveal(inputs);
    expect(page.result).toMatchObject({ selected: null, visible: false });
  },
);
it("offers the one verified local Analyst honestly while the Planner in the same environment is unknown", () => {
  const { page, inputs, confirm } = journey(
    ["Ollama (local)"],
    catalogue,
    "plan",
  );
  confirm(localId);
  expect(page.result?.decision).toMatchObject({
    kind: "recommended",
    choices: [{ profile: { id: localId }, unmet: ["persona"] }],
  });
  expect(
    page.panels.find((p) => p.profile.id === plannerLocalId)?.records.size,
  ).toBe(0);
  confirm(plannerLocalId);
  expect(page.result?.decision).toMatchObject({
    kind: "recommended",
    choices: [{ profile: { id: plannerLocalId }, matches: ["persona"] }],
  });
  page.observe(plannerLocalId, { context: "alternate" }, inputs);
  expect(page.result?.decision).toMatchObject({
    kind: "recommended",
    choices: [{ profile: { id: localId }, unmet: ["persona"] }],
  });
});
it("clarifies missing private intent only when eligible roles could change the choice", () => {
  const { page, inputs, confirm, task } = journey(
    ["ChatGPT Web"],
    catalogue,
    null,
  );
  confirm(plannerCloudId);
  expect(page.result?.decision).toMatchObject({
    kind: "recommended",
    choices: [{ profile: { id: plannerCloudId } }],
  });
  confirm(cloudId);
  expect(page.result?.decision).toMatchObject({
    kind: "clarify",
    question: "intent",
  });
  page.reveal(inputs);
  expect(page.result?.visible).toBe(false);
  page.assess(draft, { ...task, intent: "plan" }, inputs);
  expect(page.result?.decision.kind).toBe("confirm");
  expect(
    page.panels.every((f) => f.context === "" && f.records.size === 0),
  ).toBe(true);
});

it("does not recognize an inconsistent descriptor by ID or environment alone", () => {
  const localPlanner = catalogue.profiles.find((p) => p.id === plannerLocalId);
  if (!localPlanner) {
    throw new Error("Missing local Planner");
  }
  expect(declaredProfile(localPlanner)).toBeDefined();
  for (const key of [
    "id",
    "persona",
    "harness",
    "model",
    "effort",
    "account",
    "destination",
  ] as const) {
    expect(
      declaredProfile({ ...localPlanner, [key]: "different" }),
    ).toBeUndefined();
  }
  expect(
    declaredProfile({ ...localPlanner, location: "remote" }),
  ).toBeUndefined();
  expect(
    declaredProfile({ ...localPlanner, capabilities: ["text", "edit"] }),
  ).toBeUndefined();
  expect(
    declaredProfile({ ...localPlanner, capabilities: ["edit"] }),
  ).toBeUndefined();
});
