import {
  type PrivateProfiles,
  ProfileError,
  shape,
} from "@nolia/agent-profiles";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";

import { sessionView } from "#helpers/session-view";

import { contract, replyShape } from "./contracts.js";
const base = "/me/agent-profiles";
const status = {
  invalid: 400,
  missing: 404,
  conflict: 409,
  "inactive-owner": 403,
} as const;
async function respond(
  request: FastifyRequest,
  reply: FastifyReply,
  run: (owner: string) => Promise<unknown>,
) {
  if (!request.auth) {
    return reply.code(401).send({ error: { code: "authentication.required" } });
  }
  // A stale tab may still send the current cookie; only the authenticated subject selects rows.
  if (request.headers["x-nolia-session-view"] !== sessionView(request.auth)) {
    return reply
      .code(412)
      .send({ error: { code: "agent-profiles.session-changed" } });
  }
  try {
    return reply.send({ data: await run(request.auth.userId) });
  } catch (error) {
    if (!(error instanceof ProfileError)) {
      throw error;
    }
    return reply.code(status[error.code]).send({
      error: { code: "agent-profiles." + error.code, fields: error.fields },
    });
  }
}
function parseWrite(input: unknown, keys: readonly string[]) {
  if (!shape(input, keys)) {
    throw new ProfileError("invalid", ["request"]);
  }
  const version = input["expectedVersion"];
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  ) {
    throw new ProfileError("invalid", ["expectedVersion"]);
  }
  return { version, definition: input["definition"] };
}
export function privateProfileRoutes(
  profiles: PrivateProfiles,
  origin: string,
): FastifyPluginAsync {
  return async (app) => {
    app.addHook("onRequest", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (Object.keys(req.query as object).length) {
        return reply.code(400).send({
          error: { code: "agent-profiles.invalid", fields: ["request"] },
        });
      }
      const read = req.method === "GET" || req.method === "HEAD";
      const crossOrigin =
        req.headers.origin !== undefined && req.headers.origin !== origin;
      if (
        crossOrigin ||
        req.headers["sec-fetch-site"] === "cross-site" ||
        (!read && req.headers.origin !== origin)
      ) {
        return reply
          .code(403)
          .send({ error: { code: "agent-profiles.origin" } });
      }
    });
    app.addHook("preValidation", app.authenticate);
    const item = {
      params: contract.id,
      response: replyShape(contract.profile),
    };
    app.get(
      base,
      { schema: { response: replyShape(contract.list) } },
      (req, reply) => respond(req, reply, (owner) => profiles.list(owner)),
    );
    app.get(
      base + "/active-catalogue",
      { schema: { response: replyShape(contract.snapshot) } },
      (req, reply) => respond(req, reply, (owner) => profiles.snapshot(owner)),
    );
    app.get<{ Params: { id: string } }>(
      base + "/:id",
      { schema: item },
      (req, reply) =>
        respond(req, reply, (owner) => profiles.get(owner, req.params.id)),
    );
    app.post(
      base,
      { bodyLimit: 32768, schema: { response: replyShape(contract.profile) } },
      (req, reply) =>
        respond(req, reply, (owner) => profiles.create(owner, req.body)),
    );
    app.post<{ Params: { id: string } }>(
      base + "/:id/copy",
      { schema: item },
      (req, reply) =>
        respond(req, reply, (owner) => {
          if (
            req.body !== null &&
            req.body !== undefined &&
            !shape(req.body, [])
          ) {
            throw new ProfileError("invalid", ["request"]);
          }
          return profiles.copy(owner, req.params.id);
        }),
    );
    app.put<{ Params: { id: string } }>(
      base + "/:id",
      { bodyLimit: 32768, schema: item },
      (req, reply) =>
        respond(req, reply, (owner) => {
          const { version, definition } = parseWrite(req.body, [
            "expectedVersion",
            "definition",
          ]);
          return profiles.mutate(owner, req.params.id, version, {
            kind: "save",
            definition,
          });
        }),
    );
    for (const kind of ["activate", "archive", "restore"] as const) {
      app.post<{ Params: { id: string } }>(
        base + "/:id/" + kind,
        { schema: item },
        (req, reply) =>
          respond(req, reply, (owner) =>
            profiles.mutate(
              owner,
              req.params.id,
              parseWrite(req.body, ["expectedVersion"]).version,
              { kind },
            ),
          ),
      );
    }
  };
}
