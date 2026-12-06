import {
  mcpBootstrapPermission,
  mcpPath,
  mcpResourceId,
} from "@architecture/mcp-resource";
import {
  type CallToolResult,
  createMcpHandler,
  isInitializeRequest,
  isJsonContentType,
  isJSONRPCNotification,
  isJSONRPCRequest,
  McpServer,
  parseJSONRPCMessage,
  type RequestId,
  type ToolAnnotations,
} from "@modelcontextprotocol/server";
import type {
  FastifyPluginCallback,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { z } from "zod";

import { mcpMetadataPath, type McpOptions } from "#config/mcp.config";

import { mcpAppMimeType, mcpAppUri } from "./mcp-app-resource.js";
import {
  admissionFailure,
  type McpAdmit,
  type McpAdmittedActor,
  presentedBearer,
} from "./mcp-authorization.js";
import { type McpToolName, mcpToolPolicy } from "./mcp-tool-policy.js";

const bodyLimit = 32 * 1024;
const streamableAccept = "application/json, text/event-stream";
const protocolVersion = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const versionErrorData = z.object({
  supported: z.array(protocolVersion).min(1).max(16),
  requested: protocolVersion.optional().catch(undefined),
});
const sdkClientError = z.object({
  error: z.object({ code: z.number(), data: z.unknown() }),
});
const transportHeaders = [
  "content-type",
  "mcp-protocol-version",
  "mcp-method",
  "mcp-name",
] as const;
const routingHeaders = ["mcp-protocol-version", "mcp-method", "mcp-name"];
const toolCall = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

export interface McpTool {
  readonly name: McpToolName;
  readonly description: string;
  readonly annotations?: ToolAnnotations;
  readonly inputSchema: z.ZodType<Record<string, unknown>>;
  execute(
    actor: McpAdmittedActor,
    args: Record<string, unknown>,
    request: { readonly deadline: number; readonly signal: AbortSignal },
  ): Promise<CallToolResult>;
}

interface RequestContext {
  readonly deadline: number;
  readonly signal: AbortSignal;
  id?: RequestId;
  streaming?: true;
}
interface ToolInvocation {
  readonly tool: McpTool;
  readonly run: () => Promise<CallToolResult>;
}
interface PreparedTool {
  readonly tool: McpTool;
  readonly args: Record<string, unknown>;
}
interface McpProtocolContent {
  readonly tools: ReadonlyMap<McpToolName, McpTool>;
  readonly appHtml?: string;
}

const appResourceMeta = {
  ui: {
    csp: {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    },
  },
};

declare module "fastify" {
  interface FastifyRequest {
    mcpContext: RequestContext;
  }
}

function failure(
  reply: FastifyReply,
  status: number,
  code: number,
  message: string,
  id: RequestId | null = null,
) {
  return reply
    .code(status)
    .send({ jsonrpc: "2.0", id, error: { code, message } });
}

function invalidInput(reply: FastifyReply, id: RequestId | null = null) {
  return failure(reply, 400, -32602, "Invalid MCP request", id);
}

function technicalFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
  id: RequestId | null = null,
) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  const unavailable =
    request.mcpContext?.signal.aborted ||
    performance.now() >= request.mcpContext?.deadline ||
    (typeof code === "string" &&
      /^(08[A-Z0-9]{3}|55P03|57014|57P0[1-5]|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE)$/u.test(
        code,
      ));
  request.log.error(
    { errorCategory: unavailable ? "mcp.unavailable" : "mcp.internal_error" },
    "MCP request failed",
  );
  return failure(
    reply,
    unavailable ? 503 : 500,
    -32603,
    unavailable ? "Service temporarily unavailable" : "Internal server error",
    id,
  );
}

function bindDeadline(
  request: FastifyRequest,
  reply: FastifyReply,
  budget: number,
) {
  const controller = new AbortController();
  request.mcpContext = {
    deadline: performance.now() + budget,
    signal: controller.signal,
  };
  // IncomingMessage.close also fires after a complete request body.
  // Tie cancellation to the response, which may still be awaiting admission.
  const timer = setTimeout(() => {
    controller.abort();
    if (reply.raw.headersSent || request.mcpContext.streaming) {
      reply.raw.destroy();
    } else if (!reply.sent && !reply.raw.destroyed) {
      reply.header("Connection", "close");
      technicalFailure(request, reply, undefined, request.mcpContext.id);
    }
  }, budget).unref();
  reply.raw.once("close", () => {
    clearTimeout(timer);
    if (!reply.raw.writableFinished) {
      controller.abort();
    }
  });
  reply.raw.once("finish", () => clearTimeout(timer));
}

