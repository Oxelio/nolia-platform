import { createServer, request } from "node:http";

import type { ProtocolRequest } from "@architecture/mcp-execution-contract";
import { afterEach, expect, it, vi } from "vitest";

import type { GatewayConfig } from "./config.js";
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
) {
  const invocations = new Invocations("test");
  const exchange = vi.fn(respond);
  const server = createServer(
    createIngress(config, invocations, () => true, exchange),
  );
  await listen(server, config.publicListen);
  cleanup.push(() => new Promise((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing test listener");
  }
  const send = (payload: unknown, additional: string[] = []) =>
    new Promise<{
      status: number | undefined;
      challenge: string | undefined;
      body: string;
    }>((resolve, reject) => {
      const body = JSON.stringify(payload);
      const outgoing = request(
        {
          host: "127.0.0.1",
          port: address.port,
          path: "/mcp",
          method: "POST",
          agent: false,
          headers: [
            "host",
            config.host,
            "x-forwarded-proto",
            "https",
            "accept",
            "application/json, text/event-stream",
            "content-type",
            "application/json",
            "content-length",
            String(Buffer.byteLength(body)),
            ...additional,
          ],
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.once("error", reject);
          response.once("end", () =>
            resolve({
              status: response.statusCode,
              challenge: response.headers["www-authenticate"],
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      outgoing.once("error", reject);
      outgoing.end(body);
    });
  return { send, exchange, invocations };
}

const ok = {
  status: 200,
  contentType: "application/json",
  challenge: undefined,
  body: Buffer.from('{"jsonrpc":"2.0","id":254,"result":{}}'),
};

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
