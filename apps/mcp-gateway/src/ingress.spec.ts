import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  request,
  type ServerResponse,
} from "node:http";

import {
  finiteResponseLimit,
  type ProtocolRequest,
} from "@architecture/mcp-execution-contract";
import { afterEach, expect, it, vi } from "vitest";

import { type GatewayConfig, metadataPath } from "./config.js";
import { createIngress } from "./ingress.js";
import { Invocations } from "./invocations.js";
import { listen, type PeerResponse } from "./transport.js";

const issuer = "https://nolia.test";
const config: GatewayConfig = {
  issuer,
  host: "nolia.test",
  resourceUri: issuer + "/mcp",
  trustedProxyAddress: "127.0.0.1",
  publicListen: { address: "127.0.0.1", port: 0 },
  privateListen: { address: "127.0.0.1", port: 0 },
  tls: { caFile: "unused", certFile: "unused", keyFile: "unused" },
  peer: {
    identity: "test.mcp",
    endpoint: new URL("https://127.0.0.1/protocol"),
  },
  database: {
    host: "unused",
    port: 5432,
    database: "unused",
    user: "unused",
    password: "unused",
  },
  tokenKeys: [Buffer.alloc(32)],
  isTrustedProxy: (address) => address === "127.0.0.1",
};
const fixture = {
  jsonrpc: "2.0",
  id: 254,
  method: "tools/call",
  params: { name: "get_my_account" },
};
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()));
});

