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
} as const;
const local = {
  harness: "Ollama",
  model: "Qwen3 Abliterated 8B",
  effort: "Thinking on",
  account: "request-local-context",
  destination: "Ollama (local)",
  location: "local",
  capabilities: ["text"],
} as const;

// Four explicitly admitted configurations, not a combination of user-selectable settings.
export const starters = [
  { id: cloudId, persona: "idea-analyst", ...cloud },
  { id: localId, persona: "idea-analyst", ...local },
  { id: plannerCloudId, persona: "project-planner", ...cloud },
  { id: plannerLocalId, persona: "project-planner", ...local },
] as const;