function trustedIngress(request: FastifyRequest, options: McpOptions) {
  const { headers, raw } = request;
  const peer = raw.socket.remoteAddress;
  return (
    headers.host === options.host &&
    (headers.origin === undefined || headers.origin === options.issuer) &&
    ["host", "origin", "x-forwarded-proto"].every(
      (header) => (raw.headersDistinct?.[header]?.length ?? 0) <= 1,
    ) &&
    peer !== undefined &&
    options.isTrustedProxy(peer) &&
    headers["x-forwarded-proto"] === "https"
  );
}

function sdkRequest(request: FastifyRequest, options: McpOptions) {
  // The route already validated both formats; the legacy SDK matches literals.
  const headers = new Headers({ accept: streamableAccept });
  for (const name of transportHeaders) {
    const value = request.headers[name];
    if (typeof value === "string") {
      headers.set(name, value);
    }
  }
  return new Request(options.resourceUri, {
    method: "POST",
    headers,
    signal: request.mcpContext.signal,
  });
}

function acceptsStreamableHttp(accept: string | undefined) {
  const types = new Set(
    accept?.split(",").flatMap((range) => {
      const [type, ...parameters] = range.toLowerCase().split(";");
      const weights = parameters
        .map((parameter) => parameter.trim())
        .filter((parameter) => /^q\s*=/u.test(parameter));
      const [weight] = weights;
      const quality = weight?.split("=", 2)[1]?.trim() ?? "1";
      if (
        weights.length > 1 ||
        !/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/u.test(quality) ||
        Number(quality) === 0
      ) {
        return [];
      }
      return type === undefined ? [] : [type.trim()];
    }),
  );
  return types.has("application/json") && types.has("text/event-stream");
}

function createProtocolServer(
  { tools, appHtml }: McpProtocolContent,
  invocation: ToolInvocation | undefined,
) {
  const server = new McpServer({ name: "Architecture Web", version: "1.0.0" });
  if (appHtml !== undefined) {
    const resource = { mimeType: mcpAppMimeType, _meta: appResourceMeta };
    server.registerResource("account_preferences", mcpAppUri, resource, () => ({
      contents: [{ uri: mcpAppUri, text: appHtml, ...resource }],
    }));
  }
  for (const tool of tools.values()) {
    const { permission } = mcpToolPolicy[tool.name];
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.annotations && { annotations: tool.annotations }),
        _meta: {
          securitySchemes: [{ type: "oauth2", scopes: [permission] }],
          ...(appHtml !== undefined &&
            tool.name !== "set_notification_preference" && {
              ui: { resourceUri: mcpAppUri },
            }),
        },
      },
      () => {
        if (invocation?.tool !== tool) {
          throw new Error("Tool invocation has no admission");
        }
        return invocation.run();
      },
    );
  }
  return server;
}

async function replyWithSdkFailure(
  response: Response,
  reply: FastifyReply,
  id: RequestId | null = null,
) {
  if (
    response.status === 400 &&
    isJsonContentType(response.headers.get("content-type") ?? undefined)
  ) {
    const parsed = sdkClientError.safeParse(
      await response.json().catch(() => undefined),
    );
    if (reply.sent || reply.raw.destroyed) {
      return reply;
    }
    const error = parsed.data?.error;
    // Keep negotiation usable without relaying SDK messages that can echo input.
    if (error?.code === -32020) {
      return failure(
        reply,
        400,
        error.code,
        "MCP request metadata does not match",
        id,
      );
    }
    if (error?.code === -32022) {
      const data = versionErrorData.safeParse(error.data);
      if (data.success) {
        return reply.code(400).send({
          jsonrpc: "2.0",
          id,
          error: {
            code: error.code,
            message: "Unsupported protocol version",
            data: data.data,
          },
        });
      }
    }
  } else {
    await response.body?.cancel();
  }
  return failure(
    reply,
    response.status,
    response.status >= 500 ? -32603 : -32600,
    response.status >= 500 ? "Internal server error" : "Invalid MCP request",
    id,
  );
}

