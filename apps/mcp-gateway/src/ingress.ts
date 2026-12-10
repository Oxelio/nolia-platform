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

function failure(
  response: ServerResponse,
  status: number,
  code: number,
  message: string,
  id: string | number | null = null,
) {
  if (!response.headersSent && !response.destroyed) {
    writeJson(response, status, {
      jsonrpc: "2.0",
      id,
      error: { code, message },
    });
  }
}

function unavailable(
  response: ServerResponse,
  id: string | number | null = null,
) {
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

export function createIngress(
  config: GatewayConfig,
  invocations: Invocations,
  isReady: () => boolean,
  exchange: (
    payload: ProtocolRequest,
    signal: AbortSignal,
  ) => Promise<PeerResponse>,
) {
  let active = 0;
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
    const headers = request.headersDistinct;
    if (
      !request.socket.remoteAddress ||
      !config.isTrustedProxy(request.socket.remoteAddress) ||
      headers["host"]?.[0] !== config.host ||
      headers["x-forwarded-proto"]?.[0] !== "https" ||
      (headers["origin"] !== undefined &&
        headers["origin"]?.[0] !== config.issuer)
    ) {
      failure(response, 403, -32000, "Forbidden");
      return;
    }
    if (singletonHeaders.some((header) => (headers[header]?.length ?? 0) > 1)) {
      failure(response, 400, -32602, "Invalid MCP request");
      return;
    }
    if (!isReady() || active >= maximumExchanges) {
      response.setHeader("connection", "close");
      unavailable(response);
      return;
    }

    active++;
    const controller = new AbortController();
    const correlation: { id: string | number | null } = { id: null };
    let releaseSlot: (() => void) | undefined;
    let released = false;
    const timer = setTimeout(
      () => {
        controller.abort();
        if (response.headersSent) {
          response.destroy();
        } else {
          response.setHeader("connection", "close");
          unavailable(response, correlation.id);
        }
      },
      Math.max(1, Math.ceil(deadline - performance.now())),
    ).unref();
    const finish = () => {
      if (released) {
        return;
      }
      released = true;
      active--;
      clearTimeout(timer);
      controller.abort();
      releaseSlot?.();
    };
    response.once("finish", finish);
    response.once("close", finish);

    if (path === metadataPath) {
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
      return;
    }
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
    let original: unknown;
    try {
      original = unambiguousJson(
        await collectBody(request, externalBodyLimit),
        externalBodyLimit,
      );
    } catch (error) {
      if (!response.headersSent && !response.destroyed) {
        response.setHeader("connection", "close");
      }
      failure(
        response,
        error instanceof BodyLimitExceeded ? 413 : 400,
        -32600,
        "Invalid MCP request",
      );
      return;
    }
    if (controller.signal.aborted) {
      return;
    }
    const binding = bindRequest(original);
    if (!("message" in binding)) {
      failure(
        response,
        binding.status,
        binding.code,
        binding.reason,
        binding.id ?? null,
      );
      return;
    }
    const id = binding.message.id ?? null;
    correlation.id = id;
    const remainingMs = Math.floor(deadline - performance.now());
    if (remainingMs <= 0) {
      unavailable(response, id ?? null);
      return;
    }
    let reference: string | undefined;
    if (binding.intent) {
      const slot = invocations.reserve({
        intent: binding.intent,
        credential: credential(headers["authorization"]?.[0]),
        peer: config.peer.identity,
        deadline,
        signal: controller.signal,
      });
      if (!slot) {
        unavailable(response, id ?? null);
        return;
      }
      reference = slot.reference;
      releaseSlot = slot.release;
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
      unavailable(response, id ?? null);
      return;
    }
    try {
      const peer = await exchange(payload, controller.signal);
      releaseSlot?.();
      if (
        controller.signal.aborted ||
        performance.now() >= deadline ||
        !validateRelay(peer, config.issuer)
      ) {
        unavailable(response, id ?? null);
        return;
      }
      response.writeHead(peer.status, {
        "content-length": peer.body.byteLength,
        ...(peer.contentType && { "content-type": peer.contentType }),
        ...(peer.challenge && { "www-authenticate": peer.challenge }),
      });
      response.end(peer.body);
    } catch {
      releaseSlot?.();
      unavailable(response, id ?? null);
    }
  }
}
