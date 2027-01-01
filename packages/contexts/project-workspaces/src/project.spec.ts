import { describe, expect, it } from "vitest";

import { projectLabel, uuid } from "./index.js";
describe("private project inputs", () => {
  it("canonicalises valid subject and project identifiers only", () => {
    const a = "11111111-2222-AAaa-Bbbb-333333333333";
    expect(uuid(a)).toBe(a.toLowerCase());
    expect(() => uuid("../repo")).toThrow("project.invalid");
  });
  it("rejects empty names, control characters and oversized input", () => {
    expect(projectLabel("  Game  ", 12)).toBe("Game");
    expect(projectLabel("", 7, true)).toBe("");
    for (const value of ["", "a\nb", "way too long"]) {
      expect(() => projectLabel(value, 4)).toThrow("project.invalid");
    }
  });
});
