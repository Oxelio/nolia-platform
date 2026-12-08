import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { buildMcpRoutes } from "../../../apps/api/src/adapters/mcp/mcp.routes";
import {
  catalog,
  legacy,
  modern,
  normalizeCall,
  sdk,
  summarize,
  toolMessage,
  wireRequest,
} from "./profile.mjs";

const requireApi = createRequire(
  new URL("../../../apps/api/package.json", import.meta.url),
);
const Fastify = requireApi("fastify");
const host = "spike.example.test";
const issuer = `https://${host}`;
const admit = vi.fn(async () => ({
  success: true as const,
  value: { accountId: "synthetic" },
}));
const execute = vi.fn(async () => ({
  content: [{ type: "text" as const, text: "Synthetic result" }],
}));
const server = Fastify({ trustProxy: true });

beforeAll(async () => {
  await server.register(
    buildMcpRoutes(
      {
        issuer,
        host,
        resourceUri: issuer + "/mcp",
        isTrustedProxy: (ip) => ip === "127.0.0.1",
      },
      admit,
      2_000,
      Object.entries(catalog).map(([name, { description, schema }]) => ({
        name,
        description,
        inputSchema: schema,
        execute,
      })),
    ),
  );
});
afterAll(() => server.close());

const name = "get_my_account";
const other = "get_notification_preferences";
const rawModern = toolMessage(name, undefined, modern);
const noModernInfo = {
  ...rawModern,
  params: {
    ...rawModern.params,
    _meta: {
      ...rawModern.params._meta,
      [sdk.CLIENT_INFO_META_KEY]: undefined,
    },
  },
};
const encoded = `=?base64?${Buffer.from(name).toString("base64")}?=`;
const cases = [
  [
    "legacy valid",
    toolMessage(name, undefined, legacy),
    legacy,
    {},
    200,
    1,
    1,
    true,
  ],
  [
    "legacy optional route-header disagreement",
    toolMessage(name, undefined, legacy),
    legacy,
    { "mcp-name": other },
    400,
    0,
    0,
    false,
  ],
  ["modern valid", rawModern, modern, {}, 200, 1, 1, true],
  [
    "modern encoded name",
    rawModern,
    modern,
    { "mcp-name": encoded },
    200,
    1,
    1,
    false,
  ],
  [
    "modern JSON/SSE Accept casing and weights",
    rawModern,
    modern,
    { accept: "Application/JSON; q=1, Text/Event-Stream; Q=0.1" },
    200,
    1,
    1,
    false,
  ],
  ["modern optional info omitted", noModernInfo, modern, {}, 200, 1, 1, true],
  [
    "modern name missing",
    rawModern,
    modern,
    { "mcp-name": null },
    400,
    0,
    0,
    false,
  ],
  [
    "modern wrong name",
    rawModern,
    modern,
    { "mcp-name": other },
    400,
    0,
    0,
    false,
  ],
  [
    "legacy unsupported version",
    toolMessage(name, undefined, legacy),
    "2025-01-01",
    {},
    400,
    1,
    0,
    false,
  ],
  [
    "strict read schema",
    toolMessage(name, { extra: true }, modern),
    modern,
    {},
    400,
    0,
    0,
    false,
  ],
  [
    "legacy batch outside Nolia profile",
    [toolMessage(name, undefined, legacy)],
    legacy,
    {},
    400,
    0,
    0,
    false,
  ],
] as const;

test.each(cases)(
  "%s",
  async (
    label,
    body,
    version,
    headers,
    status,
    admissions,
    effects,
    accepted,
  ) => {
    admit.mockClear();
    execute.mockClear();
    const request = wireRequest(body, version, headers);
    const result = await server.inject({
      method: "POST",
      url: "/mcp",
      remoteAddress: "127.0.0.1",
      headers: {
        ...Object.fromEntries(request.headers),
        host,
        "x-forwarded-proto": "https",
        authorization: "Bearer synthetic",
      },
      payload: await request.clone().text(),
    });
    const packet = await summarize(
      new Response(result.body, {
        status: result.statusCode,
        headers: { "content-type": result.headers["content-type"] ?? "" },
      }),
    );
    console.log(
      JSON.stringify({
        label,
        status: result.statusCode,
        admissions: admit.mock.calls.length,
        effects: execute.mock.calls.length,
        rpcError: packet.packets.at(-1)?.error?.code,
        trustedCandidate: accepted,
      }),
    );
    expect(result.statusCode).toBe(status);
    expect(admit).toHaveBeenCalledTimes(admissions);
    expect(execute).toHaveBeenCalledTimes(effects);
    expect(Boolean(await normalizeCall(request))).toBe(accepted);
  },
);
