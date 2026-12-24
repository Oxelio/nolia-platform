import Fastify from "fastify";
import { expect, it, vi } from "vitest";

import { authPlugin } from "#app/auth";
import { ManagedDecision } from "#features/managed-analysis/decision";
import { managedRoutes } from "#features/managed-analysis/routes";

import { cases, fixture } from "../../../../tests/managed-analysis/fixtures.js";
it("applies real cookie admission, exact origin, size, strict envelope, no bearer, errors without details", async () => {
  const app = Fastify();
  const f = fixture(),
    body = f.body(cases[0][0]);
  const get = vi.fn(async () => ({
    success: true,
    value: { userId: "fictional-owner", sessionId: "session", role: "user" },
  }));
  await app.register(authPlugin, {
    sessionCookieName: "sid",
    resolveSession: { execute: get } as never,
  });
  const live = vi.fn(async () => true),
    provider = vi.fn(async () => ({ intent: "planifier" as const }));
  const service = new ManagedDecision({
    describe: () => f.d,
    now: () => f.at,
    claim: async () => "ok",
    grant: async () => true,
    release: async () => undefined,
    provider,
  });
  await app.register(managedRoutes(service, f.d.origin, live, "sid"), {
    prefix: "/v1/agent-routing",
  });
  const url = "/v1/agent-routing/interpret",
    headers = {
      origin: f.d.origin,
      cookie: "sid=opaque",
      "content-type": "application/json",
    };
  try {
    const valid = await app.inject({
      method: "POST",
      url,
      headers,
      payload: body,
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.headers["cache-control"]).toBe("no-store");
    expect(valid.json()).toEqual({ intent: "planifier" });
    expect(live).toHaveBeenCalledExactlyOnceWith(
      "opaque",
      "fictional-owner",
      "session",
    );
    expect(provider).toHaveBeenCalledTimes(1);
    const attempts = [
      { url: url + "?extra=1", headers, status: 403, payload: body },
      {
        url,
        headers: { ...headers, origin: "https://other.invalid" },
        status: 403,
        payload: body,
      },
      {
        url,
        headers: { ...headers, authorization: "Bearer synthetic" },
        status: 403,
        payload: body,
      },
      { url, headers: { ...headers, cookie: "" }, status: 401, payload: body },
      {
        url,
        headers: { ...headers, "content-type": "text/plain" },
        status: 403,
        payload: "fictional text",
      },
      { url, headers, status: 400, payload: { ...body, extra: "unexpected" } },
      { url, headers, status: 400, payload: "{" },
      {
        url,
        headers,
        status: 413,
        payload: { ...body, text: "x".repeat(33000) },
      },
    ];
    for (const a of attempts) {
      const res = await app.inject({
        method: "POST",
        url: a.url,
        headers: a.headers,
        payload: a.payload,
      });
      expect(res.statusCode).toBe(a.status);
      expect(res.body).not.toContain(body.text);
    }
    live.mockResolvedValueOnce(false);
    expect(
      (await app.inject({ method: "POST", url, headers, payload: body }))
        .statusCode,
    ).toBe(403);
    provider.mockRejectedValueOnce(new Error("provider detail"));
    const down = await app.inject({
      method: "POST",
      url,
      headers,
      payload: body,
    });
    expect(down.statusCode).toBe(503);
    expect(down.json()).toEqual({ error: { code: "analysis.unavailable" } });
    expect(provider).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
  }
});
