import {
  type Operation,
  type Outcome,
  type ProtocolRequest,
  toolNames,
} from "@architecture/mcp-execution-contract";
import { mcpBootstrapPermission, mcpPath } from "@architecture/mcp-resource";
import {
  type CallToolResult,
  createMcpHandler,
  isInitializeRequest,
  isJsonContentType,
  isJSONRPCNotification,
  isJSONRPCRequest,
  McpServer,
  parseJSONRPCMessage,
  type ProtocolEra,
  type RequestId,
} from "@modelcontextprotocol/server";
import { z } from "zod";

import type { Consume } from "#app/adapters/gateway/gateway-client";

import {
  collectFiniteResponse,
  type ProtocolResponse,
} from "./finite-response.js";
import { mcpAppMimeType, mcpAppUri } from "./mcp-app-resource.js";
import { toolError, toolResult, tools } from "./presentation.js";

const requestBodyLimit = 32 * 1024;
const protocolVersion = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const versionErrorData = z.object({
  supported: z.array(protocolVersion).min(1).max(16),
  requested: protocolVersion.optional().catch(undefined),
});
const sdkClientError = z.object({
  error: z.object({ code: z.number(), data: z.unknown().optional() }),
});
const appResource = {
  mimeType: mcpAppMimeType,
  _meta: {
    ui: {
      csp: {
        connectDomains: [],
        resourceDomains: [],
        frameDomains: [],
        baseUriDomains: [],
      },
    },
  },
};

function failure(
  id: RequestId | null,
  status: number,
  code: number,
  message: string,
  options: { challenge?: string; data?: unknown } = {},
): ProtocolResponse {
  const { challenge, data } = options;
  return {
    status,
    contentType: "application/json",
    ...(challenge !== undefined && { challenge }),
    body: Buffer.from(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code, message, ...(data !== undefined && { data }) },
      }),
    ),
  };
}

function invalid(id: RequestId | null) {
  return failure(id, 400, -32602, "Invalid MCP request");
}

export function serviceFailure(id: RequestId | null, unavailable: boolean) {
  return failure(
    id,
    unavailable ? 503 : 500,
    -32603,
    unavailable ? "Service temporarily unavailable" : "Internal server error",
  );
}

function outcomeFailure(
  issuer: string,
  operation: Operation,
  kind: Exclude<Outcome["kind"], "ok" | "accountUnavailable">,
  id: RequestId | null,
) {
  const bearer = `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource${mcpPath}"`;
  switch (kind) {
    case "missing":
    case "invalid":
      return failure(id, 401, -32000, "Authentication required", {
        challenge: `${bearer}${kind === "invalid" ? ', error="invalid_token"' : ""}, scope="${mcpBootstrapPermission}"`,
      });
    case "insufficient": {
      const scope =
        operation === "bootstrap"
          ? mcpBootstrapPermission
          : tools[operation].scope;
      return failure(id, 403, -32000, "Permission denied", {
        challenge: `${bearer}, error="insufficient_scope", scope="${scope}"`,
      });
    }
    case "denied":
      return failure(id, 403, -32000, "Permission denied");
    case "unavailable":
    case "operationUnavailable":
      return serviceFailure(id, true);
    case "technical":
    case "operationTechnical":
      return serviceFailure(id, false);
  }
}

function parseMessage(input: ProtocolRequest["message"]) {
  try {
    return parseJSONRPCMessage(input);
  } catch {
    return undefined;
  }
}

function parseSdkError(body: Buffer) {
  try {
    return sdkClientError.safeParse(JSON.parse(body.toString("utf8"))).data
      ?.error;
  } catch {
    return undefined;
  }
}

function normalizeSdkFailure(
  status: number,
  contentType: string | undefined,
  body: Buffer,
  id: RequestId | null,
) {
  if (status === 400 && isJsonContentType(contentType)) {
    const error = parseSdkError(body);
    if (error?.code === -32020) {
      return failure(
        id,
        400,
        error.code,
        "MCP request metadata does not match",
      );
    }
    if (error?.code === -32022) {
      const version = versionErrorData.safeParse(error.data);
      if (version.success) {
        return failure(id, 400, error.code, "Unsupported protocol version", {
          data: version.data,
        });
      }
    }
  }
  return failure(
    id,
    status,
    status >= 500 ? -32603 : -32600,
    status >= 500 ? "Internal server error" : "Invalid MCP request",
  );
}

