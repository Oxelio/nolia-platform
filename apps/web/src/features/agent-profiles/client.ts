import {
  type Definition,
  parseDefinition,
  type PersonalProfile,
  record,
} from "@nolia/agent-profiles";
const base = "/v1/me/agent-profiles";
export class ManagementError extends Error {
  readonly code: string;
  readonly fields: readonly string[];
  constructor(code: string, fields: readonly string[] = []) {
    super(code);
    this.code = code;
    this.fields = fields;
  }
}
async function api(
  url: string,
  method: string,
  signal: AbortSignal,
  body?: unknown,
): Promise<unknown> {
  const r = await fetch(base + url, {
    method,
    signal,
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const value: unknown = await r.json();
  if (!r.ok || !record(value)) {
    const error = record(value) && record(value.error) ? value.error : {};
    throw new ManagementError(
      typeof error.code === "string" ? error.code : "failed",
      Array.isArray(error.fields)
        ? error.fields.filter((f): f is string => typeof f === "string")
        : [],
    );
  }
  return value.data;
}
function isProfileState(value: unknown): value is PersonalProfile["state"] {
  return value === "draft" || value === "active" || value === "archived";
}
function row(x: unknown): PersonalProfile {
  if (
    !record(x) ||
    typeof x.id !== "string" ||
    !isProfileState(x.state) ||
    typeof x.writeVersion !== "number" ||
    typeof x.materialRevision !== "number" ||
    typeof x.createdAt !== "string" ||
    typeof x.updatedAt !== "string"
  ) {
    throw new ManagementError("failed");
  }
  return {
    id: x.id,
    state: x.state,
    writeVersion: x.writeVersion,
    materialRevision: x.materialRevision,
    createdAt: x.createdAt,
    updatedAt: x.updatedAt,
    definition: parseDefinition(x.definition),
  };
}
export async function list(signal: AbortSignal) {
  const value = await api("", "GET", signal);
  if (!Array.isArray(value)) {
    throw new ManagementError("failed");
  }
  return value.map(row);
}
export const snapshot = (signal: AbortSignal) =>
  api("/active-catalogue", "GET", signal);
export const create = async (d: Definition, signal: AbortSignal) =>
  row(await api("", "POST", signal, d));
export const copyProfile = async (p: PersonalProfile, signal: AbortSignal) =>
  row(await api("/" + encodeURIComponent(p.id) + "/copy", "POST", signal));
export const save = async (
  p: PersonalProfile,
  d: Definition,
  signal: AbortSignal,
) =>
  row(
    await api("/" + encodeURIComponent(p.id), "PUT", signal, {
      expectedVersion: p.writeVersion,
      definition: d,
    }),
  );
export const transition = async (
  p: PersonalProfile,
  action: "activate" | "archive" | "restore",
  signal: AbortSignal,
) =>
  row(
    await api("/" + encodeURIComponent(p.id) + "/" + action, "POST", signal, {
      expectedVersion: p.writeVersion,
    }),
  );
