export const activities = [
  "explore",
  "plan",
  "verify",
  "fix",
  "design",
  "other",
] as const;
export type Activity = (typeof activities)[number];
export const capabilities = [
  "text",
  "hosted",
  "read-only",
  "edit",
  "unit",
  "simulator",
] as const;
export type Capability = (typeof capabilities)[number];
export type Reasoning =
  | { readonly kind: "fixed"; readonly value: string }
  | { readonly kind: "not-configurable" };
export interface Definition {
  readonly name: string;
  readonly activity: Activity | null;
  readonly harness: string;
  readonly destination: string;
  readonly location: "local" | "remote" | null;
  readonly model: string;
  readonly variant: string;
  readonly reasoning: Reasoning | null;
  readonly persona: string;
  readonly instructions: string;
  readonly capabilities: readonly Capability[];
}
export const blankDefinition = (): Definition => ({
  name: "",
  activity: null,
  harness: "",
  destination: "",
  location: null,
  model: "",
  variant: "",
  reasoning: null,
  persona: "",
  instructions: "",
  capabilities: [],
});
export type ProfileState = "draft" | "active" | "archived";
export interface PersonalProfile {
  readonly id: string;
  readonly state: ProfileState;
  readonly writeVersion: number;
  readonly materialRevision: number;
  readonly definition: Definition;
  readonly createdAt: string;
  readonly updatedAt: string;
}
export class ProfileError extends Error {
  constructor(
    readonly code: "invalid" | "missing" | "conflict" | "inactive-owner",
    readonly fields: readonly string[] = [],
  ) {
    super("agent-profiles." + code);
  }
}
export function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}
export function shape(
  input: unknown,
  keys: readonly string[],
): input is Record<string, unknown> {
  return (
    record(input) &&
    Object.keys(input).length === keys.length &&
    keys.every((k) => Object.hasOwn(input, k))
  );
}
function plain(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.length <= max &&
    !Array.from(value).some(
      (c) => (c.codePointAt(0) ?? 0) < 32 && c !== "\n" && c !== "\t",
    )
  );
}
function identifier(input: unknown, max: number): input is string {
  return (
    plain(input, max) &&
    !input.includes("://") &&
    /^[\p{L}\p{M}\p{N} ()_.+@:/-]*$/u.test(input)
  );
}
function choice<T extends string>(
  input: unknown,
  allowed: readonly T[],
): input is T {
  const candidates: readonly unknown[] = allowed;
  return candidates.includes(input);
}
function validReasoning(input: unknown): input is Reasoning | null {
  if (input === null) {
    return true;
  }
  if (shape(input, ["kind"])) {
    return input.kind === "not-configurable";
  }
  return (
    shape(input, ["kind", "value"]) &&
    input.kind === "fixed" &&
    identifier(input.value, 80)
  );
}
function validCapabilities(input: unknown): input is Capability[] {
  return (
    Array.isArray(input) &&
    input.length <= capabilities.length &&
    input.every((item) => choice(item, capabilities)) &&
    new Set(input).size === input.length
  );
}
function invalidTextFields(input: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const name of ["name", "persona"]) {
    if (!plain(input[name], 120)) {
      errors.push(name);
    }
  }
  for (const name of ["model", "harness", "destination", "variant"]) {
    if (!identifier(input[name], 180)) {
      errors.push(name);
    }
  }
  if (!plain(input.instructions, 4000)) {
    errors.push("instructions");
  }
  return errors;
}
const keys = Object.keys(blankDefinition());
export function parseDefinition(input: unknown): Definition {
  if (!shape(input, keys)) {
    throw new ProfileError("invalid", ["definition"]);
  }
  const errors = invalidTextFields(input);
  if (input.activity !== null && !choice(input.activity, activities)) {
    errors.push("activity");
  }
  if (input.location !== null && !choice(input.location, ["local", "remote"])) {
    errors.push("location");
  }
  if (!validReasoning(input.reasoning)) {
    errors.push("reasoning");
  }
  if (!validCapabilities(input.capabilities)) {
    errors.push("capabilities");
  }
  if (errors.length) {
    throw new ProfileError("invalid", errors);
  }
  const d = input as unknown as Definition;
  return {
    ...d,
    reasoning: d.reasoning ? { ...d.reasoning } : null,
    capabilities: capabilities.filter((c) => d.capabilities.includes(c)),
  };
}
export type Compatibility =
  "known" | "contradiction" | "checkable" | "uncheckable";
const qwen = "Qwen3 Abliterated 8B",
  variant = "huihui_ai/qwen3-abliterated:8b-v2-q4_K_M";
function chatCompatibility(d: Definition, fixed: string | null): Compatibility {
  if (d.location !== "remote" || d.model === qwen) {
    return "contradiction";
  }
  if (d.model !== "GPT-6.2 Sol") {
    return "checkable";
  }
  if (fixed === "Medium" && !d.variant) {
    return "known";
  }
  if (fixed === null || fixed === "Thinking on" || fixed === "Thinking off") {
    return "contradiction";
  }
  return "checkable";
}
function ollamaCompatibility(
  d: Definition,
  fixed: string | null,
): Compatibility {
  if (d.model === "GPT-6.2 Sol") {
    return "contradiction";
  }
  if (d.model !== qwen || d.variant !== variant) {
    return "checkable";
  }
  return fixed === "Thinking on" || fixed === "Thinking off"
    ? "known"
    : "contradiction";
}
export function compatibility(d: Definition): Compatibility {
  const fixed = d.reasoning?.kind === "fixed" ? d.reasoning.value : null;
  switch (d.harness) {
    case "ChatGPT Web":
      return chatCompatibility(d, fixed);
    case "Ollama":
      return ollamaCompatibility(d, fixed);
    default:
      return "uncheckable";
  }
}
export function requireActiveFields(d: Definition): void {
  const errors: string[] = [];
  for (const key of [
    "name",
    "model",
    "harness",
    "destination",
    "persona",
    "instructions",
  ] as const) {
    if (!d[key].trim()) {
      errors.push(key);
    }
  }
  if (!d.activity) {
    errors.push("activity");
  }
  if (!d.location) {
    errors.push("location");
  }
  if (
    !d.reasoning ||
    (d.reasoning.kind === "fixed" && !d.reasoning.value.trim())
  ) {
    errors.push("reasoning");
  }
  if (!d.capabilities.length) {
    errors.push("capabilities");
  }
  if (d.model === qwen && !d.variant.trim()) {
    errors.push("variant");
  }
  if (!errors.length && compatibility(d) === "contradiction") {
    errors.push("harness", "model", "reasoning", "location");
  }
  if (errors.length) {
    throw new ProfileError("invalid", errors);
  }
}
function effort(d: Definition) {
  return d.reasoning?.kind === "fixed"
    ? ["fixed", d.reasoning.value]
    : (d.reasoning?.kind ?? null);
}
export function sameMaterial(a: Definition, b: Definition) {
  return (
    a.activity === b.activity &&
    a.harness === b.harness &&
    a.destination === b.destination &&
    a.location === b.location &&
    a.model === b.model &&
    a.variant === b.variant &&
    a.persona === b.persona &&
    a.instructions === b.instructions &&
    JSON.stringify(effort(a)) === JSON.stringify(effort(b)) &&
    capabilities.every(
      (c) => a.capabilities.includes(c) === b.capabilities.includes(c),
    )
  );
}