function protocolServer(
  html: string,
  invoke: (operation: Operation) => Promise<CallToolResult>,
) {
  const server = new McpServer({ name: "Architecture Web", version: "1.0.0" });
  server.registerResource(
    "account_preferences",
    mcpAppUri,
    appResource,
    () => ({
      contents: [{ uri: mcpAppUri, text: html, ...appResource }],
    }),
  );
  for (const name of toolNames) {
    const { scope, ...tool } = tools[name];
    server.registerTool(
      name,
      {
        ...tool,
        _meta: {
          securitySchemes: [{ type: "oauth2", scopes: [scope] }],
          ...(name !== "set_notification_preference" && {
            ui: { resourceUri: mcpAppUri },
          }),
        },
      },
      () => invoke(name),
    );
  }
  return server;
}

export async function serveProtocol(
  input: ProtocolRequest,
  options: { issuer: string; html: string; consume: Consume },
  signal: AbortSignal,
): Promise<ProtocolResponse> {
  const parsed = parseMessage(input.message);
  if (
    !parsed ||
    (!isJSONRPCRequest(parsed) && !isJSONRPCNotification(parsed))
  ) {
    return invalid(null);
  }
  const { method, params } = parsed;
  const id = isJSONRPCRequest(parsed) ? parsed.id : null;
  if (method === "initialize" && !isInitializeRequest(parsed)) {
    return failure(id, 404, -32601, "Unknown MCP method");
  }

  const { issuer, html, consume } = options;
  const { headers, reference } = input;
  let terminal: ProtocolResponse | undefined;
  let consumed = false;

  async function invoke(
    operation: Operation,
    era: ProtocolEra,
  ): Promise<CallToolResult> {
    signal.throwIfAborted();
    if (consumed || !reference) {
      terminal = serviceFailure(id, true);
      throw new Error("Invocation reference unavailable");
    }
    consumed = true;
    const outcome = await consume(reference, operation, signal);
    signal.throwIfAborted();
    if (outcome.kind === "ok") {
      return "data" in outcome ? toolResult(outcome.data) : { content: [] };
    }
    if (outcome.kind === "accountUnavailable") {
      return toolError("Account summary unavailable.");
    }
    if (
      era === "legacy" &&
      (outcome.kind === "operationUnavailable" ||
        outcome.kind === "operationTechnical")
    ) {
      return toolError("The operation could not be completed.");
    }
    terminal = outcomeFailure(issuer, operation, outcome.kind, id);
    throw new Error("MCP invocation refused");
  }

  const handler = createMcpHandler(
    async ({ era }) => {
      signal.throwIfAborted();
      if (
        era === "legacy" &&
        ((headers["mcp-method"] !== undefined &&
          headers["mcp-method"] !== method) ||
          (headers["mcp-name"] !== undefined &&
            (method !== "tools/call" ||
              headers["mcp-name"] !== params?.["name"])))
      ) {
        terminal = invalid(id);
        throw new Error("Inconsistent legacy routing headers");
      }
      if (method === "initialize" || method === "server/discover") {
        await invoke("bootstrap", era);
      }
      return protocolServer(html, (tool) => {
        if (method !== "tools/call" || params?.["name"] !== tool) {
          throw new Error("Unbound tool invocation");
        }
        return invoke(tool, era);
      });
    },
    {
      maxRequestBodySize: requestBodyLimit,
      keepAliveMs: 0,
      onerror: () => undefined,
    },
  );
  const stop = () => void handler.close().catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    const request = new Request(issuer + mcpPath, {
      headers: new Headers(
        Object.entries(headers).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
      method: "POST",
      signal,
    });
    const response = await handler.fetch(request, {
      parsedBody: input.message,
    });
    if (terminal) {
      await response.body?.cancel();
      return terminal;
    }
    const body = await collectFiniteResponse(response.body, signal);
    if (terminal) {
      return terminal;
    }
    const { status } = response;
    const contentType = response.headers.get("content-type") ?? undefined;
    if (status >= 400) {
      return normalizeSdkFailure(status, contentType, body, id);
    }
    return { status, body, ...(contentType !== undefined && { contentType }) };
  } finally {
    signal.removeEventListener("abort", stop);
    await handler.close();
  }
}
