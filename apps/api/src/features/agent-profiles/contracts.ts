import { type TSchema, Type } from "@sinclair/typebox";
const text = Type.String(),
  nullable = (s: TSchema) => Type.Union([s, Type.Null()]);
const fields = {
  name: text,
  activity: nullable(text),
  harness: text,
  destination: text,
  location: nullable(text),
  model: text,
  variant: text,
  reasoning: nullable(
    Type.Union([
      Type.Object({ kind: Type.Literal("fixed"), value: text }),
      Type.Object({ kind: Type.Literal("not-configurable") }),
    ]),
  ),
  persona: text,
  capabilities: Type.Array(text),
};
const versions = {
  id: Type.String({ format: "uuid" }),
  writeVersion: Type.Integer(),
  materialRevision: Type.Integer(),
};
const profile = Type.Object({
  ...versions,
  state: text,
  createdAt: text,
  updatedAt: text,
  definition: Type.Object({ ...fields, instructions: text }),
});
const snapshot = Type.Object({
  owner: text,
  count: Type.Integer(),
  profiles: Type.Array(
    Type.Object({ ...versions, definition: Type.Object(fields) }),
  ),
});
export const contract = {
  profile,
  list: Type.Array(profile),
  snapshot,
  id: Type.Object({ id: Type.String({ format: "uuid" }) }),
};
export const replyShape = (value: TSchema) => ({
  200: Type.Object({ data: value }),
});