async function serveProtocol(
  request: FastifyRequest,
  reply: FastifyReply,
  options: McpOptions,
  protocol: McpProtocolContent,
  authorize?: () => Promise<ToolInvocation | undefined>,
) {
  const { signal, id } = request.mcpContext;
  const handler = createMcpHandler(
    async ({ era }) => {
      signal.throwIfAborted();
      if (era === "legacy" && !legacyHeadersAgree(request)) {
        invalidInput(reply, id);
        throw new Error("Inconsistent MCP routing headers");
      }
      // Standard modern routing headers have already been cross-checked by the SDK.
      const invocation = await authorize?.();
      if (reply.sent || signal.aborted || reply.raw.destroyed) {
        throw new Error("MCP request ended before dispatch");
      }
      return createProtocolServer(protocol, invocation);
    },
    { maxRequestBodySize: bodyLimit, keepAliveMs: 0, onerror: () => undefined },
  );
  const closeHandler = () => void handler.close();
  reply.raw.once("close", closeHandler);
  const response = await handler.fetch(sdkRequest(request, options), {
    parsedBody: request.body,
  });
  if (reply.sent || signal.aborted || reply.raw.destroyed) {
    await response.body?.cancel();
    return reply;
  }
  if (response.status >= 400) {
    return replyWithSdkFailure(response, reply, id);
  }
  const contentType = response.headers.get("content-type");
  if (contentType) {
    reply.type(contentType);
  }
  if (response.body) {
    request.mcpContext.streaming = true;
  }
  return reply.code(response.status).send(response.body ?? undefined);
}

function legacyHeadersAgree(request: FastifyRequest) {
  const message = prepareMessage(request.body);
  const method = request.headers["mcp-method"];
  const name = request.headers["mcp-name"];
  return (
    message &&
    (isJSONRPCRequest(message) || isJSONRPCNotification(message)) &&
    (method === undefined || method === message.method) &&
    (name === undefined ||
      (message.method === "tools/call" && name === message.params?.["name"]))
  );
}

function prepareMessage(body: unknown) {
  try {
    return parseJSONRPCMessage(body);
  } catch {
    return undefined;
  }
}

function prepareTool(
  params: unknown,
  tools: ReadonlyMap<McpToolName, McpTool>,
  reply: FastifyReply,
  id: RequestId,
): PreparedTool | undefined {
  const parsed = toolCall.safeParse(params);
  if (parsed.success && Object.hasOwn(mcpToolPolicy, parsed.data.name)) {
    const tool = tools.get(parsed.data.name as McpToolName);
    if (tool) {
      const args = tool.inputSchema.safeParse(parsed.data.arguments ?? {});
      if (args.success) {
        return { tool, args: args.data };
      }
      if (
        tool.name === "set_notification_preference" &&
        args.error.issues.some(
          ({ code, path }) => code === "invalid_value" && path[0] === "channel",
        )
      ) {
        failure(reply, 400, -32602, "Unsupported notification channel", id);
        return undefined;
      }
    }
  }
  invalidInput(reply, id);
  return undefined;
}

function checkDeadline({ signal, deadline }: RequestContext) {
  signal.throwIfAborted();
  if (performance.now() >= deadline) {
    throw new Error("MCP deadline elapsed");
  }
}

function createInvocation(
  request: FastifyRequest,
  reply: FastifyReply,
  id: RequestId,
  { tool, args }: PreparedTool,
  { accountId, advisoryPermissionGranted }: McpAdmittedActor,
): ToolInvocation {
  const context = request.mcpContext;
  const { deadline, signal } = context;
  return {
    tool,
    run: async () => {
      try {
        checkDeadline(context);
        const result = await tool.execute(
          {
            accountId,
            ...(advisoryPermissionGranted !== undefined && {
              advisoryPermissionGranted,
            }),
          },
          args,
          { deadline, signal },
        );
        checkDeadline(context);
        return result;
      } catch (error) {
        if (!signal.aborted && !reply.raw.destroyed) {
          if (!context.streaming && !reply.sent && !reply.raw.headersSent) {
            technicalFailure(request, reply, error, id);
          } else {
            request.log.error(
              { errorCategory: "mcp.tool_failure" },
              "MCP stream operation failed",
            );
          }
        }
        return {
          isError: true,
          content: [
            { type: "text", text: "The operation could not be completed." },
          ],
        };
      }
    },
  };
}

async function authorizeInvocation(
  request: FastifyRequest,
  reply: FastifyReply,
  options: McpOptions,
  admit: McpAdmit,
  id: RequestId,
  prepared: PreparedTool | undefined,
) {
  const policy = prepared
    ? mcpToolPolicy[prepared.tool.name]
    : { permission: mcpBootstrapPermission };
  const { deadline, signal } = request.mcpContext;
  const authorization = request.raw.headersDistinct?.["authorization"];
  const input = {
    token:
      authorization && authorization.length > 1
        ? ""
        : presentedBearer(request.headers.authorization),
    resourceId: mcpResourceId,
    deadline,
    ...policy,
  };
  try {
    const admission = await admit(input);
    return acceptAdmission(
      request,
      reply,
      options,
      id,
      prepared,
      policy.permission,
      admission,
    );
  } catch (error) {
    if (!reply.sent && !signal.aborted && !reply.raw.destroyed) {
      technicalFailure(request, reply, error, id);
    }
    return undefined;
  }
}

