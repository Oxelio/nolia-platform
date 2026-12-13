import fastifyCookie from "@fastify/cookie";
import Fastify, { LogController } from "fastify";

import { buildOAuthRoutes } from "./adapters/oauth.routes.js";
import { oauthRequestBudget } from "./adapters/oauth-provider.js";
import type { OAuthRuntimeConfig } from "./config/oauth.config.js";
import { createOAuthRuntime } from "./oauth-runtime.js";

const methods = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);

function safeMethod(method: string | undefined) {
  return method && methods.has(method) ? method : "OTHER";
}

export async function buildOAuthServer(
  config: OAuthRuntimeConfig,
  compose = createOAuthRuntime,
) {
  const options = config.issuer?.options;
  const webPeer = options?.trustedWebAddress;
  const authority = options && new URL(options.issuer).host;
  const app = Fastify({
    trustProxy: webPeer
      ? (address, hop) => hop === 0 && address === webPeer
      : false,
    requestTimeout: oauthRequestBudget,
    forceCloseConnections: "idle",
    logController: new LogController({ disableRequestLogging: true }),
    requestIdHeader: false,
    logger: {
      level: "info",
      serializers: {
        req: (request: { method?: string }) => ({
          method: safeMethod(request.method),
        }),
        res: (reply: { statusCode: number }) => ({
          statusCode: reply.statusCode,
        }),
        err: () => ({
          type: "Error",
          message: "[redacted]",
          stack: "[redacted]",
        }),
      },
    },
  });
  if (options) {
    app.addHook("onRequest", async (request, reply) => {
      const { headersDistinct: headers, socket } = request.raw;
      if (
        !webPeer ||
        socket.remoteAddress !== webPeer ||
        headers?.["host"]?.length !== 1 ||
        headers["host"][0] !== authority ||
        headers["x-forwarded-proto"]?.length !== 1 ||
        headers["x-forwarded-proto"][0] !== "https"
      ) {
        return reply.status(403).send({ error: "access_denied" });
      }
      if ((headers["authorization"]?.length ?? 0) > 1) {
        return reply.status(400).send({ error: "invalid_request" });
      }
    });
  }
  app.addHook("onResponse", async (request, reply) => {
    request.log.info(
      {
        method: safeMethod(request.method),
        route: request.routeOptions.url ?? "[unmatched]",
        statusCode: reply.statusCode,
        requestId: String(request.id),
        durationMs: Math.round(reply.elapsedTime),
      },
      "OAuth HTTP request completed",
    );
  });
  app.setErrorHandler((error, request, reply) => {
    const requestStatus =
      error && typeof error === "object" && "statusCode" in error
        ? error.statusCode
        : undefined;
    const statusCode =
      typeof requestStatus === "number" &&
      requestStatus >= 400 &&
      requestStatus < 500
        ? requestStatus
        : 500;
    request.log.warn(
      { statusCode, requestId: String(request.id) },
      "OAuth HTTP request failed",
    );
    return reply
      .status(statusCode)
      .send({ error: statusCode === 500 ? "server_error" : "invalid_request" });
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.status(404).send({ error: "not_found" }),
  );

  try {
    const runtime = await compose(config);
    app.addHook("preClose", (done) => {
      runtime.stopMaintenance();
      done();
    });
    app.addHook("onClose", async () => runtime.close());
    if (runtime.issuer) {
      await app.register(fastifyCookie);
      await app.register(
        buildOAuthRoutes(runtime.issuer.provider, runtime.issuer.audit),
      );
    }
    return app;
  } catch (error) {
    try {
      await app.close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "OAuth server initialization and cleanup failed",
      );
    }
    throw error;
  }
}
