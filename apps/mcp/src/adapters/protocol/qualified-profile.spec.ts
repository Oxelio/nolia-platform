import {
  type Outcome,
  type ProtocolRequest,
  requestBudgetMs,
} from "@architecture/mcp-execution-contract";
import {
  mcpBootstrapPermission,
  mcpPermissions,
} from "@architecture/mcp-resource";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  LOG_LEVEL_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { Consume } from "#app/adapters/gateway/gateway-client";

import { serveProtocol } from "./protocol.js";

// Pinned to the SDK 2.4.0 baseline-route.test.mjs and bootstrap-evidence.txt
// at 4bba42ab04dfffaa358a360d2c55b0b1cceffa99. SDK fixtures use the qualified
// projected shape; the Gateway owns raw inputs, projection, admission and Audit.
const legacy = "2025-11-25";
const modern = "2026-07-28";
const unsupportedLegacy = "2025-01-01";
const unsupportedModern = "2027-01-01";
const issuer = "https://synthetic-mcp.invalid";
const metadata = `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp"`;
const reference = "1".repeat(64);
const id = 254;
const tool = "set_notification_preference";
const desired = { channel: "email", enabled: false } as const;
const appCapability = "io.modelcontextprotocol/ui";
const appMime = "text/html;profile=mcp-app";
const clientInfo = { name: "Synthetic client", version: "1.0" };
const optionalInfo = {
  ...clientInfo,
  title: "Synthetic title",
  description: "Synthetic description",
  websiteUrl: "https://example.test",
  icons: [
    {
      src: "https://example.test/icon.png",
      mimeType: "image/png",
      sizes: ["32x32"],
      theme: "light",
    },
  ],
};
const capabilities = {
  roots: { listChanged: true },
  sampling: { context: {}, tools: {} },
  elicitation: { form: {}, url: {} },
  extensions: { [appCapability]: { mimeTypes: [appMime] } },
};
const modernMeta = {
  [PROTOCOL_VERSION_META_KEY]: modern,
  [CLIENT_INFO_META_KEY]: clientInfo,
  [CLIENT_CAPABILITIES_META_KEY]: {},
};
const legacyRequired = {
  protocolVersion: legacy,
  clientInfo,
  capabilities: {},
};

const rpcFrame = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string(), z.null()]),
  result: z
    .object({
      protocolVersion: z.string().optional(),
      structuredContent: z.unknown().optional(),
    })
    .optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

function request(
  version: string,
  method: ProtocolRequest["message"]["method"],
  params?: ProtocolRequest["message"]["params"],
  routing: Partial<ProtocolRequest["headers"]> = {},
): ProtocolRequest {
  return {
    message: {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined && { params }),
    },
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": version,
      ...(version === modern && { "mcp-method": method }),
      ...routing,
    },
    reference,
    remainingMs: requestBudgetMs,
  };
}

async function observe(input: ProtocolRequest, consume: Consume) {
  const response = await serveProtocol(
    input,
    { issuer, html: "<!doctype html>", consume },
    AbortSignal.timeout(requestBudgetMs),
  );
  const body = response.body.toString("utf8");
  const frame = rpcFrame.parse(
    JSON.parse(/^data: (\{.*\})$/mu.exec(body)?.[1] ?? body),
  );
  return { ...frame, status: response.status, challenge: response.challenge };
}

const credentialCases = [
  { outcome: { kind: "ok", data: desired }, status: 200 },
  {
    outcome: { kind: "missing" },
    status: 401,
    error: { code: -32000, message: "Authentication required" },
    challenge: `${metadata}, scope="${mcpBootstrapPermission}"`,
  },
  {
    outcome: { kind: "invalid" },
    status: 401,
    error: { code: -32000, message: "Authentication required" },
    challenge: `${metadata}, error="invalid_token", scope="${mcpBootstrapPermission}"`,
  },
  {
    outcome: { kind: "insufficient" },
    status: 403,
    error: { code: -32000, message: "Permission denied" },
    challenge: `${metadata}, error="insufficient_scope", scope="${mcpPermissions.notificationPreferencesWrite}"`,
  },
  {
    outcome: { kind: "unavailable" },
    status: 503,
    error: { code: -32603, message: "Service temporarily unavailable" },
  },
] as const satisfies readonly {
  outcome: Outcome<typeof tool>;
  status: number;
  error?: { code: number; message: string };
  challenge?: string;
}[];

const toolCases = [
  { transport: "supported legacy version", version: legacy, name: tool },
  {
    transport: "unsupported legacy version",
    version: unsupportedLegacy,
    name: tool,
    code: -32600,
  },
  {
    transport: "legacy routing mismatch",
    version: legacy,
    name: "get_my_account",
    code: -32602,
  },
].flatMap((transport) =>
  credentialCases.map(({ outcome, ...expected }) => ({
    ...transport,
    outcome,
    kind: outcome.kind,
    expected,
  })),
);