function acceptAdmission(
  request: FastifyRequest,
  reply: FastifyReply,
  options: McpOptions,
  id: RequestId,
  prepared: PreparedTool | undefined,
  permission: string,
  admission: Awaited<ReturnType<McpAdmit>>,
) {
  const { deadline, signal } = request.mcpContext;
  if (reply.sent || signal.aborted || reply.raw.destroyed) {
    return undefined;
  }
  if (performance.now() >= deadline) {
    technicalFailure(request, reply, undefined, id);
    return undefined;
  }
  if (!admission.success) {
    const { status, challenge } = admissionFailure(
      options.issuer,
      permission,
      admission.error,
    );
    if (challenge) {
      reply.header("WWW-Authenticate", challenge);
    }
    failure(
      reply,
      status,
      -32000,
      status === 401 ? "Authentication required" : "Permission denied",
      id,
    );
    return undefined;
  }
  return (
    prepared && createInvocation(request, reply, id, prepared, admission.value)
  );
}

function handlePost(
  request: FastifyRequest,
  reply: FastifyReply,
  options: McpOptions,
  admit: McpAdmit,
  protocol: McpProtocolContent,
) {
  const message = prepareMessage(request.body);
  if (!message) {
    return invalidInput(reply);
  }
  if (
    routingHeaders.some(
      (header) => (request.raw.headersDistinct?.[header]?.length ?? 0) > 1,
    )
  ) {
    return invalidInput(reply);
  }
  if (
    isJSONRPCNotification(message) &&
    message.method === "notifications/initialized"
  ) {
    return serveProtocol(request, reply, options, protocol);
  }
  if (!isJSONRPCRequest(message)) {
    return invalidInput(reply);
  }

  const { id, method, params } = message;
  request.mcpContext.id = id;
  if (
    ["tools/list", "resources/list", "resources/read", "ping"].includes(method)
  ) {
    return serveProtocol(request, reply, options, protocol);
  }
  if (
    !isInitializeRequest(message) &&
    !["server/discover", "tools/call"].includes(method)
  ) {
    return failure(reply, 404, -32601, "Unknown MCP method", id);
  }
  const prepared =
    method === "tools/call"
      ? prepareTool(params, protocol.tools, reply, id)
      : undefined;
  if (method === "tools/call" && !prepared) {
    return reply;
  }
  return serveProtocol(request, reply, options, protocol, () =>
    authorizeInvocation(request, reply, options, admit, id, prepared),
  );
}

export function buildMcpRoutes(
  options: McpOptions,
  admit: McpAdmit,
  requestBudget: number,
  registeredTools: readonly McpTool[] = [],
  appHtml?: string,
): FastifyPluginCallback {
  const protocol: McpProtocolContent = {
    tools: new Map(registeredTools.map((tool) => [tool.name, tool])),
    ...(appHtml !== undefined && { appHtml }),
  };
  return (app, _opts, done) => {
    app.decorateRequest("mcpContext");
    app.addHook("onRequest", (request, reply, next) => {
      reply.header("Cache-Control", "no-store");
      if (!trustedIngress(request, options)) {
        failure(reply, 403, -32000, "Forbidden");
        return;
      }
      bindDeadline(request, reply, requestBudget);
      next();
    });
    app.setErrorHandler((error, request, reply) => {
      const status =
        error && typeof error === "object" && "statusCode" in error
          ? error.statusCode
          : undefined;
      if (status === 413 || status === 415 || status === 400) {
        return failure(reply, status, -32600, "Invalid MCP request");
      }
      return technicalFailure(request, reply, error);
    });
    const route = {
      config: { cors: false },
      schema: { hide: true },
    };
    app.get(mcpMetadataPath, route, () => ({
      resource: options.resourceUri,
      authorization_servers: [options.issuer],
      scopes_supported: [mcpBootstrapPermission],
      bearer_methods_supported: ["header"],
    }));
    app.post(
      mcpPath,
      {
        ...route,
        bodyLimit,
        onRequest: (request, reply, next) => {
          if (!isJsonContentType(request.headers["content-type"])) {
            failure(reply, 415, -32600, "MCP requires application/json");
            return;
          }
          if (!acceptsStreamableHttp(request.headers.accept)) {
            failure(
              reply,
              406,
              -32600,
              "MCP requires JSON and event-stream support",
            );
            return;
          }
          next();
        },
      },
      (request, reply) => handlePost(request, reply, options, admit, protocol),
    );
    app.route({
      ...route,
      method: ["GET", "HEAD", "DELETE", "OPTIONS"],
      url: mcpPath,
      onRequest: (_request, reply) => {
        reply.header("Allow", "POST");
        failure(reply, 405, -32000, "Method not allowed");
      },
      handler: (_request, reply) => reply,
    });
    done();
  };
}
