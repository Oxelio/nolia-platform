import type { IncomingMessage, ServerResponse } from "node:http";
import { MIMEType } from "node:util";

import {
  maximumExchanges,
  projectedRequestLimit,
  type ProtocolRequest,
  protocolRequest,
  requestBudgetMs,
} from "@architecture/mcp-execution-contract";
import { mcpBootstrapPermission, mcpPath } from "@architecture/mcp-resource";

import {
  acceptsStreamableHttp,
  bindRequest,
  externalBodyLimit,
  protocolHeaders,
  singletonHeaders,
  streamableAccept,
  unambiguousJson,
} from "./binding.js";
import { type GatewayConfig, metadataPath } from "./config.js";
import type { Invocations } from "./invocations.js";
import { validateRelay } from "./relay.js";
import {
  BodyLimitExceeded,
  collectBody,
  type PeerResponse,
  writeJson,
} from "./transport.js";

type CorrelationId = NonNullable<ProtocolRequest["message"]["id"]> | null;

interface ExchangeContext {
  deadline: number;
  signal: AbortSignal;
  id: CorrelationId;
  ownsExchange: boolean;
  releaseSlot?: () => void;
}

const maximumReceiving = 8;

function failure(
  response: ServerResponse,
  status: number,
  code: number,
  message: string,
  id: CorrelationId = null,
) {
  if (!response.headersSent && !response.destroyed) {
    writeJson(response, status, {
      jsonrpc: "2.0",
      id,
      error: { code, message },
    });
  }
}

function unavailable(response: ServerResponse, id: CorrelationId = null) {
  failure(response, 503, -32603, "Service temporarily unavailable", id);
}

function credential(header: string | undefined) {
  return header === undefined
    ? undefined
    : (/^Bearer +([a-z0-9._~+/-]+=*)$/iu.exec(header)?.[1] ?? "");
}

function isJsonRequest(value: string | undefined) {
  if (!value) {
    return false;
  }
  try {
    return new MIMEType(value).essence === "application/json";
  } catch {
    return false;
  }
}

function isTrustedRequest(request: IncomingMessage, config: GatewayConfig) {
  const { headersDistinct: headers, socket } = request;
  return (
    socket.remoteAddress !== undefined &&
    config.isTrustedProxy(socket.remoteAddress) &&
    headers["host"]?.[0] === config.host &&
    headers["x-forwarded-proto"]?.[0] === "https" &&
    (headers["origin"] === undefined || headers["origin"][0] === config.issuer)
  );
}

function serveMetadata(
  request: IncomingMessage,
  response: ServerResponse,
  config: GatewayConfig,
) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    failure(response, 404, -32601, "Unknown MCP route");
    return;
  }
  writeJson(response, 200, {
    resource: config.resourceUri,
    authorization_servers: [config.issuer],
    scopes_supported: [mcpBootstrapPermission],
    bearer_methods_supported: ["header"],
  });
}

