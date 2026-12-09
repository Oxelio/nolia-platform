// Experimental, SDK-independent wire shapes. These are synthetic projections.
export const operations = Object.freeze({
  get_my_account: "account.read",
  get_notification_preferences: "notifications.preferences.read",
  set_notification_preference: "notifications.preferences.write",
});
export const bootstrap = "notifications.preferences.read";
export const channels = Object.freeze(["email", "slack", "sms"]);
export const limit = 32 * 1024;
export const responseLimit = 1024 * 1024;
export const accept = "application/json, text/event-stream";
export const resource = "https://spike.example.test/mcp";
export const metadataPath = "/.well-known/oauth-protected-resource/mcp";
export const appUri = "ui://architecture-web/account-preferences.html";
export const appMimeType = "text/html;profile=mcp-app";
export const routing = ["mcp-protocol-version", "mcp-method", "mcp-name"];
export const publicMethods = [
  "tools/list",
  "resources/list",
  "resources/read",
  "ping",
];
export const knownMeta = [
  "io.modelcontextprotocol/protocolVersion",
  "io.modelcontextprotocol/clientInfo",
  "io.modelcontextprotocol/clientCapabilities",
  "io.modelcontextprotocol/logLevel",
  "progressToken",
];

export function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function exact(value, keys) {
  return (
    record(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export function preference(value) {
  return (
    exact(value, ["channel", "enabled"]) &&
    channels.includes(value.channel) &&
    typeof value.enabled === "boolean"
  );
}

export function argumentsFor(name, value = {}) {
  if (name === "set_notification_preference") return preference(value);
  return Object.hasOwn(operations, name) && exact(value, []);
}

export function validReference(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

export function validOutcome(operation, value) {
  if (!record(value)) return false;
  if (exact(value, ["kind"])) {
    return (
      [
        "missing",
        "invalid",
        "insufficient",
        "denied",
        "unavailable",
        "technical",
        "operationUnavailable",
      ].includes(value.kind) ||
      (operation === "bootstrap" && value.kind === "ok")
    );
  }
  if (!exact(value, ["kind", "data"]) || value.kind !== "ok") return false;
  const { data } = value;
  switch (operation) {
    case "get_my_account":
      return (
        (exact(data, ["identifier", "creationDate"]) ||
          exact(data, ["identifier", "creationDate", "emailVerified"])) &&
        typeof data.identifier === "string" &&
        data.identifier.length <= 120 &&
        typeof data.creationDate === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(data.creationDate) &&
        (!Object.hasOwn(data, "emailVerified") ||
          typeof data.emailVerified === "boolean")
      );
    case "get_notification_preferences":
      return (
        exact(data, ["preferences", "canChange"]) &&
        typeof data.canChange === "boolean" &&
        Array.isArray(data.preferences) &&
        data.preferences.length === channels.length &&
        channels.every(
          (channel, index) =>
            preference(data.preferences[index]) &&
            data.preferences[index].channel === channel,
        )
      );
    case "set_notification_preference":
      return preference(data);
    default:
      return false;
  }
}

// JSON.parse owns grammar. The token scan only rejects repeated decoded keys
// within each object, including escaped spellings and nested members.
export function unambiguousJson(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const document = JSON.parse(text);
  const objects = [];
  for (const match of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"\s*:?|[{}[\]]/g)) {
    const token = match[0];
    if (token === "{") objects.push(new Set());
    else if (token === "[") objects.push(null);
    else if (token === "}" || token === "]") objects.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1));
      const seen = objects.at(-1);
      if (seen.has(key)) throw new SyntaxError("Duplicate JSON member");
      seen.add(key);
    }
  }
  return document;
}

export function acceptsBoth(value) {
  const ranges = new Set();
  for (const range of (value ?? "").toLowerCase().split(",")) {
    const [type, ...parameters] = range.split(";");
    const weights = parameters
      .map((item) => item.trim())
      .filter((item) => /^q\s*=/.test(item));
    const quality = weights[0]?.split("=", 2)[1]?.trim() ?? "1";
    if (
      weights.length <= 1 &&
      /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(quality) &&
      Number(quality) > 0
    ) {
      ranges.add(type.trim());
    }
  }
  return ranges.has("application/json") && ranges.has("text/event-stream");
}

function pick(value, keys) {
  if (!record(value)) return value;
  return Object.fromEntries(
    keys
      .filter((key) => Object.hasOwn(value, key))
      .map((key) => [key, value[key]]),
  );
}

function projectClientInfo(info) {
  const projected = pick(info, [
    "name",
    "version",
    "title",
    "description",
    "websiteUrl",
    "icons",
  ]);
  if (Array.isArray(projected?.icons)) {
    projected.icons = projected.icons.map((icon) =>
      pick(icon, ["src", "mimeType", "sizes", "theme"]),
    );
  }
  return projected;
}

function projectCapabilities(value) {
  const projected = pick(value, [
    "roots",
    "sampling",
    "elicitation",
    "extensions",
  ]);
  if (!record(projected)) return projected;
  if (Object.hasOwn(projected, "roots"))
    projected.roots = pick(projected.roots, ["listChanged"]);
  if (Object.hasOwn(projected, "sampling"))
    projected.sampling = pick(projected.sampling, ["context", "tools"]);
  if (Object.hasOwn(projected, "elicitation"))
    projected.elicitation = pick(projected.elicitation, ["form", "url"]);
  if (record(projected.extensions)) {
    projected.extensions = pick(projected.extensions, [
      "io.modelcontextprotocol/ui",
    ]);
    if (Object.hasOwn(projected.extensions, "io.modelcontextprotocol/ui")) {
      projected.extensions["io.modelcontextprotocol/ui"] = pick(
        projected.extensions["io.modelcontextprotocol/ui"],
        ["mimeTypes"],
      );
    }
  }
  return projected;
}

function projectMetadata(metadata) {
  if (!record(metadata)) return metadata;
  return Object.fromEntries(
    knownMeta
      .filter((key) => Object.hasOwn(metadata, key))
      .map((key) => {
        const value = metadata[key];
        if (key.endsWith("/clientInfo")) return [key, projectClientInfo(value)];
        if (key.endsWith("/clientCapabilities"))
          return [key, projectCapabilities(value)];
        return [key, value];
      }),
  );
}

export function bind(message) {
  const invalid = (id = null) => ({
    status: 400,
    code: -32602,
    reason: "Invalid MCP request",
    id,
  });
  if (
    !record(message) ||
    message.jsonrpc !== "2.0" ||
    typeof message.method !== "string"
  )
    return invalid();
  const { id, method, params } = message;
  if (
    id === undefined
      ? method !== "notifications/initialized"
      : !(
          typeof id === "string" ||
          (typeof id === "number" && Number.isFinite(id))
        )
  )
    return invalid();
  if (params !== undefined && !record(params)) return invalid(id);
  const safeParams = {};
  if (params && Object.hasOwn(params, "_meta"))
    safeParams._meta = projectMetadata(params._meta);
  const sanitized = { jsonrpc: "2.0", ...(id !== undefined && { id }), method };
  const forward = (keys) => {
    for (const key of keys) {
      if (params && Object.hasOwn(params, key)) safeParams[key] = params[key];
    }
  };
  let intent;
  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments;
    if (typeof name !== "string" || !argumentsFor(name, args)) {
      if (
        name === "set_notification_preference" &&
        record(args) &&
        typeof args.channel === "string" &&
        !channels.includes(args.channel)
      ) {
        return { ...invalid(id), reason: "Unsupported notification channel" };
      }
      return invalid(id);
    }
    const boundArgs = Object.freeze({ ...args });
    intent = Object.freeze({ operation: name, arguments: boundArgs });
    Object.assign(safeParams, {
      name,
      ...(args !== undefined && { arguments: boundArgs }),
    });
  } else if (method === "initialize" || method === "server/discover") {
    forward(["protocolVersion", "capabilities", "clientInfo"]);
    if (Object.hasOwn(safeParams, "clientInfo"))
      safeParams.clientInfo = projectClientInfo(safeParams.clientInfo);
    if (Object.hasOwn(safeParams, "capabilities"))
      safeParams.capabilities = projectCapabilities(safeParams.capabilities);
    intent = Object.freeze({ operation: "bootstrap" });
  } else if (
    publicMethods.includes(method) ||
    method === "notifications/initialized"
  ) {
    forward(
      method === "resources/read"
        ? ["uri"]
        : method.endsWith("/list")
          ? ["cursor"]
          : [],
    );
  } else {
    return { status: 404, code: -32601, reason: "Unknown MCP method", id };
  }
  if (params !== undefined) sanitized.params = safeParams;
  return { message: sanitized, intent };
}
