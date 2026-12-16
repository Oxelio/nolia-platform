import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { Socket } from "node:net";
import type { TLSSocket } from "node:tls";

import {
  finiteResponseLimit,
  maximumExchanges,
  projectedRequestLimit,
  protocolPath,
  protocolRequest,
  requestBudgetMs,
} from "@architecture/mcp-execution-contract";

import { createGatewayClient } from "./adapters/gateway/gateway-client.js";
import {
  authenticatedOrigin,
  isJsonContent,
  loadWorkloadIdentity,
  privateHeaderLimit,
  readPrivateJson,
} from "./adapters/gateway/private-https.js";
import type { ProtocolResponse } from "./adapters/protocol/finite-response.js";
import { loadMcpApp } from "./adapters/protocol/mcp-app-resource.js";
import { serveProtocol, serviceFailure } from "./adapters/protocol/protocol.js";
import type { ProtocolConfig } from "./config.js";

const shutdownBudgetMs = 15_000;

function writeResponse(res: ServerResponse, result: ProtocolResponse) {
  const { status, contentType, challenge, body } = result;
  res.writeHead(status, {
    "content-length": body.byteLength,
    ...(contentType !== undefined && { "content-type": contentType }),
    ...(challenge !== undefined && { "www-authenticate": challenge }),
  });
  res.end(body);
}

function trackExchange(res: ServerResponse) {
  const start = performance.now();
  const controller = new AbortController();
  const cancel = () => {
    controller.abort();
    res.destroy();
  };
  let deadline = setTimeout(cancel, requestBudgetMs).unref();
  const finished = new Promise<void>((complete) => {
    const cleanup = () => {
      res.removeListener("close", cleanup);
      res.removeListener("finish", cleanup);
      clearTimeout(deadline);
      if (!res.writableFinished) {
        controller.abort();
      }
      complete();
    };
    res.once("finish", cleanup);
    res.once("close", cleanup);
  });
  return {
    signal: controller.signal,
    finished,
    setRemaining(remainingMs: number) {
      clearTimeout(deadline);
      const time = remainingMs - (performance.now() - start);
      if (time <= 0) {
        cancel();
      } else {
        deadline = setTimeout(cancel, time).unref();
      }
    },
  };
}

export async function startProtocolRuntime(config: ProtocolConfig) {
  const [identity, html] = await Promise.all([
    loadWorkloadIdentity(config.tls),
    loadMcpApp(),
  ]);
  if (
    !html.startsWith("<!doctype html>") ||
    Buffer.byteLength(html) > finiteResponseLimit
  ) {
    throw new Error("Invalid MCP App artifact");
  }
  const clients = new Map(
    config.origins.map((origin) => [
      origin.identity,
      createGatewayClient(origin, identity.options),
    ]),
  );
  const sockets = new Set<Socket>();
  const server = createServer({
    ...identity.options,
    requestCert: true,
    rejectUnauthorized: true,
    handshakeTimeout: requestBudgetMs,
    requestTimeout: requestBudgetMs,
    headersTimeout: requestBudgetMs,
    connectionsCheckingInterval: 1000,
    keepAliveTimeout: 1000,
    maxHeaderSize: privateHeaderLimit,
  });
  server.maxConnections = maximumExchanges * 2;
  server.maxRequestsPerSocket = 1;
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });

  let active = 0;
  let closing = false;
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const origin = authenticatedOrigin(req.socket as TLSSocket, config.origins);
    const consume = origin && clients.get(origin.identity);
    if (!consume) {
      res.writeHead(403, { connection: "close" }).end();
      return;
    }
    if (closing) {
      res.writeHead(503, { connection: "close" }).end();
      return;
    }
    if (req.url === "/ready" && req.method === "GET") {
      res.writeHead(204).end();
      return;
    }
    if (req.url !== protocolPath || req.method !== "POST") {
      res.writeHead(404, { connection: "close" }).end();
      return;
    }
    if (!isJsonContent(req)) {
      res.writeHead(415, { connection: "close" }).end();
      return;
    }
    if (active >= maximumExchanges) {
      writeResponse(res, serviceFailure(null, true));
      return;
    }
    active++;
    const exchange = trackExchange(res);
    const { signal } = exchange;
    let id: string | number | null = null;
    try {
      const raw = await readPrivateJson(
        req,
        projectedRequestLimit,
        signal,
      ).catch(() => undefined);
      const input = protocolRequest.safeParse(raw);
      if (!input.success) {
        res.writeHead(400, { connection: "close" }).end();
        return;
      }
      id = input.data.message.id ?? null;
      exchange.setRemaining(input.data.remainingMs);
      signal.throwIfAborted();
      const response = await serveProtocol(
        input.data,
        { issuer: config.issuer, html, consume },
        signal,
      );
      signal.throwIfAborted();
      writeResponse(res, response);
    } catch {
      if (!res.destroyed && !res.headersSent) {
        writeResponse(res, serviceFailure(id, signal.aborted));
      } else {
        res.destroy();
      }
    } finally {
      await exchange.finished;
      active--;
    }
  };
  server.on("request", (req, res) => {
    void handle(req, res).catch(() => res.destroy());
  });
  const listening = once(server, "listening");
  server.listen(config.listen.port, config.listen.address);
  await listening;
  server.on("error", () => console.error("mcp.listener_failure"));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("MCP protocol listener address unavailable");
  }

  let shutdown: Promise<void> | undefined;
  return {
    expiresAt: identity.expiresAt,
    port: address.port,
    close() {
      closing = true;
      shutdown ??= new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          for (const socket of sockets) {
            socket.destroy();
          }
        }, shutdownBudgetMs).unref();
        server.close((error) => {
          clearTimeout(timer);
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      });
      return shutdown;
    },
  };
}