export function createIngress(
  config: GatewayConfig,
  invocations: Invocations,
  isReady: () => boolean,
  exchange: (
    payload: ProtocolRequest,
    signal: AbortSignal,
  ) => Promise<PeerResponse>,
) {
  let activeExchanges = 0;
  let activeReception = 0;
  return (request: IncomingMessage, response: ServerResponse) => {
    void handle(request, response).catch(() => unavailable(response));
  };

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const deadline = performance.now() + requestBudgetMs;
    response.setHeader("cache-control", "no-store");
    if (
      request.method === "GET" &&
      (request.url === "/live" || request.url === "/ready")
    ) {
      writeJson(response, request.url === "/live" || isReady() ? 200 : 503, {});
      return;
    }
    const path = request.url?.split("?", 1)[0];
    if (path !== mcpPath && path !== metadataPath) {
      failure(response, 404, -32601, "Unknown MCP route");
      return;
    }
    if (!isTrustedRequest(request, config)) {
      failure(response, 403, -32000, "Forbidden");
      return;
    }
    if (
      singletonHeaders.some(
        (header) => (request.headersDistinct[header]?.length ?? 0) > 1,
      )
    ) {
      failure(response, 400, -32602, "Invalid MCP request");
      return;
    }
    if (!isReady() || activeExchanges >= maximumExchanges) {
      response.setHeader("connection", "close");
      unavailable(response);
      return;
    }

    if (path === metadataPath) {
      const context = startRequest(response, deadline);
      beginExchange(context);
      serveMetadata(request, response, config);
      return;
    }
    await handlePost(request, response, deadline);
  }

  function beginExchange(context: ExchangeContext) {
    activeExchanges++;
    context.ownsExchange = true;
  }

  function startRequest(response: ServerResponse, deadline: number) {
    const controller = new AbortController();
    const context: ExchangeContext = {
      deadline,
      signal: controller.signal,
      id: null,
      ownsExchange: false,
    };
    let released = false;
    const timer = setTimeout(
      () => {
        controller.abort();
        if (response.headersSent) {
          response.destroy();
        } else {
          response.setHeader("connection", "close");
          unavailable(response, context.id);
        }
      },
      Math.max(1, Math.ceil(deadline - performance.now())),
    ).unref();
    const finish = () => {
      if (released) {
        return;
      }
      released = true;
      if (context.ownsExchange) {
        activeExchanges--;
      }
      clearTimeout(timer);
      controller.abort();
      context.releaseSlot?.();
    };
    response.once("finish", finish);
    response.once("close", finish);
    return context;
  }

  async function handlePost(
    request: IncomingMessage,
    response: ServerResponse,
    deadline: number,
  ) {
    const headers = request.headersDistinct;
    if (request.method !== "POST") {
      response.setHeader("allow", "POST");
      failure(response, 405, -32000, "Method not allowed");
      return;
    }
    if (!isJsonRequest(headers["content-type"]?.[0])) {
      failure(response, 415, -32600, "MCP requires application/json");
      return;
    }
    if (!acceptsStreamableHttp(headers["accept"]?.join(",") ?? "")) {
      failure(
        response,
        406,
        -32600,
        "MCP requires JSON and event-stream support",
      );
      return;
    }
    if (activeReception >= maximumReceiving) {
      response.setHeader("connection", "close");
      unavailable(response);
      return;
    }

    const context = startRequest(response, deadline);
    activeReception++;
    let binding: ReturnType<typeof bindRequest>;
    try {
      const body = await collectBody(request, externalBodyLimit);
      if (context.signal.aborted) {
        return;
      }
      if (!request.complete || request.rawTrailers.length > 0) {
        throw new SyntaxError("Invalid MCP request");
      }
      binding = bindRequest(unambiguousJson(body, externalBodyLimit));
      if (!("message" in binding)) {
        failure(
          response,
          binding.status,
          binding.code,
          binding.reason,
          binding.id,
        );
        return;
      }
      context.id = binding.message.id ?? null;
      if (
        performance.now() >= deadline ||
        !isReady() ||
        activeExchanges >= maximumExchanges
      ) {
        unavailable(response, context.id);
        return;
      }
      beginExchange(context);
    } catch (error) {
      if (
        context.signal.aborted ||
        response.headersSent ||
        response.destroyed
      ) {
        return;
      }
      response.setHeader("connection", "close");
      failure(
        response,
        error instanceof BodyLimitExceeded ? 413 : 400,
        -32600,
        "Invalid MCP request",
      );
      return;
    } finally {
      activeReception--;
    }
    await forward(headers, response, context, binding);
  }

  async function forward(
    headers: IncomingMessage["headersDistinct"],
    response: ServerResponse,
    context: ExchangeContext,
    binding: Extract<
      ReturnType<typeof bindRequest>,
      { message: ProtocolRequest["message"] }
    >,
  ) {
    const { deadline, id, signal } = context;
    const remainingMs = Math.floor(deadline - performance.now());
    if (remainingMs <= 0) {
      unavailable(response, id);
      return;
    }
    let reference: string | undefined;
    if (binding.intent) {
      const slot = invocations.reserve({
        intent: binding.intent,
        credential: credential(headers["authorization"]?.[0]),
        peer: config.peer.identity,
        deadline,
        signal,
      });
      if (!slot) {
        unavailable(response, id);
        return;
      }
      reference = slot.reference;
      context.releaseSlot = slot.release;
    }
    const projectedHeaders: ProtocolRequest["headers"] = {
      accept: streamableAccept,
      "content-type": "application/json",
    };
    for (const header of protocolHeaders) {
      const value = headers[header]?.[0];
      if (value !== undefined) {
        projectedHeaders[header] = value;
      }
    }
    const payload = protocolRequest.parse({
      message: binding.message,
      headers: projectedHeaders,
      reference,
      remainingMs,
    });
    if (Buffer.byteLength(JSON.stringify(payload)) > projectedRequestLimit) {
      unavailable(response, id);
      return;
    }
    try {
      const peer = await exchange(payload, signal);
      context.releaseSlot?.();
      if (
        signal.aborted ||
        performance.now() >= deadline ||
        !validateRelay(peer, config.issuer)
      ) {
        unavailable(response, id);
        return;
      }
      response.writeHead(peer.status, {
        "content-length": peer.body.byteLength,
        ...(peer.contentType && { "content-type": peer.contentType }),
        ...(peer.challenge && { "www-authenticate": peer.challenge }),
      });
      response.end(peer.body);
    } catch {
      context.releaseSlot?.();
      unavailable(response, id);
    }
  }
}
