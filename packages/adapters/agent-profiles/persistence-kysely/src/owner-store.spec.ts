import { blankDefinition } from "@nolia/agent-profiles";
import { expect, it } from "vitest";

import { agentProfileMigrations } from "./migration.js";
import { toProfile } from "./owner-store.js";
it("projects only the owner's disclosable representation and preserves write/material versions", () => {
  const now = new Date("2026-01-01T12:00Z");
  const projected = toProfile({
    id: "profile",
    owner_id: "private-authority",
    state: "draft",
    write_version: 2,
    material_revision: 1,
    definition: blankDefinition(),
    created_at: now,
    updated_at: now,
  });
  expect(projected).not.toHaveProperty("owner_id");
  expect(projected).toMatchObject({
    id: "profile",
    writeVersion: 2,
    materialRevision: 1,
    createdAt: now.toISOString(),
  });
  expect(Object.keys(agentProfileMigrations)).toEqual([
    "016_create_private_agent_profiles",
  ]);
});