async function setup(
  respond: (
    payload: ProtocolRequest,
    signal: AbortSignal,
  ) => Promise<PeerResponse>,
  isReady = () => true,
  invocations = new Invocations("test"),
  beforeResponse?: (request: IncomingMessage, response: ServerResponse) => void,
) {
  const exchange = vi.fn(respond);
  const ingress = createIngress(config, invocations, isReady, exchange);
  const server = createServer((request, response) => {
    beforeResponse?.(request, response);
    ingress(request, response);
  });
  await listen(server, config.publicListen);
  cleanup.push(() => new Promise((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing test listener");
  }
  const send = (
    payload: unknown,
    additional: string[] = [],
    options: {
      method?: string;
      path?: string;
      accept?: string;
      contentType?: string;
      raw?: string;
      chunked?: boolean;
      trailers?: Record<string, string>;
      signal?: AbortSignal;
      onHeaders?: (response: IncomingMessage) => void;
    } = {},
  ) =>
    new Promise<{
      status: number | undefined;
      challenge: string | undefined;
      allow: string | undefined;
      body: string;
    }>((resolve, reject) => {
      const body = options.raw ?? JSON.stringify(payload) ?? "";
      const outgoing = request(
        {
          host: "127.0.0.1",
          port: address.port,
          path: options.path ?? "/mcp",
          method: options.method ?? "POST",
          agent: false,
          signal: options.signal,
          headers: [
            "host",
            config.host,
            "x-forwarded-proto",
            "https",
            "accept",
            options.accept ?? "application/json, text/event-stream",
            "content-type",
            options.contentType ?? "application/json",
            ...(options.chunked
              ? ["transfer-encoding", "chunked"]
              : ["content-length", String(Buffer.byteLength(body))]),
            ...additional,
          ],
        },
        (response) => {
          options.onHeaders?.(response);
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.once("error", reject);
          response.once("end", () =>
            resolve({
              status: response.statusCode,
              challenge: response.headers["www-authenticate"],
              allow: response.headers.allow,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      outgoing.once("error", reject);
      if (options.trailers) {
        outgoing.addTrailers(options.trailers);
      }
      outgoing.end(body);
    });
  return { send, exchange, invocations, port: address.port };
}

const ok = {
  status: 200,
  contentType: "application/json",
  challenge: undefined,
  body: Buffer.from('{"jsonrpc":"2.0","id":254,"result":{}}'),
};

it("rejects received trailers after bounded reception, before reserving or forwarding", async () => {
  const { send, exchange, invocations } = await setup(async () => ok);
  const reserve = vi.spyOn(invocations, "reserve");
  const trailers = { "X-Fixture-Trailer": "fixture-marker" };
  const headers = ["Trailer", "X-Fixture-Trailer"];
  const result = await send(fixture, headers, { chunked: true, trailers });
  expect(result).toMatchObject({ status: 400, challenge: undefined });
  expect(JSON.parse(result.body)).toEqual({
    jsonrpc: "2.0",
    id: null,
    error: { code: -32600, message: "Invalid MCP request" },
  });
  expect(reserve).not.toHaveBeenCalled();
  expect(exchange).not.toHaveBeenCalled();

  const ordinary = await send(fixture);
  expect(ordinary.status).toBe(200);
  expect(await send(fixture, [], { chunked: true })).toEqual(ordinary);
});

it("retains body-limit precedence for a request with declared trailers", async () => {
  const { send, exchange } = await setup(async () => ok);
  expect(
    await send(undefined, ["Trailer", "X-Fixture-Trailer"], {
      chunked: true,
      raw: " ".repeat(32 * 1024 + 1),
      trailers: { "X-Fixture-Trailer": "fixture-marker" },
    }),
  ).toMatchObject({ status: 413, challenge: undefined });
  expect(exchange).not.toHaveBeenCalled();
});

it("rejects repeated Authorization before forwarding and keeps the original bearer local", async () => {
  const { send, exchange } = await setup(async () => ok);
  const duplicates = await send(fixture, [
    "Authorization",
    "Bearer one",
    "authorization",
    "Bearer two",
  ]);
  expect(duplicates.status).toBe(400);
  expect(duplicates.challenge).toBeUndefined();
  expect(exchange).not.toHaveBeenCalled();

  const response = await send(fixture, [
    "Authorization",
    "Bearer fixture-credential",
    "Cookie",
    "session=fixture-cookie",
    "X-Marker",
    "fixture-header",
  ]);
  expect(response.status).toBe(200);
  const input = exchange.mock.calls[0]?.[0];
  expect(input?.reference).toMatch(/^[a-f0-9]{64}$/u);
  expect(input?.message).toEqual(fixture);
  expect(JSON.stringify(input)).not.toContain("fixture-credential");
  expect(JSON.stringify(input)).not.toContain("fixture-cookie");
  expect(JSON.stringify(input)).not.toContain("fixture-header");
});

it("ignores Cookie on both public routes without selecting a credential", async () => {
  const { send, exchange, invocations } = await setup(async () => ok);
  const reserve = vi.spyOn(invocations, "reserve");
  const metadata = { path: metadataPath, method: "GET" };
  const cookies = [
    "Cookie",
    "session=fixture-cookie",
    "Cookie",
    "authorization=fixture-cookie-credential",
  ];
  const bindCookie = [
    "Cookie",
    "session=fixture-cookie; authorization=fixture-cookie-credential",
  ];

  const expected = await send(undefined, [], metadata);
  expect(expected.status).toBe(200);
  expect(await send(undefined, cookies, metadata)).toEqual(expected);
  expect(await send(undefined, bindCookie, metadata)).toEqual(expected);
  expect(exchange).not.toHaveBeenCalled();

  const missingCredential = await send(fixture);
  expect(await send(fixture, cookies)).toEqual(missingCredential);
  expect(await send(fixture, bindCookie)).toEqual(missingCredential);
  expect(exchange).toHaveBeenCalledTimes(3);
  expect(reserve.mock.calls.map(([details]) => details.credential)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  for (const [payload] of exchange.mock.calls) {
    expect(JSON.stringify(payload)).not.toContain("fixture-cookie");
  }
});

it("still rejects repeated protocol singleton fields with Cookie present", async () => {
  const { send, exchange } = await setup(async () => ok);
  expect(
    await send(fixture, [
      "Cookie",
      "session=fixture-cookie",
      "Mcp-Protocol-Version",
      "2025-11-25",
      "Mcp-Protocol-Version",
      "2025-11-25",
    ]),
  ).toMatchObject({ status: 400 });
  expect(exchange).not.toHaveBeenCalled();
});

it("relays a canonical challenge and rejects a response outside the transport boundary", async () => {
  const canonical = `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp", error="invalid_token", scope="notifications.preferences.read"`;
  const { send, exchange } = await setup(async () => ({
    ...ok,
    status: 401,
    challenge: canonical,
  }));
  expect(await send(fixture)).toMatchObject({
    status: 401,
    challenge: canonical,
  });
  exchange.mockResolvedValueOnce({ ...ok, status: 302 });
  expect(await send(fixture)).toMatchObject({
    status: 503,
    challenge: undefined,
  });
  exchange.mockResolvedValueOnce({
    ...ok,
    status: 401,
    challenge: 'Bearer realm="other"',
  });
  expect(await send(fixture)).toMatchObject({
    status: 503,
    challenge: undefined,
  });
});

it("rejects an additional exchange while eight bounded responses are pending", async () => {
  const pendingResponse = Promise.withResolvers<PeerResponse>();
  const { send, exchange } = await setup(() => pendingResponse.promise);
  const pending = Array.from({ length: 8 }, () => send(fixture));
  try {
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(8));
    expect(await send(fixture)).toMatchObject({ status: 503 });
    expect(exchange).toHaveBeenCalledTimes(8);
  } finally {
    pendingResponse.resolve(ok);
    const responses = await Promise.all(pending);
    expect(responses.map(({ status }) => status)).toEqual(Array(8).fill(200));
  }
});

it("bounds incomplete reception independently of metadata and trusted exchange capacity", async () => {
  let arrived = 0;
  const { send, exchange, port } = await setup(
    async () => ok,
    undefined,
    undefined,
    (incoming) => {
      if (incoming.method === "POST") {
        arrived++;
      }
    },
  );
  const uploads = Array.from({ length: 8 }, () => {
    const upload = request({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/mcp",
      agent: false,
      headers: {
        host: config.host,
        "x-forwarded-proto": "https",
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "content-length": 100,
      },
    });
    upload.on("error", () => {
      // The fixture deliberately disconnects unfinished uploads.
    });
    upload.write("{");
    return upload;
  });
  try {
    await vi.waitFor(() => expect(arrived).toBe(8));
    expect(
      await send(undefined, [], { path: metadataPath, method: "GET" }),
    ).toMatchObject({ status: 200 });
    expect(await send(fixture)).toMatchObject({ status: 503 });
    expect(exchange).not.toHaveBeenCalled();
  } finally {
    uploads.forEach((upload) => upload.destroy());
  }
  await vi.waitFor(async () => {
    expect(await send(fixture)).toMatchObject({ status: 200 });
  });
  expect(exchange).toHaveBeenCalledTimes(1);
});

it("releases a disconnected final write while a claimed execution still owns its quota", async () => {
  const invocations = new Invocations("test", 1);
  const dispose = new AbortController();
  const headers = Promise.withResolvers<IncomingMessage>();
  const heldWrite = Promise.withResolvers<ServerResponse>();
  const pendingPeer = Promise.withResolvers<PeerResponse>();
  const settleExecution = Promise.withResolvers<() => void>();
  const write = {
    ...fixture,
    params: {
      name: "set_notification_preference",
      arguments: { channel: "email", enabled: false },
    },
  };
  const ping = { jsonrpc: "2.0", id: 2, method: "ping" };
  const { send, exchange } = await setup(
    async ({ message, reference }) => {
      if (message.id === ping.id) {
        return pendingPeer.promise;
      }
      if (reference) {
        const claim = invocations.claim(reference, config.peer.identity);
        if (claim.kind !== "claimed") {
          return { ...ok, status: 503 };
        }
        if (message.id === write.id) {
          settleExecution.resolve(claim.settle);
          return { ...ok, body: Buffer.alloc(finiteResponseLimit, 0x20) };
        }
        claim.settle();
      }
      return ok;
    },
    () => true,
    invocations,
    (request, response) => {
      if (request.headers["x-hold-final-write"] !== "true") {
        return;
      }
      const end = response.end.bind(response);
      vi.spyOn(response, "end").mockImplementation((chunk?: unknown) => {
        const socket = response.socket;
        if (!socket) {
          throw new Error("Missing response socket");
        }
        // Deliver the committed headers, then keep the real socket's body queued.
        response.flushHeaders();
        while (socket.writableCorked > 0) {
          socket.uncork();
        }
        socket.cork();
        const uncork = vi
          .spyOn(socket, "uncork")
          .mockImplementation(() => undefined);
        response.once("close", () => uncork.mockRestore());
        const result = end(chunk);
        heldWrite.resolve(response);
        return result;
      });
    },
  );
  const interrupted = send(write, ["x-hold-final-write", "true"], {
    signal: dispose.signal,
    onHeaders: headers.resolve,
  }).then(
    () => "complete",
    () => "interrupted",
  );
  const pending: ReturnType<typeof send>[] = [];
  try {
    const closedEarly = interrupted.then(() => {
      throw new Error(
        "Response closed before the fixture observed the queued write",
      );
    });
    const response = await Promise.race([heldWrite.promise, closedEarly]);
    const closed = once(response, "close");
    const rewriteStatus = vi.spyOn(response, "writeHead");
    const clientResponse = await Promise.race([headers.promise, closedEarly]);
    expect(clientResponse.statusCode).toBe(200);
    expect(response.writableFinished).toBe(false);
    expect(response.socket?.writableLength).toBeGreaterThan(0);
    for (let index = 0; index < 7; index++) {
      pending.push(send(ping));
    }
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(8));
    const next = { ...write, id: 3 };
    expect((await send(next)).status).toBe(503);
    expect(exchange).toHaveBeenCalledTimes(8);

    clientResponse.socket.resetAndDestroy();
    expect(await interrupted).toBe("interrupted");
    await closed;
    expect(clientResponse.complete).toBe(false);
    expect(response.statusCode).toBe(200);
    expect(rewriteStatus).not.toHaveBeenCalled();
    expect((await send(next)).status).toBe(503);
    expect(exchange).toHaveBeenCalledTimes(9);

    (await settleExecution.promise)();
    expect((await send({ ...write, id: 4 })).status).toBe(200);
    expect(
      exchange.mock.calls.filter(
        ([payload]) => payload.message.id === write.id,
      ),
    ).toHaveLength(1);
  } finally {
    dispose.abort();
    pendingPeer.resolve(ok);
    await Promise.allSettled([interrupted, ...pending]);
  }
});

it("serves protected resource metadata locally and reports drain separately from liveness", async () => {
  let ready = true;
  const { send, exchange } = await setup(
    async () => ok,
    () => ready,
  );
  const metadata = await send(undefined, [], {
    method: "GET",
    path: metadataPath,
  });
  expect(metadata.status).toBe(200);
  expect(JSON.parse(metadata.body)).toEqual({
    resource: issuer + "/mcp",
    authorization_servers: [issuer],
    scopes_supported: ["notifications.preferences.read"],
    bearer_methods_supported: ["header"],
  });
  ready = false;
  expect(
    (await send(undefined, [], { method: "GET", path: "/live" })).status,
  ).toBe(200);
  expect(
    (await send(undefined, [], { method: "GET", path: "/ready" })).status,
  ).toBe(503);
  expect((await send(fixture)).status).toBe(503);
  expect(exchange).not.toHaveBeenCalled();
});

it("rejects untrusted origins, unsupported media and malformed or oversized requests locally", async () => {
  const { send, exchange } = await setup(async () => ok);
  expect(
    (await send(fixture, ["Origin", "https://different.test"])).status,
  ).toBe(403);
  expect(await send(undefined, [], { method: "GET" })).toMatchObject({
    status: 405,
    allow: "POST",
  });
  expect((await send(fixture, [], { path: metadataPath })).status).toBe(404);
  expect((await send(fixture, [], { path: "/other" })).status).toBe(404);
  expect((await send(fixture, [], { contentType: "text/plain" })).status).toBe(
    415,
  );
  expect((await send(fixture, [], { accept: "application/json" })).status).toBe(
    406,
  );
  expect((await send(null, [], { raw: "{ invalid" })).status).toBe(400);
  expect(
    (await send(null, [], { raw: " ".repeat(32 * 1024 + 1) })).status,
  ).toBe(413);
  expect((await send({ ...fixture, params: { name: "unknown" } })).status).toBe(
    400,
  );
  expect(exchange).not.toHaveBeenCalled();
});

it("expires the original request budget before returning a late peer response", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const entered = Promise.withResolvers<AbortSignal>();
    const { send } = await setup(async (_payload, signal) => {
      entered.resolve(signal);
      return new Promise<PeerResponse>((resolve) => {
        signal.addEventListener("abort", () => resolve(ok), { once: true });
      });
    });
    const response = send(fixture);
    const signal = await entered.promise;
    await vi.advanceTimersByTimeAsync(6000);
    const result = await response;
    expect(result).toMatchObject({ status: 503, challenge: undefined });
    expect(JSON.parse(result.body)).toMatchObject({ id: 254 });
    expect(signal.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
