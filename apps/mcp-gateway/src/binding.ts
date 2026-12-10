import {
  emptyArguments,
  type Preference,
  preferenceState,
  type ProtocolRequest,
  toolName,
} from "@architecture/mcp-execution-contract";

import { capabilities, clientInfo, isObject, metadata } from "./projection.js";

export const externalBodyLimit = 32 * 1024;
export const streamableAccept = "application/json, text/event-stream";
export const protocolHeaders = [
  "mcp-protocol-version",
  "mcp-method",
  "mcp-name",
] as const;
export const singletonHeaders = [
  "authorization",
  "cookie",
  "host",
  "origin",
  "content-type",
  "x-forwarded-proto",
  ...protocolHeaders,
] as const;

export type Intent =
  | Readonly<{
      operation:
        "bootstrap" | "get_my_account" | "get_notification_preferences";
    }>
  | Readonly<{
      operation: "set_notification_preference";
      arguments: Readonly<Preference>;
    }>;

type Message = ProtocolRequest["message"];
type Id = Message["id"] | null;
type Binding =
  | { message: Message; intent?: Intent }
  | { status: 400 | 404; id: Id; code: number; reason: string };

// JSON.parse owns grammar. Scan only validated string tokens and container
// delimiters so member names compare as decoded strings at each object depth.
export function unambiguousJson(bytes: Uint8Array, limit: number): unknown {
  if (bytes.byteLength > limit) {
    throw new RangeError("JSON body exceeds its limit");
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const document: unknown = JSON.parse(text);
  const containers: (Set<string> | null)[] = [];
  for (const [token] of text.matchAll(
    /"(?:[^"\\]|\\[\s\S])*"[\t\n\r ]*:?|[{}[\]]/gu,
  )) {
    if (token === "{") {
      containers.push(new Set());
    } else if (token === "[") {
      containers.push(null);
    } else if (token === "}" || token === "]") {
      containers.pop();
    } else if (token.endsWith(":")) {
      const key: unknown = JSON.parse(token.slice(0, -1));
      const members = containers.at(-1);
      if (typeof key !== "string" || !members || members.has(key)) {
        throw new SyntaxError("Ambiguous JSON object");
      }
      members.add(key);
    }
    if (containers.length > 128) {
      throw new SyntaxError("JSON nesting exceeds its limit");
    }
  }
  return document;
}

export function acceptsStreamableHttp(value: string) {
  const formats = new Set<string>();
  for (const range of value.toLowerCase().split(",")) {
    const [format, ...parameters] = range.split(";");
    const weights = parameters
      .map((item) => item.trim())
      .filter((item) => /^q\s*=/u.test(item));
    const quality = weights[0]?.split("=", 2)[1]?.trim() ?? "1";
    if (
      format &&
      weights.length <= 1 &&
      /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/u.test(quality) &&
      Number(quality) > 0
    ) {
      formats.add(format.trim());
    }
  }
  return formats.has("application/json") && formats.has("text/event-stream");
}

function invalid(id: Id = null, reason = "Invalid MCP request"): Binding {
  return { status: 400, code: -32602, reason, id };
}

function projectedScalar(value: unknown) {
  return typeof value === "string" ? value : null;
}

function isRequestId(value: unknown): value is NonNullable<Id> {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function projectParameter(
  params: Message["params"],
  projected: Record<string, unknown>,
  name: string,
  project: (value: unknown) => unknown,
) {
  if (params && Object.hasOwn(params, name)) {
    projected[name] = project(params[name]);
  }
}

function bindPreferenceChange(
  message: Message,
  projected: Record<string, unknown>,
  input: unknown,
): Binding {
  const checked = preferenceState.safeParse(input);
  if (!checked.success) {
    const channel = checked.error.issues.some(
      (issue) => issue.code === "invalid_value" && issue.path[0] === "channel",
    );
    return invalid(
      message.id,
      channel ? "Unsupported notification channel" : undefined,
    );
  }
  const bound = Object.freeze(checked.data);
  projected["arguments"] = bound;
  return {
    message,
    intent: Object.freeze({
      operation: "set_notification_preference",
      arguments: bound,
    }),
  };
}

function bindToolCall(
  message: Message,
  projected: Record<string, unknown>,
  params: Message["params"],
): Binding {
  const name = toolName.safeParse(params?.["name"]);
  if (!name.success) {
    return invalid(message.id);
  }
  const args = params?.["arguments"];
  const input = args === undefined ? {} : args;
  projected["name"] = name.data;
  if (name.data === "set_notification_preference") {
    return bindPreferenceChange(message, projected, input);
  }
  if (!emptyArguments.safeParse(input).success) {
    return invalid(message.id);
  }
  if (args !== undefined) {
    projected["arguments"] = {};
  }
  return { message, intent: Object.freeze({ operation: name.data }) };
}

export function bindRequest(body: unknown): Binding {
  if (
    !isObject(body) ||
    body["jsonrpc"] !== "2.0" ||
    typeof body["method"] !== "string"
  ) {
    return invalid();
  }
  const { id, method, params } = body;
  const notification =
    id === undefined && method === "notifications/initialized";
  if (!notification && !isRequestId(id)) {
    return invalid();
  }
  if (params !== undefined && !isObject(params)) {
    return invalid();
  }

  const projected: Record<string, unknown> = {};
  projectParameter(params, projected, "_meta", metadata);
  const messageFields = {
    jsonrpc: "2.0" as const,
    ...(isRequestId(id) && { id }),
    ...(params && { params: projected }),
  };
  if (notification) {
    return {
      message: { ...messageFields, method: "notifications/initialized" },
    };
  }
  switch (method) {
    case "tools/call":
      return bindToolCall({ ...messageFields, method }, projected, params);
    case "initialize":
    case "server/discover":
      projectParameter(params, projected, "protocolVersion", projectedScalar);
      projectParameter(params, projected, "clientInfo", clientInfo);
      projectParameter(params, projected, "capabilities", (value) =>
        capabilities(value, method === "initialize"),
      );
      return {
        message: { ...messageFields, method },
        intent: Object.freeze({ operation: "bootstrap" }),
      };
    case "resources/read":
      projectParameter(params, projected, "uri", projectedScalar);
      return { message: { ...messageFields, method } };
    case "resources/list":
    case "tools/list":
      projectParameter(params, projected, "cursor", projectedScalar);
      return { message: { ...messageFields, method } };
    case "ping":
      return { message: { ...messageFields, method } };
    default:
      return {
        status: 404,
        code: -32601,
        reason: "Unknown MCP method",
        id: messageFields.id ?? null,
      };
  }
}
