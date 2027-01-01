import {
  PrivateProjects,
  ProjectError,
  type ProjectStore,
} from "@nolia/project-workspaces";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";

import { authPlugin } from "#app/auth";
import { sessionView } from "#helpers/session-view";

import { privateProjectRoutes } from "./routes.js";
const subject = "2f70742d-995b-4a60-a8f2-27bb430981f5",
  project = "cc30fefa-d40a-42be-8089-1c049b258cab",
  origin = "https://nolia.test",
  url = "/v1/me/projects";
it("routes only the authenticated subject, fails closed across sessions/origins, and does not enumerate projects", async () => {
  const mock = {
    identity: vi.fn(async () => "pending" as const),
    list: vi.fn(async () => []),
    create: vi.fn(async () => ({
      id: project,
      name: "Game",
      purpose: "",
      owner: true,
      state: "pending" as const,
    })),
    detail: vi.fn(async () => {
      throw new ProjectError("not_found");
    }),
    change: vi.fn(async () => undefined),
  } satisfies ProjectStore;
  const app = Fastify();
  await app.register(authPlugin, {
    sessionCookieName: "sid",
    resolveSession: {
      async execute({ sessionId }) {
        return sessionId === "yes"
          ? {
              success: true,
              value: { userId: subject, sessionId, role: "admin" },
            }
          : { success: false, error: { code: "session.unauthorized" } };
      },
    },
  });
  await app.register(privateProjectRoutes(new PrivateProjects(mock), origin), {
    prefix: url,
  });
  const common = {
    cookie: "sid=yes",
    origin,
    "x-nolia-session-view": sessionView({ userId: subject, sessionId: "yes" }),
  };
  try {
    expect(
      (await app.inject({ method: "GET", url: url + "/identity" })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: url + "/identity",
          headers: { ...common, "x-nolia-session-view": "old" },
        })
      ).statusCode,
    ).toBe(412);
    const identity = await app.inject({
      method: "GET",
      url: url + "/identity",
      headers: common,
    });
    expect(identity.json()).toEqual({ data: "pending" });
    expect(mock.identity).toHaveBeenCalledExactlyOnceWith(subject);
    expect(identity.headers["cache-control"]).toContain("no-store");
    for (const bad of [
      { ...common, origin: "https://other.invalid" },
      { ...common, "sec-fetch-site": "cross-site" },
    ]) {
      expect(
        (await app.inject({ method: "GET", url: url + "/", headers: bad }))
          .statusCode,
      ).toBe(403);
    }
    expect(mock.list).not.toHaveBeenCalled();
    expect(
      (
        await app.inject({ method: "GET", url: url + "/", headers: common })
      ).json(),
    ).toEqual({ data: [] });
    expect(
      (
        await app.inject({
          method: "POST",
          url: url + "/",
          headers: {
            cookie: "sid=yes",
            "x-nolia-session-view": common["x-nolia-session-view"],
          },
          payload: { key: project, name: "Game" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: url + "/",
          headers: common,
          payload: { key: "bad", name: "Game" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: url + "/",
          headers: common,
          payload: { key: project, name: "Game" },
        })
      ).json(),
    ).toMatchObject({ data: { id: project, owner: true } });
    expect(mock.create).toHaveBeenCalledExactlyOnceWith(
      subject,
      project,
      "Game",
      "",
    );
    const denied = await app.inject({
      method: "GET",
      url: url + "/" + project,
      headers: common,
    });
    expect(denied.statusCode).toBe(404);
    expect(denied.json()).toEqual({ error: { code: "project.not_found" } });
  } finally {
    await app.close();
  }
});
