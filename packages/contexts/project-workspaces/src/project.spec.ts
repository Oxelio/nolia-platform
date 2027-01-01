import { describe, expect, it, vi } from "vitest";

import {
  PrivateProjects,
  projectLabel,
  type ProjectStore,
  uuid,
} from "./index.js";
describe("private project boundary", () => {
  it("binds actor/project identifiers and payload to every explicit action, with no silent ownership disposal", async () => {
    const raw = "11111111-2222-AAAA-BBBB-333333333333",
      id = raw.toLowerCase(),
      second = "11111111-2222-cccc-dddd-333333333333";
    const row = {
      id,
      name: "My project",
      purpose: "scope",
      state: "available" as const,
      owner: true,
    };
    const store = {
      identity: vi.fn(async () => "available" as const),
      list: vi.fn(async () => [row]),
      detail: vi.fn(async () => ({ ...row, members: [], offeredToMe: false })),
      create: vi.fn(async () => row),
      change: vi.fn(async () => undefined),
    } satisfies ProjectStore;
    const a = new PrivateProjects(store);
    await expect(a.identity(raw)).resolves.toBe("available");
    expect(store.identity).toHaveBeenCalledWith(id);
    await expect(a.list(raw)).resolves.toEqual([row]);
    expect(store.list).toHaveBeenCalledWith(id);
    await a.detail(raw, raw);
    expect(store.detail).toHaveBeenCalledWith(id, id);
    await a.create(raw, raw, " My project ", " scope ");
    expect(store.create).toHaveBeenCalledWith(id, id, "My project", "scope");
    await a.create(raw, raw, "My project");
    expect(store.create).toHaveBeenCalledWith(id, id, "My project", "");
    for (const kind of ["grant", "withdraw", "offer-transfer"] as const) {
      await a.change(raw, raw, { kind, subject: second.toUpperCase() });
      expect(store.change).toHaveBeenCalledWith(id, id, {
        kind,
        subject: second,
      });
    }
    await a.change(raw, raw, { kind: "accept-transfer" });
    expect(store.change).toHaveBeenCalledWith(id, id, {
      kind: "accept-transfer",
    });
    expect(() =>
      a.change(raw, raw, { kind: "remove", confirmation: second }),
    ).toThrow("project.invalid");
    await a.change(raw, raw, { kind: "remove", confirmation: id });
    expect(store.change).toHaveBeenCalledWith(id, id, {
      kind: "remove",
      confirmation: id,
    });
    expect(() =>
      a.change(raw, raw, { kind: "grant", subject: "not-a-uuid" }),
    ).toThrow("project.invalid");
    expect(() => a.create(raw, "not-a-uuid", "X")).toThrow("project.invalid");
    expect(() => projectLabel(null, 5)).toThrow("project.invalid");
    expect(() => uuid(null)).toThrow("project.invalid");
  });
});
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