describe("qualified tool callback precedence", () => {
  it.each(toolCases)(
    "$transport with $kind outcome",
    async ({ version, name, outcome, code, expected }) => {
      const consume = vi.fn<Consume>().mockResolvedValue(outcome);
      const result = await observe(
        request(
          version,
          "tools/call",
          {
            name: tool,
            arguments: desired,
          },
          { "mcp-method": "tools/call", "mcp-name": name },
        ),
        consume,
      );
      expect(result.id).toBe(id);
      if (code !== undefined) {
        // Approved P1 supersedes legacy admission before transport rejection.
        expect(result.status).toBe(400);
        expect(result.error).toEqual({ code, message: "Invalid MCP request" });
        expect(result.challenge).toBeUndefined();
        expect(consume).not.toHaveBeenCalled();
        return;
      }

      expect(result.status).toBe(expected.status);
      expect(result.error).toEqual(
        "error" in expected ? expected.error : undefined,
      );
      expect(result.challenge).toBe(
        "challenge" in expected ? expected.challenge : undefined,
      );
      expect(Boolean(result.result)).toBe(expected.status === 200);
      if (expected.status === 200) {
        expect(result.result?.structuredContent).toEqual(desired);
      }
      expect(consume).toHaveBeenCalledExactlyOnceWith(
        reference,
        tool,
        expect.any(AbortSignal),
      );
    },
  );
});

interface BootstrapCase {
  label: string;
  params?: ProtocolRequest["message"]["params"];
  routing?: Partial<ProtocolRequest["headers"]>;
  expected?: readonly [status: number, rpc: number];
}

const unknownMethod = [404, -32601] as const;
const invalidInput = [400, -32602] as const;
const sdkRejection = [400, -32600] as const;
const metaMismatch = [400, -32020] as const;

const legacyCases: readonly BootstrapCase[] = [
  { label: "required only", params: legacyRequired },
  {
    label: "optional metadata and App",
    params: {
      ...legacyRequired,
      clientInfo: optionalInfo,
      capabilities: { ...capabilities, tasks: { list: {} } },
    },
  },
  { label: "without params", expected: unknownMethod },
  {
    label: "missing clientInfo",
    params: { protocolVersion: legacy, capabilities: {} },
    expected: unknownMethod,
  },
  {
    label: "malformed version type",
    params: { ...legacyRequired, protocolVersion: null },
    expected: unknownMethod,
  },
  {
    label: "malformed optional title",
    params: { ...legacyRequired, clientInfo: { ...clientInfo, title: null } },
    expected: unknownMethod,
  },
  {
    label: "malformed icon",
    params: {
      ...legacyRequired,
      clientInfo: { ...clientInfo, icons: [{ src: null }] },
    },
    expected: unknownMethod,
  },
  {
    label: "malformed roots",
    params: {
      ...legacyRequired,
      capabilities: { roots: { listChanged: null } },
    },
    expected: unknownMethod,
  },
  {
    label: "malformed unknown extension",
    params: { ...legacyRequired, capabilities: { extensions: null } },
    expected: unknownMethod,
  },
  {
    label: "malformed experimental entry",
    params: { ...legacyRequired, capabilities: { experimental: null } },
    expected: unknownMethod,
  },
  {
    label: "malformed legacy tasks",
    params: {
      ...legacyRequired,
      capabilities: { tasks: { requests: { elicitation: { create: null } } } },
    },
    expected: unknownMethod,
  },
  {
    label: "malformed App declaration",
    params: {
      ...legacyRequired,
      capabilities: { extensions: { [appCapability]: { mimeTypes: null } } },
    },
  },
  {
    label: "unsupported body version",
    params: { ...legacyRequired, protocolVersion: unsupportedLegacy },
  },
  {
    label: "unsupported header version",
    params: legacyRequired,
    routing: { "mcp-protocol-version": unsupportedLegacy },
  },
  {
    label: "routing mismatch",
    params: legacyRequired,
    routing: { "mcp-method": "ping" },
    expected: invalidInput,
  },
];

