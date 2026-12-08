import { createRequire } from "node:module";

// Resolve public exports from the checked-in API lockfile's installed graph.
const require = createRequire(
  new URL("../../../apps/api/package.json", import.meta.url),
);
export const sdk = require("@modelcontextprotocol/server");
export const clientSdk = require("@modelcontextprotocol/client");
export const { z } = require("zod");

export const modern = "2026-07-28";
export const legacy = "2025-11-25";
export const accept = "application/json, text/event-stream";
export const limit = 32 * 1024;
export const appUri = "ui://architecture-web/account-preferences.html";
export const appMimeType = "text/html;profile=mcp-app";
export const resource = "https://spike.example.test/mcp";
export const metadataPath = "/.well-known/oauth-protected-resource/mcp";
export const identity = Object.freeze({
  name: "Synthetic MCP",
  version: "1.0.0",
});
export const appMeta = {
  ui: {
    csp: {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    },
  },
};

const empty = z.strictObject({});
export const catalog = Object.freeze({
  get_my_account: {
    description: "Read a synthetic account summary.",
    schema: empty,
    scope: "account.read",
  },
  get_notification_preferences: {
    description: "Read synthetic preferences.",
    schema: empty,
    scope: "notifications.preferences.read",
  },
  set_notification_preference: {
    description: "Set a synthetic preference.",
    schema: z.strictObject({
      channel: z.enum(["email", "slack", "sms"]),
      enabled: z.boolean(),
    }),
    scope: "notifications.preferences.write",
  },
});

export function modernMeta(version = modern) {
  return {
    [sdk.PROTOCOL_VERSION_META_KEY]: version,
    [sdk.CLIENT_INFO_META_KEY]: identity,
    [sdk.CLIENT_CAPABILITIES_META_KEY]: {},
  };
}

export function wireHeaders(headers) {
  return {
    protocolVersionHeader: headers.get("mcp-protocol-version") ?? undefined,
    mcpMethodHeader: headers.get("mcp-method") ?? undefined,
    mcpNameHeader: headers.get("mcp-name") ?? undefined,
  };
}

export function wireRequest(message, version, overrides = {}) {
  const headers = new Headers({ accept, "content-type": "application/json" });
  if (version) headers.set("mcp-protocol-version", version);
  if (version === modern && message.method) {
    headers.set("mcp-method", message.method);
    const name = message.params?.name ?? message.params?.uri;
    if (name) headers.set("mcp-name", name);
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) headers.delete(key);
    else headers.set(key, value);
  }
  return new Request(resource, {
    method: "POST",
    headers,
    body: typeof message === "string" ? message : JSON.stringify(message),
  });
}

export function toolMessage(name, args, version = legacy, id = 1) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name,
      ...(args === undefined ? {} : { arguments: args }),
      ...(version === modern ? { _meta: modernMeta() } : {}),
    },
  };
}

export function sdkServer(
  onTool = () => ({ content: [{ type: "text", text: "SDK result" }] }),
  appHtml = "Synthetic app",
) {
  const server = new sdk.McpServer(identity);
  const descriptor = { mimeType: appMimeType, _meta: appMeta };
  server.registerResource("account_preferences", appUri, descriptor, () => ({
    contents: [{ uri: appUri, text: appHtml, ...descriptor }],
  }));
  for (const [name, tool] of Object.entries(catalog)) {
    server.registerTool(
      name,
      {
        description: tool.description,
        inputSchema: tool.schema,
        _meta: {
          securitySchemes: [{ type: "oauth2", scopes: [tool.scope] }],
          ...(name === "set_notification_preference"
            ? {}
            : { ui: { resourceUri: appUri } }),
        },
      },
      (args) => onTool(name, args),
    );
  }
  return server;
}

export async function sdkReceipt({ reference, name, args, version = legacy }) {
  let receipt;
  const handler = sdk.createMcpHandler(
    () =>
      sdkServer(() => {
        receipt = { receipt: reference };
        return {
          content: [{ type: "text", text: "Synthetic dispatch receipt" }],
        };
      }),
    { keepAliveMs: 0 },
  );
  try {
    const response = await handler.fetch(
      wireRequest(toolMessage(name, args, version), version),
    );
    await response.text();
    if (!receipt) throw new Error("SDK did not dispatch the synthetic call");
    return receipt;
  } finally {
    await handler.close();
  }
}

export async function boundedBody(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.body ?? []) {
    length += chunk.byteLength;
    if (length > limit) return;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Closed dispatch slice. The SDK control covers public/bootstrap methods.
export async function normalizeCall(request) {
  if (
    request.method !== "POST" ||
    !sdk.isJsonContentType(request.headers.get("content-type"))
  )
    return;
  const types = new Set(
    request.headers
      .get("accept")
      ?.split(",")
      .map((type) => type.trim().toLowerCase()),
  );
  if (!types.has("application/json") || !types.has("text/event-stream")) return;
  const body = await boundedBody(request);
  if (body === undefined) return;
  let message;
  try {
    message = sdk.parseJSONRPCMessage(JSON.parse(body));
  } catch {
    return;
  }
  if (!sdk.isJSONRPCRequest(message) || message.method !== "tools/call") return;
  const headers = wireHeaders(request.headers);
  const classified = sdk.classifyInboundRequest({
    httpMethod: request.method,
    body: message,
    ...headers,
  });
  if (classified.kind === "reject") return;
  const { protocolVersionHeader, mcpMethodHeader, mcpNameHeader } = headers;
  const { name, arguments: args } = message.params ?? {};
  const tool = Object.hasOwn(catalog, name) ? catalog[name] : undefined;
  if (!tool || message.params?.task !== undefined) return;
  if (classified.kind === "modern") {
    if (
      classified.classification.revision !== modern ||
      protocolVersionHeader !== modern ||
      mcpMethodHeader !== "tools/call" ||
      mcpNameHeader !== name
    )
      return;
  } else {
    if (
      protocolVersionHeader &&
      (protocolVersionHeader === modern ||
        !sdk.SUPPORTED_PROTOCOL_VERSIONS.includes(protocolVersionHeader))
    )
      return;
    if (mcpMethodHeader !== undefined && mcpMethodHeader !== "tools/call")
      return;
    if (mcpNameHeader !== undefined && mcpNameHeader !== name) return;
    if (request.headers.has("mcp-session-id")) return;
  }
  const parsed = tool.schema.safeParse(args === undefined ? {} : args);
  if (!parsed.success) return;
  return Object.freeze({
    id: message.id,
    era: classified.kind,
    version: classified.kind === "modern" ? modern : protocolVersionHeader,
    name,
    args: Object.freeze(parsed.data),
  });
}

export async function summarize(response) {
  const type = response.headers.get("content-type")?.split(";")[0] ?? "";
  const text = await response.text();
  const events =
    type === "text/event-stream"
      ? [...text.matchAll(/^data:\s*(\{.*\})$/gm)].map((match) =>
          JSON.parse(match[1]),
        )
      : [];
  return {
    status: response.status,
    type,
    packets: type === "application/json" && text ? [JSON.parse(text)] : events,
  };
}
