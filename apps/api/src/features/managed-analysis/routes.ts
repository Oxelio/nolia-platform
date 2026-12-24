import { LIMITS } from "@nolia/managed-analysis";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";

import type { ManagedDecision } from "./decision.js";

const unavailable = { error: { code: "analysis.unavailable" } };
function unavailableReply(reply: FastifyReply) {
  if (!reply.sent && !reply.raw.destroyed) {
    return reply.code(503).send(unavailable);
  }
  return reply;
}
/** Budget starts before parsing or IAM; aborting a disconnected tab never initiates a call. */
function budget(reply: FastifyReply): AbortSignal {
  const ctl = new AbortController();
  const close = () => {
    clearTimeout(timer);
    ctl.abort();
    reply.raw.off("close", close);
    reply.raw.off("finish", close);
  };
  const timer = setTimeout(() => {
    ctl.abort();
    unavailableReply(reply);
  }, LIMITS.deadline);
  timer.unref();
  // IncomingMessage closes after a fully read POST too. Only the response spans
  // both a partial upload and the wait for authorization after the body is read.
  reply.raw.once("close", close);
  reply.raw.once("finish", close);
  return ctl.signal;
}
function admitted(req: FastifyRequest, origin: string): boolean {
  return (
    req.headers.origin === origin &&
    req.headers.authorization === undefined &&
    !req.url.includes("?") &&
    /^application\/json(?:\s*;|$)/iu.test(req.headers["content-type"] ?? "")
  );
}
export function managedRoutes(
  service: ManagedDecision,
  origin: string,
  live: (cookie: string, subject: string, session: string) => Promise<boolean>,
  cookieName: string,
): FastifyPluginAsync {
  return async (app) => {
    const deadlines = new WeakMap<object, AbortSignal>();
    app.addHook("onRequest", async (req, reply) => {
      deadlines.set(req, budget(reply));
      reply.header("Cache-Control", "no-store");
      if (!admitted(req, origin)) {
        return reply.code(403).send({ error: { code: "analysis.denied" } });
      }
    });
    app.addHook("preValidation", app.authenticate);
    app.setErrorHandler((error, _request, reply) => {
      const status =
        (error as { code?: string }).code === "FST_ERR_CTP_BODY_TOO_LARGE"
          ? 413
          : 400;
      if (!reply.sent) {
        return reply.code(status).send({ error: { code: "analysis.invalid" } });
      }
      return reply;
    });
    app.post(
      "/interpret",
      { bodyLimit: LIMITS.request, schema: { hide: true } },
      async (req, reply) => {
        const actor = req.auth,
          cookie = req.cookies[cookieName],
          signal = deadlines.get(req);
        if (!actor || !cookie || !signal) {
          return reply.code(403).send({ error: { code: "analysis.denied" } });
        }
        if (signal.aborted) {
          return unavailableReply(reply);
        }
        try {
          const result = await service.run(
            req.body,
            { subject: actor.userId, session: actor.sessionId },
            () => live(cookie, actor.userId, actor.sessionId),
            signal,
          );
          if (signal.aborted || reply.sent) {
            return unavailableReply(reply);
          }
          return result.ok
            ? { intent: result.intent }
            : reply.code(result.status).send(unavailable);
        } catch {
          return unavailableReply(reply);
        }
      },
    );
  };
}
