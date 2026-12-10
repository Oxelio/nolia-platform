import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as createTlsServer } from "node:https";
import { TLSSocket } from "node:tls";

import {
  consumePath,
  consumeRequest,
  consumeRequestLimit,
  maximumExchanges,
  operationOutcomes,
  outcomeLimit,
  requestBudgetMs,
} from "@architecture/mcp-execution-contract";

import { unambiguousJson } from "./binding.js";
import type { GatewayConfig } from "./config.js";
import type { Execute } from "./execution.js";
import { createIngress } from "./ingress.js";
import { Invocations } from "./invocations.js";
import {
  collectBody,
  exchangeWithPeer,
  httpLimits,
  listen,
  type loadIdentity,
  matchesPeer,
  writeJson,
} from "./transport.js";

export async function startGateway(
  config: GatewayConfig,
  tls: Awaited<ReturnType<typeof loadIdentity>>,
  execute: Execute,
) {
  const invocations = new Invocations(
    config.privateListen.address + ":" + config.privateListen.port,
  );
  let accepting = false;
  let privateActive = 0;
  const privateServer = createTlsServer(
    {
      ...httpLimits,
      ...tls,
      requestCert: true,
      handshakeTimeout: 2000,
    },
    (request, response) => {
      void consume(request, response).catch(() => {
        if (!response.headersSent && !response.destroyed) {
          writeJson(response, 503, {});
        }
      });
    },
  );
  privateServer.maxConnections = 16;
  privateServer.keepAliveTimeout = 1000;
  privateServer.on("secureConnection", (socket) => {
    if (!matchesPeer(socket, config.peer.identity)) {
      socket.destroy();
    }
  });

  async function consume(request: IncomingMessage, response: ServerResponse) {
    if (
      !(request.socket instanceof TLSSocket) ||
      !matchesPeer(request.socket, config.peer.identity)
    ) {
      response.destroy();
      return;
    }
    if (request.method !== "POST" || request.url !== consumePath) {
      writeJson(response, 404, {});
      return;
    }
    if (privateActive >= maximumExchanges) {
      response.setHeader("connection", "close");
      writeJson(response, 503, {});
      return;
    }
    privateActive++;
    const timer = setTimeout(() => response.destroy(), requestBudgetMs).unref();
    let responseDone = false;
    let executionDone = false;
    function release() {
      if (responseDone && executionDone) {
        privateActive--;
        clearTimeout(timer);
      }
    }
    const finished = () => {
      if (responseDone) {
        return;
      }
      responseDone = true;
      release();
    };
    response.once("finish", finished);
    response.once("close", finished);
    try {
      let raw: unknown;
      try {
        raw = unambiguousJson(
          await collectBody(request, consumeRequestLimit),
          consumeRequestLimit,
        );
      } catch {
        if (!response.destroyed) {
          response.setHeader("connection", "close");
          writeJson(response, 400, {});
        }
        return;
      }
      const body = consumeRequest.safeParse(raw);
      const contentType = request.headersDistinct["content-type"];
      if (
        !body.success ||
        contentType?.length !== 1 ||
        contentType[0] !== "application/json"
      ) {
        writeJson(response, 400, {});
        return;
      }
      if (response.destroyed) {
        return;
      }
      const claim = invocations.claim(
        body.data.reference,
        config.peer.identity,
      );
      if (claim.kind !== "claimed") {
        writeJson(response, claim.kind === "overloaded" ? 503 : 409, {});
        return;
      }
      try {
        const outcome = await execute(claim.invocation);
        if (response.destroyed) {
          return;
        }
        const result =
          operationOutcomes[claim.invocation.intent.operation].safeParse(
            outcome,
          );
        if (
          !result.success ||
          Buffer.byteLength(JSON.stringify(result.data)) > outcomeLimit
        ) {
          writeJson(response, 500, {});
          return;
        }
        writeJson(response, 200, result.data);
      } finally {
        claim.settle();
      }
    } finally {
      executionDone = true;
      release();
    }
  }

  const publicServer = createServer(
    httpLimits,
    createIngress(
      config,
      invocations,
      () => accepting,
      (payload, signal) => exchangeWithPeer(config.peer, tls, payload, signal),
    ),
  );
  publicServer.maxConnections = 32;
  publicServer.keepAliveTimeout = 1000;

  function close(server: typeof publicServer | typeof privateServer) {
    return new Promise<void>((resolve) => server.close(() => resolve()));
  }
  try {
    await listen(privateServer, config.privateListen);
    await listen(publicServer, config.publicListen);
    accepting = true;
  } catch (error) {
    await Promise.all([close(publicServer), close(privateServer)]);
    throw error;
  }
  return {
    async close() {
      accepting = false;
      await close(publicServer);
      invocations.clear();
      await close(privateServer);
    },
  };
}
