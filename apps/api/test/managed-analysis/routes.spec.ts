import { request } from "node:http";

import Fastify from "fastify";
import { expect, it, vi } from "vitest";

import { authPlugin } from "#app/auth";
import {
  ManagedDecision,
  type Ports,
} from "#features/managed-analysis/decision";
import { managedRoutes } from "#features/managed-analysis/routes";

import { cases, fixture } from "../../../../tests/managed-analysis/fixtures.js";
async function setup() {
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
  const grant = vi.fn<Ports["grant"]>(async () => true),
    release = vi.fn<Ports["release"]>(async () => undefined);
  const service = new ManagedDecision({
    describe: () => f.d,
    now: () => f.at,
    claim: async () => "ok",
    grant,
    release,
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
  return { app, url, headers, body, live, provider, grant, release };
}
it("applies real cookie admission, exact origin, size, strict envelope, no bearer, errors without details", async () => {
  const { app, url, headers, body, live, provider } = await setup();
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

it("distinguishes an interrupted upload, a disconnect during consent, and a completed POST", async () => {
  const { app, url, headers, body, grant, release, provider } = await setup();
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const endpoint = new URL(url, origin);
  const allow = Promise.withResolvers<boolean>();
  try {
    const read = Promise.withResolvers<undefined>();
    const closed = Promise.withResolvers<undefined>();
    app.server.prependOnceListener("request", (incoming, outgoing) => {
      incoming.once("data", () => read.resolve(undefined));
      outgoing.once("close", () => closed.resolve(undefined));
    });
    const partial = request(endpoint, { method: "POST", headers });
    // The local client intentionally closes before completing its request.
    partial.once("error", () => undefined);
    partial.write("{");
    await read.promise;
    partial.destroy();
    await closed.promise;
    expect(grant).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();

    const checking = Promise.withResolvers<AbortSignal>();
    const released = Promise.withResolvers<undefined>();
    grant.mockImplementationOnce(async (_body, _descriptor, signal) => {
      checking.resolve(signal);
      return allow.promise;
    });
    release.mockImplementationOnce(async () => released.resolve(undefined));
    const client = new AbortController();
    const post = { method: "POST", headers, body: JSON.stringify(body) };
    const pending = expect(
      fetch(endpoint, { ...post, signal: client.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    const signal = await checking.promise;
    expect(signal.aborted).toBe(false);
    const canceled = Promise.withResolvers<undefined>();
    signal.addEventListener("abort", () => canceled.resolve(undefined), {
      once: true,
    });
    client.abort();
    await pending;
    await canceled.promise;
    allow.resolve(true);
    await released.promise;
    expect(provider).not.toHaveBeenCalled();

    const response = await fetch(endpoint, post);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ intent: "planifier" });
    expect(provider).toHaveBeenCalledOnce();
  } finally {
    allow.resolve(false);
    app.server.closeAllConnections();
    await app.close();
  }
});