const modernCases: readonly BootstrapCase[] = [
  { label: "required metadata", params: { _meta: modernMeta } },
  { label: "missing metadata", params: {}, expected: sdkRejection },
  {
    label: "malformed metadata container",
    params: { _meta: null },
    expected: invalidInput,
  },
  {
    label: "missing capabilities",
    params: {
      _meta: {
        [PROTOCOL_VERSION_META_KEY]: modern,
        [CLIENT_INFO_META_KEY]: clientInfo,
      },
    },
    expected: sdkRejection,
  },
  {
    label: "missing client info",
    params: {
      _meta: {
        [PROTOCOL_VERSION_META_KEY]: modern,
        [CLIENT_CAPABILITIES_META_KEY]: {},
      },
    },
  },
  {
    label: "optional metadata and App",
    params: {
      _meta: {
        ...modernMeta,
        [CLIENT_INFO_META_KEY]: optionalInfo,
        [CLIENT_CAPABILITIES_META_KEY]: capabilities,
        [LOG_LEVEL_META_KEY]: "warning",
        progressToken: "synthetic",
      },
    },
  },
  {
    label: "malformed optional title",
    params: {
      _meta: {
        ...modernMeta,
        [CLIENT_INFO_META_KEY]: { ...clientInfo, title: null },
      },
    },
    expected: sdkRejection,
  },
  {
    label: "malformed unknown extension",
    params: {
      _meta: {
        ...modernMeta,
        [CLIENT_CAPABILITIES_META_KEY]: { extensions: null },
      },
    },
    expected: sdkRejection,
  },
  {
    label: "malformed experimental entry",
    params: {
      _meta: {
        ...modernMeta,
        [CLIENT_CAPABILITIES_META_KEY]: { experimental: null },
      },
    },
    expected: sdkRejection,
  },
  {
    label: "malformed retired tasks projected away",
    params: { _meta: modernMeta },
  },
  {
    label: "malformed App declaration",
    params: {
      _meta: {
        ...modernMeta,
        [CLIENT_CAPABILITIES_META_KEY]: {
          extensions: { [appCapability]: { mimeTypes: null } },
        },
      },
    },
  },
  {
    label: "malformed progress token",
    params: { _meta: { ...modernMeta, progressToken: null } },
    expected: invalidInput,
  },
  {
    label: "malformed log level",
    params: { _meta: { ...modernMeta, [LOG_LEVEL_META_KEY]: null } },
    expected: sdkRejection,
  },
  {
    label: "unsupported version",
    params: {
      _meta: { ...modernMeta, [PROTOCOL_VERSION_META_KEY]: unsupportedModern },
    },
    routing: { "mcp-protocol-version": unsupportedModern },
    expected: [400, -32022],
  },
  {
    label: "version inconsistency",
    params: { _meta: { ...modernMeta, [PROTOCOL_VERSION_META_KEY]: legacy } },
    expected: metaMismatch,
  },
  {
    label: "routing mismatch",
    params: { _meta: modernMeta },
    routing: { "mcp-method": "ping" },
    expected: metaMismatch,
  },
  {
    label: "unexpected routing name",
    params: { _meta: modernMeta },
    routing: { "mcp-name": "get_my_account" },
  },
];

describe.each([
  { version: legacy, method: "initialize", cases: legacyCases },
  { version: modern, method: "server/discover", cases: modernCases },
] as const)("qualified $version bootstrap", ({ version, method, cases }) => {
  it.each(cases)("$label", async ({ params, routing, expected }) => {
    const consume = vi.fn<Consume>().mockResolvedValue({ kind: "ok" });
    const result = await observe(
      request(version, method, params, routing),
      consume,
    );
    expect(result.challenge).toBeUndefined();
    if (expected) {
      const [status, code] = expected;
      expect(result.status).toBe(status);
      expect(result.error?.code).toBe(code);
      expect(result.result).toBeUndefined();
      expect(consume).not.toHaveBeenCalled();
      return;
    }
    expect(result).toMatchObject({
      status: 200,
      id,
      result: expect.any(Object),
    });
    expect(result.error).toBeUndefined();
    expect(result.result?.protocolVersion).toBe(
      version === legacy ? legacy : undefined,
    );
    expect(consume).toHaveBeenCalledExactlyOnceWith(
      reference,
      "bootstrap",
      expect.any(AbortSignal),
    );
  });

  it("preserves terminal outcomes from actual bootstrap callbacks", async () => {
    const input = request(
      version,
      method,
      version === legacy ? legacyRequired : { _meta: modernMeta },
    );
    for (const { outcome, ...expected } of credentialCases) {
      if (expected.status === 200) {
        continue;
      }
      const consume = vi.fn<Consume>().mockResolvedValue(outcome);
      const result = await observe(input, consume);
      const { challenge } =
        "challenge" in expected ? expected : { challenge: undefined };
      expect(result.status).toBe(expected.status);
      expect(result.error).toEqual(expected.error);
      expect(result.challenge).toBe(
        challenge?.replace(
          mcpPermissions.notificationPreferencesWrite,
          mcpBootstrapPermission,
        ),
      );
      expect(consume).toHaveBeenCalledExactlyOnceWith(
        reference,
        "bootstrap",
        expect.any(AbortSignal),
      );
    }
  });
});
