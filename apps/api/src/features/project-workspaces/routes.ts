import type { ResolveSession } from "@architecture/iam/application";
import {
  type PrivateProjects,
  ProjectError,
  readerLimits,
  type RepositoryRead,
} from "@nolia/project-workspaces";
import { Type } from "@sinclair/typebox";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";

import { sessionView } from "#helpers/session-view";
const id = Type.String({ format: "uuid" }),
  text = Type.String(),
  path = Type.Object({ id }, { additionalProperties: false });
const summary = Type.Object({
  id,
  name: text,
  purpose: text,
  owner: Type.Boolean(),
  state: Type.Union(
    ["available", "pending", "unavailable", "removing"].map((s) =>
      Type.Literal(s),
    ),
  ),
});
const failure = Type.Object({ error: Type.Object({ code: text }) });
const payload = (
  s:
    | typeof summary
    | ReturnType<typeof Type.Array>
    | ReturnType<typeof Type.Intersect>,
) => ({
  200: Type.Object({ data: s }),
  400: failure,
  401: failure,
  403: failure,
  404: failure,
  409: failure,
  412: failure,
  503: failure,
});
const command = Type.Union([
  Type.Object(
    {
      kind: Type.Union([
        Type.Literal("grant"),
        Type.Literal("withdraw"),
        Type.Literal("offer-transfer"),
      ]),
      subject: id,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal("accept-transfer") },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal("remove"), confirmation: id },
    { additionalProperties: false },
  ),
]);
async function respond(
  req: FastifyRequest,
  reply: FastifyReply,
  fn: (actor: string) => Promise<unknown>,
) {
  if (!req.auth) {
    return reply.code(401).send({ error: { code: "authentication.required" } });
  }
  if (req.headers["x-nolia-session-view"] !== sessionView(req.auth)) {
    return reply.code(412).send({ error: { code: "project.session_changed" } });
  }
  try {
    return reply.send({ data: await fn(req.auth.userId) });
  } catch (err) {
    if (!(err instanceof ProjectError)) {
      throw err;
    }
    return reply
      .code(
        (
          {
            invalid: 400,
            inactive: 403,
            not_found: 404,
            conflict: 409,
            unavailable: 503,
          } as const
        )[err.code],
      )
      .send({ error: { code: "project." + err.code } });
  }
}
/** The originating authenticated session, not the subject identifier, must
 * still be the same eligible session after the protected bytes are read. */
export function projectReadSessionStillLive(
  resolveSession: ResolveSession,
  cookieName: string,
) {
  return async (req: FastifyRequest): Promise<boolean> => {
    const cookie = req.cookies[cookieName],
      actor = req.auth;
    if (!cookie || !actor) {
      return false;
    }
    const current = await resolveSession.execute({ sessionId: cookie });
    return (
      current.success &&
      current.value.userId === actor.userId &&
      current.value.sessionId === actor.sessionId
    );
  };
}
export function privateProjectRoutes(
  projects: PrivateProjects,
  origin: string,
  reader?: {
    read(
      subject: string,
      project: string,
      input: unknown,
      live: () => Promise<boolean>,
    ): Promise<RepositoryRead>;
  },
  live?: (req: FastifyRequest) => Promise<boolean>,
): FastifyPluginAsync {
  return async (app) => {
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof Error && "validation" in err) {
        return reply.code(400).send({ error: { code: "project.invalid" } });
      }
      if (
        err instanceof Error &&
        "statusCode" in err &&
        err.statusCode === 413
      ) {
        return reply
          .code(413)
          .send({ error: { code: "project.payload_too_large" } });
      }
      throw err;
    });
    app.addHook("onRequest", async (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (
        (req.headers.origin !== undefined && req.headers.origin !== origin) ||
        req.headers["sec-fetch-site"] === "cross-site" ||
        (!["GET", "HEAD"].includes(req.method) && req.headers.origin !== origin)
      ) {
        return reply.code(403).send({ error: { code: "project.origin" } });
      }
    });
    app.addHook("preValidation", app.authenticate);
    if (reader && live) {
      app.post<{ Params: { id: string } }>(
        "/:id/read",
        {
          bodyLimit: readerLimits.request,
          schema: {
            params: path,
            response: {
              200: Type.Object({ data: Type.Unknown() }),
              400: failure,
              401: failure,
              403: failure,
              404: failure,
              412: failure,
              503: failure,
            },
          },
        },
        (req, reply) =>
          respond(req, reply, (x) =>
            reader.read(x, req.params.id, req.body, () => live(req)),
          ),
      );
    }
    app.get(
      "/identity",
      {
        schema: {
          response: {
            200: Type.Object({
              data: Type.Union([
                Type.Literal("pending"),
                Type.Literal("available"),
                Type.Literal("unavailable"),
              ]),
            }),
            401: failure,
            403: failure,
            412: failure,
            503: failure,
          },
        },
      },
      (req, reply) => respond(req, reply, (x) => projects.identity(x)),
    );
    app.get(
      "/",
      { schema: { response: payload(Type.Array(summary)) } },
      (req, reply) => respond(req, reply, (x) => projects.list(x)),
    );
    app.post<{ Body: { key: string; name: string; purpose?: string } }>(
      "/",
      {
        bodyLimit: 4096,
        schema: {
          body: Type.Object(
            {
              key: id,
              name: Type.String({ minLength: 1, maxLength: 100 }),
              purpose: Type.Optional(Type.String({ maxLength: 500 })),
            },
            { additionalProperties: false },
          ),
          response: payload(summary),
        },
      },
      (req, reply) =>
        respond(req, reply, (x) =>
          projects.create(x, req.body.key, req.body.name, req.body.purpose),
        ),
    );
    app.get<{ Params: { id: string } }>(
      "/:id",
      {
        schema: {
          params: path,
          response: payload(
            Type.Intersect([
              summary,
              Type.Object({
                members: Type.Array(Type.Object({ subject: id, state: text })),
                offeredToMe: Type.Boolean(),
              }),
            ]),
          ),
        },
      },
      (req, reply) =>
        respond(req, reply, (x) => projects.detail(x, req.params.id)),
    );
    app.post<{
      Params: { id: string };
      Body: Parameters<PrivateProjects["change"]>[2];
    }>(
      "/:id/changes",
      {
        bodyLimit: 2048,
        schema: {
          params: path,
          body: command,
          response: {
            200: Type.Object({ data: Type.Null() }),
            400: failure,
            401: failure,
            403: failure,
            404: failure,
            409: failure,
            412: failure,
            503: failure,
          },
        },
      },
      (req, reply) =>
        respond(req, reply, async (x) => {
          await projects.change(x, req.params.id, req.body);
          return null;
        }),
    );
  };
}
