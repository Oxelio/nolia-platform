import { describe, expect, it } from "vitest";

import {
  blankDefinition,
  compatibility,
  type Definition,
  parseDefinition,
  ProfileError,
  requireActiveFields,
} from "./definition.js";
import { change, newDraft } from "./lifecycle.js";
const valid: Definition = {
  ...blankDefinition(),
  name: "Architecture reviewer",
  activity: "design",
  harness: "ChatGPT Web",
  destination: "ChatGPT Web",
  location: "remote",
  model: "GPT-6.2 Sol",
  reasoning: { kind: "fixed", value: "Medium" },
  persona: "Custom architect",
  instructions: "Review boundaries only.",
  capabilities: ["text"],
};
const now = "2026-01-01T10:00:00.000Z";
describe("private declaration, not permission", () => {
  it("keeps an incomplete draft and explains each missing setting", () => {
    const draft = parseDefinition(blankDefinition());
    expect(() => requireActiveFields(draft)).toThrow(ProfileError);
    expect(compatibility(valid)).toBe("known");
  });
  it.each([
    { customCommand: "run" },
    { destination: "https://example.test" },
    { harness: "sh; run" },
    { persona: { html: "<p/>" } },
    { activity: "run" },
    { reasoning: { kind: "fixed", value: "Medium", token: "fixture" } },
    { capabilities: ["edit", "edit"] },
    { capabilities: ["root"] },
    { name: "x".repeat(121) },
    { instructions: "x".repeat(4001) },
  ])("rejects malformed or free configuration", (patch) => {
    expect(() => parseDefinition({ ...valid, ...patch })).toThrow(ProfileError);
  });
  it("never substitutes a known incompatible model/effort and distinguishes otherwise unconfirmed configurations", () => {
    const bad = {
      ...valid,
      harness: "Ollama",
      model: "Qwen3 Abliterated 8B",
      variant: "huihui_ai/qwen3-abliterated:8b-v2-q4_K_M",
      location: "local" as const,
    };
    expect(compatibility(bad)).toBe("contradiction");
    expect(() => requireActiveFields(bad)).toThrow(ProfileError);
    const unknown = {
      ...valid,
      model: "Other Model",
      reasoning: { kind: "not-configurable" as const },
    };
    requireActiveFields(unknown);
    expect(compatibility(unknown)).toBe("checkable");
    expect(compatibility({ ...unknown, harness: "Another host" })).toBe(
      "uncheckable",
    );
    expect(() => requireActiveFields({ ...valid, model: "" })).toThrow(
      ProfileError,
    );
  });
  it("keeps two clocks through rename, edit–undo, archive–restore and reactivation", () => {
    const draft = newDraft("p", valid, now),
      active = change(draft, 1, { kind: "activate" }, now),
      renamed = change(
        active,
        2,
        { kind: "save", definition: { ...valid, name: "Renamed" } },
        now,
      );
    expect(renamed).toMatchObject({
      state: "active",
      writeVersion: 3,
      materialRevision: 2,
    });
    expect(() => change(renamed, 2, { kind: "archive" }, now)).toThrow(
      ProfileError,
    );
    const edited = change(
        renamed,
        3,
        { kind: "save", definition: { ...valid, instructions: "different" } },
        now,
      ),
      undo = change(edited, 4, { kind: "save", definition: valid }, now);
    const archived = change(undo, 5, { kind: "archive" }, now);
    expect(() => change(archived, 6, { kind: "activate" }, now)).toThrow(
      ProfileError,
    );
    expect(
      change(
        change(archived, 6, { kind: "restore" }, now),
        7,
        { kind: "activate" },
        now,
      ),
    ).toMatchObject({ state: "active", writeVersion: 8, materialRevision: 7 });
  });
});
