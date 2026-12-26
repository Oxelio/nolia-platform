import type { RoutingCatalogue, RoutingProfile } from "./routing-adapter";

// Verifiers identify who can attest, not that any attestation exists.
const verifiers = {
  harness: "environment-owner",
  availability: "environment-owner",
  resource: "resource-owner",
  authority: "action-owner",
  disclosure: "disclosure-owner",
} as const;

export const cloudId = "idea-analyst-chatgpt-sol-medium";
export const localId = "idea-analyst-ollama-qwen3-8b-thinking";
export const plannerCloudId = "project-planner-chatgpt-sol-medium";
export const plannerLocalId = "project-planner-ollama-qwen3-8b-thinking";
export const localVariant = "huihui_ai/qwen3-abliterated:8b-v2-q4_K_M";

const cloud = {
  harness: "ChatGPT Web",
  model: "GPT-6.2 Sol",
  effort: "Medium",
  account: "request-cloud-context",
  destination: "ChatGPT Web",
  location: "remote",
  capabilities: ["text"],
  verifiers,
} as const;
const local = {
  harness: "Ollama",
  model: "Qwen3 Abliterated 8B",
  effort: "Thinking on",
  account: "request-local-context",
  destination: "Ollama (local)",
  location: "local",
  capabilities: ["text"],
  verifiers,
} as const;

// Four explicitly admitted configurations, not a combination of user-selectable settings.
const profiles = [
  { id: cloudId, persona: "idea-analyst", ...cloud },
  { id: localId, persona: "idea-analyst", ...local },
  { id: plannerCloudId, persona: "project-planner", ...cloud },
  { id: plannerLocalId, persona: "project-planner", ...local },
] as const satisfies readonly RoutingProfile[];

export const admittedCatalogue: RoutingCatalogue = {
  revision: "analysts-and-planners-v1",
  profiles,
  evidence: [],
};

export function declaredProfile(profile: RoutingProfile) {
  return profiles.find(
    (p) =>
      p.id === profile.id &&
      p.persona === profile.persona &&
      p.harness === profile.harness &&
      p.model === profile.model &&
      p.effort === profile.effort &&
      p.location === profile.location &&
      p.destination === profile.destination &&
      p.account === profile.account &&
      profile.capabilities.length === 1 &&
      profile.capabilities[0] === "text",
  );
}
