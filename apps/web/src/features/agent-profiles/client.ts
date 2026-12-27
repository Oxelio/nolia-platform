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
export type ManagementRequest = Readonly<{
  sessionView: string;
  signal: AbortSignal;
}>;
export class ManagementSessionEnded extends Error {}
async function api(
  url: string,
  method: string,
  { sessionView, signal }: ManagementRequest,
  body?: unknown,
): Promise<unknown> {
  const r = await fetch(base + url, {
    method,
    signal,
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: {
      "X-Nolia-Session-View": sessionView,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined
      ? {}
      : {
          body: JSON.stringify(body),
        }),
  });
  const value: unknown = await r.json();
  if (!r.ok || !record(value)) {
    const error = record(value) && record(value.error) ? value.error : {};
    if (retiredSession(r.status, error.code)) {
      throw new ManagementSessionEnded();
    }
    throw new ManagementError(
      typeof error.code === "string" ? error.code : "failed",
      Array.isArray(error.fields)
        ? error.fields.filter((f): f is string => typeof f === "string")
        : [],
    );
  }
  return value.data;
}
function retiredSession(status: number, code: unknown) {
  return (
    (status === 412 && code === "agent-profiles.session-changed") ||
    (status === 401 &&
      (code === "authentication.unauthorized" ||
        code === "authentication.required")) ||
    (status === 403 && code === "agent-profiles.inactive-owner")
  );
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
export async function list(request: ManagementRequest) {
  const value = await api("", "GET", request);
  if (!Array.isArray(value)) {
    throw new ManagementError("failed");
  }
  return value.map(row);
}
export const snapshot = (request: ManagementRequest) =>
  api("/active-catalogue", "GET", request);
export const create = async (d: Definition, request: ManagementRequest) =>
  row(await api("", "POST", request, d));
export const copyProfile = async (
  p: PersonalProfile,
  request: ManagementRequest,
) => row(await api("/" + encodeURIComponent(p.id) + "/copy", "POST", request));
export const save = async (
  p: PersonalProfile,
  d: Definition,
  request: ManagementRequest,
) =>
  row(
    await api("/" + encodeURIComponent(p.id), "PUT", request, {
      expectedVersion: p.writeVersion,
      definition: d,
    }),
  );
export const transition = async (
  p: PersonalProfile,
  action: "activate" | "archive" | "restore",
  request: ManagementRequest,
) =>
  row(
    await api("/" + encodeURIComponent(p.id) + "/" + action, "POST", request, {
      expectedVersion: p.writeVersion,
    }),
  );
