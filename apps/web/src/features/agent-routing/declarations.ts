import type { RoutingCatalogue, RoutingProfile } from "./routing-adapter";

// A named role can make a direct observation; its presence is not an attestation.
const verifiers = {
  harness: "environment-owner",
  availability: "environment-owner",
  resource: "resource-owner",
  authority: "action-owner",
  disclosure: "disclosure-owner",
} as const;

export const cloudId = "idea-analyst-chatgpt-sol-medium";
export const localId = "idea-analyst-ollama-qwen3-8b-thinking";
export const localVariant = "huihui_ai/qwen3-abliterated:8b-v2-q4_K_M";

export const admittedCatalogue: RoutingCatalogue = {
  revision: "idea-analysts-v1",
  profiles: [
    {
      id: cloudId,
      harness: "ChatGPT Web",
      model: "GPT-6.2 Sol",
      effort: "Medium",
      persona: "idea-analyst",
      account: "request-cloud-context",
      destination: "ChatGPT Web",
      location: "remote",
      capabilities: ["text"],
      verifiers,
    },
    {
      id: localId,
      harness: "Ollama",
      model: "Qwen3 Abliterated 8B",
      effort: "Thinking on",
      persona: "idea-analyst",
      account: "request-local-context",
      destination: "Ollama (local)",
      location: "local",
      capabilities: ["text"],
      verifiers,
    },
  ],
  evidence: [],
};
export function declaredKind(profile: RoutingProfile) {
  if (profile.id === cloudId) {
    return "cloud";
  }
  return profile.id === localId ? "local" : null;
}
