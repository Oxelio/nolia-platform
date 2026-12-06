// @file apps/api/src/server.ts

// src/server.ts

import fastifyCors from "@fastify/cors";
import swagger from "@fastify/swagger";
import swaggerUI from "@fastify/swagger-ui";
import Fastify from "fastify";

import { registerHttpAudit } from "#helpers/register-http-audit";
import pkg from "#package" with { type: "json" };

import { authPlugin, buildSessionCookieOptions } from "./auth.js";
import { buildApplicationModule } from "./composition-root/application.module.js";
import { SESSION_COOKIE_NAME } from "./composition-root/iam.module.js";
import { buildClientAdministrationRoutes } from "./features/iam/routes/client-administration.routes.js";
import { buildConnectedApplicationsRoutes } from "./features/iam/routes/connected-applications.routes.js";
import { buildIamRoutes } from "./features/iam/routes/index.js";
import { buildSecurityRoutes } from "./features/iam/security/security.routes.js";
import {
  httpLoggingOptions,
  registerHttpRequestLogging,
} from "./http-logging.js";
import { buildNotificationRoutes } from "./notifications/notification.routes.js";
import { errorHandler } from "./types/error-handler.js";

const apiVersion = "v1";
const mcpRequestBudget = 6_000;

export async function buildServer(
  createModule: () => ReturnType<
    typeof buildApplicationModule
  > = buildApplicationModule,
) {
  const app = Fastify({
    ...httpLoggingOptions(),
    trustProxy: process.env["TRUST_PROXY"] === "true",
  });

  registerHttpRequestLogging(app);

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
          url: "http://localhost:3000",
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
    if (container.mcp) {
      if (!container.admitResource) {
        throw new Error("Invalid MCP configuration");
      }
      const [{ buildMcpRoutes }, { buildMcpTools }, { loadMcpApp }] =
        await Promise.all([
          import("#adapters/mcp/mcp.routes"),
          import("#adapters/mcp/mcp-tools"),
          import("#adapters/mcp/mcp-app-resource"),
        ]);
      await app.register(
        buildMcpRoutes(
          container.mcp,
          container.admitResource,
          mcpRequestBudget,
          buildMcpTools(
            container.iam.accounts.getCurrentAccount,
            container.notifications,
          ),
          await loadMcpApp(),
        ),
      );
    }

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

    await app.register(swaggerUI, {
      routePrefix: "/docs",
    });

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
