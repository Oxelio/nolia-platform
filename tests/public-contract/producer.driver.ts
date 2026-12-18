import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { SESSION_COOKIE_NAME } from "@architecture/iam-session-redis";
import { it } from "vitest";

import type {
  Capture,
  RequestPacket as Packet,
  Seed,
} from "./nolia-public-contract-wire.mjs";
import {
  check,
  expectedStatus,
  preferenceFor,
  raw,
  serveDriver,
  shape,
  wireBody,
  Witness,
} from "./nolia-public-contract-wire.mjs";
import { buildServer } from "./server.js";
interface Job {
  fixture: Seed;
  requests: Packet[];
  fault: boolean;
}
const ok = <T>(value: T) => ({ success: true, value });

async function capture(
  request: Packet,
  fixture: Seed,
  fault: boolean,
): Promise<Capture> {
  const { op } = request;
  const protectedOp = op === "get" || op === "put";
  if (op === "get") {
    check(request.body === null, "request.payload");
  } else {
    check(
      request.media?.split(";")[0] === "application/json" &&
        request.body !== null,
      "request.media",
    );
    if (op === "put") {
      // Check the emitted Boolean itself; Fastify may coerce before it calls a port.
      check(
        JSON.parse(raw(request.body).toString("utf8")).enabled === false,
        "request.payload",
      );
    }
  }
  const actor = randomUUID();
  const localSession = randomUUID();
  let calls = 0,
    sessions = 0,
    enabled = op === "put",
    disposed = false;
  let portIssue: Witness | undefined;
  function expectPort(condition: boolean, field: string) {
    if (!condition) {
      portIssue = new Witness(field);
      throw portIssue;
    }
  }
  const capabilities = {
    iam: {
      accounts: {
        signUp: {
          execute: async (command: Record<string, unknown>) => {
            calls++;
            const login = command["login"] as
              { kind?: string; value?: string } | undefined;
            expectPort(
              !protectedOp &&
                login?.kind === "email" &&
                login.value === fixture.email &&
                command["password"] === fixture.password &&
                command["passwordConfirmation"] === fixture.password,
              "port.signup",
            );
            return op === "disabled"
              ? { success: false, error: { code: "registration.disabled" } }
              : ok({ userId: fixture.userId });
          },
        },
      },
      authentication: {
        resolveSession: {
          execute: async ({ sessionId }: { sessionId: string }) => {
            sessions++;
            expectPort(
              protectedOp && sessionId === localSession,
              "port.session",
            );
            return ok({ userId: actor, role: "user", sessionId });
          },
        },
      },
      administration: {},
      clientAdministration: {},
      delegatedAuthorization: {},
    },
    notifications: {
      getPreferences: {
        execute: async (command: unknown) => {
          calls++;
          expectPort(
            op === "get" && isDeepStrictEqual(command, { actorUserId: actor }),
            "port.preferences-get",
          );
          return ok([
            { channel: "slack", enabled: false },
            { channel: fixture.channel, enabled },
            { channel: "sms", enabled: true },
          ]);
        },
      },
      updatePreference: {
        execute: async (command: unknown) => {
          calls++;
          expectPort(
            op === "put" &&
              enabled &&
              isDeepStrictEqual(command, {
                actorUserId: actor,
                channel: fixture.channel,
                enabled: false,
              }),
            "port.preferences-put",
          );
          enabled = false;
          return ok(undefined);
        },
      },
    },
    audit: {},
    auditQueries: {},
    securityEvents: { record: async () => undefined },
    dispose: async () => {
      disposed = true;
    },
  };
  // Only application capabilities are replaced; the real server composes its own routes.
  type Factory = NonNullable<Parameters<typeof buildServer>[0]>;
  const app = await buildServer(
    async () => capabilities as unknown as Awaited<ReturnType<Factory>>,
  );
  try {
    const reply = await app.inject({
      method: request.method,
      url: request.path,
      headers: request.media === null ? {} : { "content-type": request.media },
      ...(request.body === null ? {} : { payload: raw(request.body) }),
      ...(protectedOp
        ? { cookies: { [SESSION_COOKIE_NAME]: localSession } }
        : {}),
    });
    const status = reply.statusCode;
    if (portIssue) {
      throw portIssue;
    } // Fastify may turn a failed fixture assertion into HTTP 500.
    if (status !== expectedStatus[op] && status >= 400 && status < 500) {
      // Report a real refusal, not an accepted capture. No refusal body is replayed.
      return { kind: "rejected", request, status };
    }
    check(status === expectedStatus[op], "producer.status", status);
    check(calls === 1 && sessions === Number(protectedOp), "port.calls");
    const contentType = reply.headers["content-type"];
    check(
      contentType === undefined || typeof contentType === "string",
      "producer.media",
    );
    const media = contentType ?? null;
    const bytes = reply.rawPayload;
    if (op === "put") {
      check(bytes.length === 0 && !enabled, "producer.empty-put");
    } else {
      check(media?.split(";")[0] === "application/json", "producer.media");
      const envelope = JSON.parse(bytes.toString("utf8"));
      if (op === "signup") {
        check(
          envelope.data?.userId === fixture.userId,
          "producer.userId",
          shape(envelope.data?.userId),
        );
      }
      if (op === "disabled") {
        check(
          envelope.error?.code === "registration.disabled",
          "producer.error-code",
        );
      }
      if (op === "get") {
        const flag = preferenceFor(envelope.data, fixture.channel)["enabled"];
        check(
          flag === (fault ? "false" : false),
          "producer.enabled",
          shape(flag),
        );
      }
    }
    return {
      kind: "captured",
      request,
      wire: { status, media, body: wireBody(bytes) },
    };
  } finally {
    await app.close();
    check(disposed, "cleanup.fastify");
  }
}
it("captures the registered producer", async () => {
  await serveDriver(async ({ requests, fixture, fault }: Job) => {
    const captures = [];
    for (const request of requests) {
      captures.push(await capture(request, fixture, fault));
    }
    return captures;
  });
}, 60000);
