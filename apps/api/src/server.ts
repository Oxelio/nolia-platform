// @file apps/api/src/server.ts

// src/server.ts

import { isIP } from "node:net";
import type { Writable } from "node:stream";

import fastifyCors from "@fastify/cors";
import swagger from "@fastify/swagger";
import swaggerUI from "@fastify/swagger-ui";
import Fastify from "fastify";

import { registerHttpAudit } from "#helpers/register-http-audit";
import pkg from "#package" with { type: "json" };

import { authPlugin, buildSessionCookieOptions } from "./auth.js";
import { buildApplicationModule } from "./composition-root/application.module.js";
import { SESSION_COOKIE_NAME } from "./composition-root/iam.module.js";
import { privateProfileRoutes } from "./features/agent-profiles/routes.js";
import { buildClientAdministrationRoutes } from "./features/iam/routes/client-administration.routes.js";
import { buildConnectedApplicationsRoutes } from "./features/iam/routes/connected-applications.routes.js";
import { buildIamRoutes } from "./features/iam/routes/index.js";
import { buildSecurityRoutes } from "./features/iam/security/security.routes.js";
import { managedRoutes } from "./features/managed-analysis/routes.js";
import { privateProjectRoutes } from "./features/project-workspaces/routes.js";
import {
  httpLoggingOptions,
  registerHttpRequestLogging,
} from "./http-logging.js";
import { buildNotificationRoutes } from "./notifications/notification.routes.js";
import { errorHandler } from "./types/error-handler.js";

const apiVersion = "v1";

function ingressConfiguration() {
  const webPeer = process.env["TRUSTED_WEB_ADDRESS"];
  const localSwagger = process.env["NOLIA_LOCAL_SWAGGER"] === "true";
  if (webPeer !== undefined && isIP(webPeer) !== 4) {
    throw new Error("Invalid API Web ingress configuration");
  }
  const webOrigin = webPeer ? process.env["WEB_ORIGIN"] : undefined;
  const origin = webOrigin ? new URL(webOrigin) : undefined;
  if (
    webPeer &&
    (origin?.protocol !== "https:" || origin.origin !== webOrigin)
  ) {
    throw new Error("Invalid API Web origin");
  }
  if (localSwagger && origin?.hostname !== "localhost") {
    throw new Error("Swagger requires the local HTTPS ingress");
  }
  return { webPeer, origin, localSwagger };
}
export async function buildServer(
  createModule: () => ReturnType<
    typeof buildApplicationModule
  > = buildApplicationModule,
  logStream?: Writable,
) {
  const { webPeer, origin, localSwagger } = ingressConfiguration();
  const app = Fastify({
    ...httpLoggingOptions(logStream),
    trustProxy: webPeer
      ? (address, hop) => hop === 0 && address === webPeer
      : false,
  });

  registerHttpRequestLogging(app);
  app.addHook("onRequest", async (request, reply) => {
    const raw = request.raw;
    const headers = raw.headersDistinct;
    if (
      webPeer &&
      (raw.socket.remoteAddress !== webPeer ||
        headers?.["host"]?.length !== 1 ||
        headers["host"][0] !== origin?.host ||
        headers["x-forwarded-proto"]?.length !== 1 ||
        headers["x-forwarded-proto"][0] !== "https")
    ) {
      return reply
        .status(403)
        .send({ error: { code: "authorization.forbidden" } });
    }
    if ((headers?.["authorization"]?.length ?? 0) > 1) {
      return reply.status(400).send({ error: { code: "request.invalid" } });
    }
  });

  // global error handler
  app.setErrorHandler(errorHandler);

  await app.register(fastifyCors, {
    credentials: true,
    origin: true,
    methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  });

  // =========================
  // Documentation
  // =========================
  await app.register(swagger, {
    openapi: {
      info: {
        title: "Architecture API",
        description: "API documentation",
        version: pkg.version,
      },
      servers: [
        {
          url: "/",
        },
      ],
    },
  });

  // =========================
  // Composition Root (DI)
  // =========================
  const container = await createModule();

  app.addHook("onClose", async () => {
    await container.dispose();
  });

  try {
    const sessionCookieOptions = buildSessionCookieOptions();

    registerHttpAudit(app, container.securityEvents);

    await app.register(authPlugin, {
      resolveSession: container.iam.authentication.resolveSession,
      sessionCookieName: SESSION_COOKIE_NAME,
    });
    // =========================
    // Routes registration
    // =========================
    await app.register(
      buildIamRoutes(container.iam, {
        name: SESSION_COOKIE_NAME,
        options: sessionCookieOptions,
      }),
      {
        prefix: `/${apiVersion}/iam`,
      },
    );
    await app.register(
      buildClientAdministrationRoutes(
        container.iam.clientAdministration,
        container.webOrigin,
      ),
      {
        prefix: `/${apiVersion}/iam`,
      },
    );
    await app.register(
      buildConnectedApplicationsRoutes(
        container.iam.delegatedAuthorization,
        container.webOrigin,
      ),
      { prefix: `/${apiVersion}/iam` },
    );
    if (container.projects) {
      await app.register(
        privateProjectRoutes(
          container.projects,
          container.webOrigin,
          container.projectReader,
          async (req) => {
            const cookie = req.cookies[SESSION_COOKIE_NAME],
              actor = req.auth;
            if (!cookie || !actor) {
              return false;
            }
            const current =
              await container.iam.authentication.resolveSession.execute({
                sessionId: cookie,
              });
            return (
              current.success &&
              current.value.userId === actor.userId &&
              current.value.sessionId === actor.sessionId
            );
          },
        ),
        { prefix: "/v1/me/projects" },
      );
    }
    await app.register(
      privateProfileRoutes(container.profiles, container.webOrigin),
      { prefix: "/" + apiVersion },
    );
    await app.register(buildNotificationRoutes(container.notifications), {
      prefix: `/${apiVersion}/notifications`,
    });
    await app.register(
      buildSecurityRoutes(
        container.iam,
        {
          name: SESSION_COOKIE_NAME,
          options: sessionCookieOptions,
        },
        container.audit,
        container.auditQueries,
      ),
      { prefix: `/${apiVersion}/iam` },
    );

    if (container.managedAnalysis && webPeer && origin) {
      await app.register(
        managedRoutes(
          container.managedAnalysis,
          origin.origin,
          async (cookie, subject, session) => {
            const live =
              await container.iam.authentication.resolveSession.execute({
                sessionId: cookie,
              });
            return (
              live.success &&
              live.value.userId === subject &&
              live.value.sessionId === session
            );
          },
          SESSION_COOKIE_NAME,
        ),
        { prefix: "/v1/agent-routing" },
      );
    }

    if (localSwagger) {
      await app.register(swaggerUI, { routePrefix: "/docs" });
    }

    return app;
  } catch (error) {
    try {
      await app.close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Server initialization and cleanup failed",
      );
    }
    throw error;
  }
}
