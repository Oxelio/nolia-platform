import {
  type Definition,
  type PersonalProfile,
  ProfileError,
  requireActiveFields,
  sameMaterial,
} from "./definition.js";
export type Change =
  | { readonly kind: "save"; readonly definition: Definition }
  | { readonly kind: "activate" | "archive" | "restore" };
export type Mutation = "create" | "copy" | Change["kind"];
export function newDraft(
  id: string,
  definition: Definition,
  now: string,
): PersonalProfile {
  return {
    id,
    state: "draft",
    writeVersion: 1,
    materialRevision: 1,
    definition,
    createdAt: now,
    updatedAt: now,
  };
}
export function change(
  record: PersonalProfile,
  expected: number,
  request: Change,
  now: string,
): PersonalProfile {
  if (expected !== record.writeVersion) {
    throw new ProfileError("conflict");
  }
  let state = record.state,
    definition = record.definition,
    material = true;
  switch (request.kind) {
    case "save":
      if (state === "archived") {
        throw new ProfileError("invalid", ["state"]);
      }
      definition = request.definition;
      material = !sameMaterial(definition, record.definition);
      if (material) {
        state = "draft";
      }
      break;
    case "activate":
      if (state !== "draft") {
        throw new ProfileError("invalid", ["state"]);
      }
      requireActiveFields(definition);
      state = "active";
      break;
    case "archive":
      if (state === "archived") {
        throw new ProfileError("invalid", ["state"]);
      }
      state = "archived";
      break;
    case "restore":
      if (state !== "archived") {
        throw new ProfileError("invalid", ["state"]);
      }
      state = "draft";
      break;
  }
  return {
    ...record,
    definition,
    state,
    updatedAt: now,
    writeVersion: expected + 1,
    materialRevision: record.materialRevision + Number(material),
  };
}
