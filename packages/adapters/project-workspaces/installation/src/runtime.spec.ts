import { randomBytes } from "node:crypto";

import type { Kysely } from "kysely";
import { describe, expect, it, vi } from "vitest";
const read = vi.hoisted(() => vi.fn());
vi.mock("node:fs", () => ({ readFileSync: read }));
import { ProjectReconciler } from "./reconciler.js";
import { bindProjectReconciler } from "./runtime.js";
describe("packaged credential binding", () => {
  const db = {} as Kysely<unknown>;
  const marker = "5b3e2be0-4dcf-4f4a-aa78-2bffd2b96e89";
  it("loads only the four role-specific projected credentials", () => {
    const values: Record<string, string> = {
      project_installation: marker,
      project_org_id: "9",
      project_admin: randomBytes(32).toString("base64"),
      project_key: randomBytes(32).toString("base64"),
    };
    read.mockReset();
    read.mockImplementation(
      (p: string) => values[p.split("/").at(-1) ?? ""] + "\n",
    );
    expect(bindProjectReconciler(db)).toBeInstanceOf(ProjectReconciler);
    expect(read.mock.calls.map(([p]) => p)).toEqual([
      "/run/nolia-project-secrets/project_installation",
      "/run/nolia-project-secrets/project_org_id",
      "/run/nolia-project-secrets/project_admin",
      "/run/nolia-project-secrets/project_key",
    ]);
  });
  it("refuses malformed binding without reading the delegated secret", () => {
    read.mockReset();
    read.mockReturnValueOnce(marker).mockReturnValueOnce("other");
    expect(() => bindProjectReconciler(db)).toThrow(
      "Invalid private project installation binding",
    );
    expect(read).toHaveBeenCalledTimes(2);
  });
});
