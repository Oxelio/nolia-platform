import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { accept, bind, record as isObject } from "./contract.mjs";
import { sdkExchange } from "./protocol.mjs";

import { buildMcpRoutes } from "../../../apps/api/src/adapters/mcp/mcp.routes";
import { preferenceState } from "../../../apps/api/src/adapters/mcp/mcp-tool-contract";
import { createOAuthResourceAdmission } from "../../../packages/adapters/iam/persistence-kysely/src/oauth/resource-admission";

const requireApi = createRequire(
  new URL("../../../apps/api/package.json", import.meta.url),
);
const Fastify = requireApi("fastify");
const sdk = requireApi("@modelcontextprotocol/server");
const { DelegatedAdmissionErrors } = requireApi(
  "@architecture/iam/application",
);
const { mcpBootstrapPermission, mcpPermissions } = requireApi(
  "@architecture/mcp-resource",
);
const { mcpMetadataPath } =
  await import("../../../apps/api/src/config/mcp.config");
const host = "spike.example.test";
const issuer = `https://${host}`;
const syntheticSubject = "synthetic-subject";
const tool = "set_notification_preference";
const desiredPreference = { channel: "email", enabled: false };
const scope = mcpPermissions.notificationPreferencesWrite;
const metadata = `Bearer resource_metadata="${issuer}${mcpMetadataPath}"`;
const authority = {
  accountId: syntheticSubject,
  clientId: "synthetic-client",
  resourceId: "mcp",
  grantId: "synthetic-grant",
  entitlements: [],
};
const reader = {
  eligibleAccount: vi.fn(),
  client: vi.fn(),
  grant: vi.fn(),
  activeGrant: vi.fn(),
  currentGrants: vi.fn(),
  freshness: vi.fn(),
};
const evaluateAdmission = vi.fn(async (_reader, verified) =>
  verified.scope.includes(scope)
    ? { decision: { success: true, value: { accountId: syntheticSubject } } }
    : {
        decision: {
          success: false,
          error: {
            ...DelegatedAdmissionErrors.insufficientPermission,
            recoveryPermission: scope,
          },
        },
        subjectId: syntheticSubject,
      },
);
const resolveAccessToken = vi.fn(async (token) => {
  if (token === "synthetic-unavailable") {
    throw Object.assign(new Error("synthetic dependency unavailable"), {
      code: "ETIMEDOUT",
    });
  }
  if (token === "synthetic-admitted" || token === "synthetic-insufficient") {
    return {
      credential: authority,
      scope:
        token === "synthetic-admitted" ? [scope] : [mcpBootstrapPermission],
    };
  }
  return undefined;
});
const record = vi.fn(async () => undefined);
const transaction = (_deadline, evaluate) =>
  evaluate({ reader, resolveAccessToken });
const admit = vi.fn(
  createOAuthResourceAdmission(transaction, { evaluateAdmission }, { record }),
);
const execute = vi.fn(async () => ({
  content: [{ type: "text", text: "Synthetic preference applied" }],
}));
const app = Fastify({ trustProxy: true });

beforeAll(async () => {
  await app.register(
    buildMcpRoutes(
      {
        issuer,
        host,
        resourceUri: issuer + "/mcp",
        isTrustedProxy: (ip) => ip === "127.0.0.1",
      },
      admit,
      2_000,
      [
        {
          name: tool,
          description: "Synthetic preference change",
          inputSchema: preferenceState,
          execute,
        },
      ],
    ),
  );
});
afterAll(() => app.close());

const admissionCases = [
  { outcome: "admitted", status: 200, audit: undefined, challenge: undefined },
  {
    outcome: "missing",
    status: 401,
    audit: { actorType: "anonymous" },
    challenge: `${metadata}, scope="${mcpBootstrapPermission}"`,
  },
  {
    outcome: "invalid",
    status: 401,
    audit: { actorType: "anonymous" },
    challenge: `${metadata}, error="invalid_token", scope="${mcpBootstrapPermission}"`,
  },
  {
    outcome: "insufficient",
    status: 403,
    audit: {
      actorType: "user",
      actorId: syntheticSubject,
      subjectId: syntheticSubject,
    },
    challenge: `${metadata}, error="insufficient_scope", scope="${scope}"`,
  },
  {
    outcome: "unavailable",
    status: 503,
    audit: undefined,
    challenge: undefined,
  },
];
const transportCases = [
  {
    transport: "legacy-valid",
    version: "2025-11-25",
    name: tool,
    preAdmissionRejection: false,
  },
  {
    transport: "legacy-unsupported-version",
    version: "2025-01-01",
    name: tool,
    preAdmissionRejection: false,
  },
  {
    transport: "legacy-header-mismatch",
    version: "2025-11-25",
    name: "get_my_account",
    preAdmissionRejection: true,
  },
];
const cases = transportCases.flatMap((transport) =>
  admissionCases.map((credential) => ({ ...transport, ...credential })),
);
const errorByStatus = new Map([
  [401, { code: -32000, message: "Authentication required" }],
  [403, { code: -32000, message: "Permission denied" }],
  [503, { code: -32603, message: "Service temporarily unavailable" }],
]);

test.each(cases)(
  "$transport with $outcome credential",
  async ({
    transport,
    version,
    name,
    preAdmissionRejection,
    outcome,
    status,
    audit,
    challenge,
  }) => {
    vi.clearAllMocks();
    const legacyVersionRejected =
      transport === "legacy-unsupported-version" && status === 200;
    const expectedStatus =
      preAdmissionRejection || legacyVersionRejected ? 400 : status;
    const expectedError = preAdmissionRejection
      ? { code: -32602, message: "Invalid MCP request" }
      : legacyVersionRejected
        ? { code: -32600, message: "Invalid MCP request" }
        : errorByStatus.get(status);
    const response = await app.inject({
      method: "POST",
      url: "/mcp",
      remoteAddress: "127.0.0.1",
      headers: {
        host,
        "x-forwarded-proto": "https",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": version,
        "mcp-method": "tools/call",
        "mcp-name": name,
        ...(outcome !== "missing" && {
          authorization: `Bearer synthetic-${outcome}`,
        }),
      },
      payload: {
        jsonrpc: "2.0",
        id: 254,
        method: "tools/call",
        params: { name: tool, arguments: desiredPreference },
      },
    });
    const packet = JSON.parse(
      /^data: (\{.*\})$/mu.exec(response.body)?.[1] ?? response.body,
    );
    const attemptedAdmissions = admit.mock.calls.length;
    const dispatchedMutations = execute.mock.calls.length;
    const denialAuditFacts = record.mock.calls.length;
    console.log(
      JSON.stringify({
        transport,
        outcome,
        status: response.statusCode,
        rpcError: packet.error,
        attemptedAdmissions,
        dispatchedMutations,
        denialAuditFacts,
        auditActor: record.mock.calls[0]?.[2]?.actorType,
        challenge: response.headers["www-authenticate"],
      }),
    );
    expect(response.statusCode).toBe(expectedStatus);
    expect(packet.jsonrpc).toBe("2.0");
    expect(packet.id).toBe(254);
    expect(packet.error).toEqual(expectedError);
    expect(response.headers["www-authenticate"]).toBe(
      preAdmissionRejection ? undefined : challenge,
    );
    expect(attemptedAdmissions).toBe(preAdmissionRejection ? 0 : 1);
    expect(dispatchedMutations).toBe(expectedStatus === 200 ? 1 : 0);
    if (expectedStatus === 200) {
      expect(execute).toHaveBeenCalledExactlyOnceWith(
        { accountId: syntheticSubject },
        desiredPreference,
        { deadline: expect.any(Number), signal: expect.any(AbortSignal) },
      );
    }
    if (audit && !preAdmissionRejection) {
      expect(record).toHaveBeenCalledExactlyOnceWith(
        "iam.delegated-authorization-denied",
        "denied",
        audit,
        { reason: "resource_admission_denied" },
      );
    } else {
      expect(record).not.toHaveBeenCalled();
    }
  },
);

const legacy = "2025-11-25";
const modern = "2026-07-28";
const clientInfo = { name: "Synthetic client", version: "1.0" };
const ui = "io.modelcontextprotocol/ui";
const extension = "example.test/unused";
const modernMeta = {
  [sdk.PROTOCOL_VERSION_META_KEY]: modern,
  [sdk.CLIENT_INFO_META_KEY]: clientInfo,
  [sdk.CLIENT_CAPABILITIES_META_KEY]: {},
};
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
  extensions: {
    [ui]: { mimeTypes: ["text/html;profile=mcp-app"] },
    [extension]: { ignored: true },
  },
};

const bootstrapCases = [
  [
    legacy,
    "required only",
    { protocolVersion: legacy, clientInfo, capabilities: {} },
  ],
  [
    legacy,
    "optional metadata and App",
    {
      protocolVersion: legacy,
      clientInfo: optionalInfo,
      capabilities: {
        ...capabilities,
        experimental: { [extension]: {} },
        tasks: { list: {} },
      },
    },
  ],
  [legacy, "without params", undefined],
  [legacy, "missing clientInfo", { protocolVersion: legacy, capabilities: {} }],
  [
    legacy,
    "malformed version type",
    { protocolVersion: 7, clientInfo, capabilities: {} },
  ],
  [
    legacy,
    "malformed optional title",
    {
      protocolVersion: legacy,
      clientInfo: { ...clientInfo, title: false },
      capabilities: {},
    },
  ],
  [
    legacy,
    "malformed icon",
    {
      protocolVersion: legacy,
      clientInfo: { ...clientInfo, icons: [{ src: false }] },
      capabilities: {},
    },
  ],
  [
    legacy,
    "malformed roots",
    {
      protocolVersion: legacy,
      clientInfo,
      capabilities: { roots: { listChanged: 1 } },
    },
  ],
  [
    legacy,
    "malformed unknown extension",
    {
      protocolVersion: legacy,
      clientInfo,
      capabilities: { extensions: { [extension]: false } },
    },
  ],
  [
    legacy,
    "malformed experimental entry",
    {
      protocolVersion: legacy,
      clientInfo,
      capabilities: { experimental: { [extension]: false } },
    },
  ],
  [
    legacy,
    "malformed legacy tasks",
    {
      protocolVersion: legacy,
      clientInfo,
      capabilities: { tasks: { requests: { elicitation: { create: false } } } },
    },
  ],
  [
    legacy,
    "malformed App declaration",
    {
      protocolVersion: legacy,
      clientInfo,
      capabilities: { extensions: { [ui]: { mimeTypes: false } } },
    },
  ],
  [
    legacy,
    "unsupported body version",
    { protocolVersion: "2025-01-01", clientInfo, capabilities: {} },
  ],
  [
    legacy,
    "unsupported header version",
    { protocolVersion: legacy, clientInfo, capabilities: {} },
    { "mcp-protocol-version": "2025-01-01" },
  ],
  [
    legacy,
    "routing mismatch",
    { protocolVersion: legacy, clientInfo, capabilities: {} },
    { "mcp-method": "ping" },
  ],
  [modern, "required metadata", { _meta: modernMeta }],
  [modern, "missing metadata", {}],
  [modern, "malformed metadata container", { _meta: [] }],
  [
    modern,
    "missing capabilities",
    { _meta: { ...modernMeta, [sdk.CLIENT_CAPABILITIES_META_KEY]: undefined } },
  ],
  [
    modern,
    "missing client info",
    { _meta: { ...modernMeta, [sdk.CLIENT_INFO_META_KEY]: undefined } },
  ],
  [
    modern,
    "optional metadata and App",
    {
      _meta: {
        ...modernMeta,
        [sdk.CLIENT_INFO_META_KEY]: optionalInfo,
        [sdk.CLIENT_CAPABILITIES_META_KEY]: {
          ...capabilities,
          experimental: { [extension]: {} },
        },
        [sdk.LOG_LEVEL_META_KEY]: "warning",
        progressToken: "synthetic",
        [extension]: { ignored: true },
      },
    },
  ],
  [
    modern,
    "malformed optional title",
    {
      _meta: {
        ...modernMeta,
        [sdk.CLIENT_INFO_META_KEY]: { ...clientInfo, title: false },
      },
    },
  ],
  [
    modern,
    "malformed unknown extension",
    {
      _meta: {
        ...modernMeta,
        [sdk.CLIENT_CAPABILITIES_META_KEY]: {
          extensions: { [extension]: false },
        },
      },
    },
  ],
  [
    modern,
    "malformed experimental entry",
    {
      _meta: {
        ...modernMeta,
        [sdk.CLIENT_CAPABILITIES_META_KEY]: {
          experimental: { [extension]: false },
        },
      },
    },
  ],
  [
    modern,
    "malformed retired tasks",
    {
      _meta: {
        ...modernMeta,
        [sdk.CLIENT_CAPABILITIES_META_KEY]: { tasks: false },
      },
    },
  ],
  [
    modern,
    "malformed App declaration",
    {
      _meta: {
        ...modernMeta,
        [sdk.CLIENT_CAPABILITIES_META_KEY]: {
          extensions: { [ui]: { mimeTypes: false } },
        },
      },
    },
  ],
  [
    modern,
    "malformed progress token",
    { _meta: { ...modernMeta, progressToken: [] } },
  ],
  [
    modern,
    "malformed log level",
    { _meta: { ...modernMeta, [sdk.LOG_LEVEL_META_KEY]: 12 } },
  ],
  [
    modern,
    "unsupported version",
    { _meta: { ...modernMeta, [sdk.PROTOCOL_VERSION_META_KEY]: "2027-01-01" } },
    { "mcp-protocol-version": "2027-01-01" },
  ],
  [
    modern,
    "version inconsistency",
    { _meta: { ...modernMeta, [sdk.PROTOCOL_VERSION_META_KEY]: legacy } },
  ],
  [modern, "routing mismatch", { _meta: modernMeta }, { "mcp-method": "ping" }],
  [
    modern,
    "unexpected routing name",
    { _meta: modernMeta },
    { "mcp-name": "get_my_account" },
  ],
];

function describeOutcome(status, body, admissions, challenge, denialAudit) {
  const frame = /^data: (\{.*\})$/mu.exec(body)?.[1] ?? body;
  const packet = frame ? JSON.parse(frame) : {};
  return [
    status,
    packet.error?.code ?? (packet.result ? "result" : "empty"),
    admissions,
    Boolean(challenge),
    denialAudit,
    packet.result?.protocolVersion ?? null,
  ];
}

const shapeOnly = (value) => (isObject(value) ? {} : null);
function projectShape(value, fields) {
  if (!isObject(value)) return null;
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([name]) => Object.hasOwn(value, name))
      .map(([name, project]) => [name, project(value[name])]),
  );
}

// Keep validation-relevant structure without forwarding unused capability payloads.
function qualifyingCapabilities(
  original,
  projected,
  legacyCapabilities = false,
) {
  if (!isObject(original)) return;
  if (
    isObject(original?.extensions) &&
    Object.entries(original.extensions).some(
      ([name, value]) => name !== ui && !isObject(value),
    )
  ) {
    projected.extensions = null;
  }
  if (
    Object.hasOwn(original, "experimental") &&
    (!isObject(original.experimental) ||
      Object.values(original.experimental).some((value) => !isObject(value)))
  ) {
    projected.experimental = null;
  }
  if (isObject(original.sampling)) {
    projected.sampling = projectShape(original.sampling, {
      context: shapeOnly,
      tools: shapeOnly,
    });
  }
  if (isObject(original.elicitation)) {
    projected.elicitation = projectShape(original.elicitation, {
      form: (value) => projectShape(value, { applyDefaults: (value) => value }),
      url: shapeOnly,
    });
  }
  if (legacyCapabilities && Object.hasOwn(original, "tasks")) {
    const tasks = projectShape(original.tasks, {
      list: shapeOnly,
      cancel: shapeOnly,
      requests: (value) =>
        projectShape(value, {
          sampling: (value) =>
            projectShape(value, { createMessage: shapeOnly }),
          elicitation: (value) => projectShape(value, { create: shapeOnly }),
        }),
    });
    // This standard legacy capability is validated by the SDK even though
    // the qualified profile does not use it to create or support tasks.
    projected.tasks = tasks;
  }
}

test.each(bootstrapCases)(
  "%s bootstrap | %s",
  async (version, label, params, overrides) => {
    // This credential is synthetic. Bootstrap permits it for the differential,
    // while the existing tool suite still exercises real denial mapping below it.
    evaluateAdmission.mockImplementationOnce(async () => ({
      decision: { success: true, value: { accountId: syntheticSubject } },
    }));
    vi.clearAllMocks();
    const method = version === legacy ? "initialize" : "server/discover";
    const message = JSON.parse(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 254,
        method,
        ...(params !== undefined && { params }),
      }),
    );
    const headers = {
      accept,
      "content-type": "application/json",
      "mcp-protocol-version": version,
      ...(version === modern && { "mcp-method": method }),
      ...overrides,
    };
    const response = await app.inject({
      method: "POST",
      url: "/mcp",
      remoteAddress: "127.0.0.1",
      headers: {
        ...headers,
        host,
        "x-forwarded-proto": "https",
        authorization: "Bearer synthetic-admitted",
      },
      payload: message,
    });
    const baseline = describeOutcome(
      response.statusCode,
      response.body,
      admit.mock.calls.length,
      response.headers["www-authenticate"],
      record.mock.calls.length,
    );
    evaluateAdmission.mockReset();
    const projected = bind(message).message;
    async function observe(input, guards) {
      // The existing route checks the SDK's own initialize predicate before
      // transport creation. Exercise the same predicate on the private side.
      if (guards) {
        try {
          sdk.parseJSONRPCMessage(input);
        } catch {
          return [400, -32602, 0, false, 0, null];
        }
        if (method === "initialize" && !sdk.isInitializeRequest(input)) {
          return [404, -32601, 0, false, 0, null];
        }
      }
      let admissions = 0;
      const outcome = await sdkExchange(
        { message: input, headers },
        async () => {
          admissions++;
          return { kind: "ok" };
        },
        "",
        AbortSignal.timeout(2000),
      );
      return describeOutcome(
        outcome.status,
        outcome.body.toString(),
        admissions,
        outcome.headers["www-authenticate"],
        0,
      );
    }
    const unprojected = await observe(message, true);
    const candidate = await observe(projected, false);
    const guarded = await observe(projected, true);
    const qualified = structuredClone(projected);
    qualifyingCapabilities(
      params?.capabilities,
      qualified.params?.capabilities,
      version === legacy,
    );
    qualifyingCapabilities(
      params?._meta?.[sdk.CLIENT_CAPABILITIES_META_KEY],
      qualified.params?._meta?.[sdk.CLIENT_CAPABILITIES_META_KEY],
    );
    const revised = await observe(qualified, true);
    console.log(
      "BOOTSTRAP",
      JSON.stringify({ version, label, baseline, candidate, guarded, revised }),
    );
    expect(unprojected).toEqual(baseline);
    expect(revised).toEqual(baseline);
    expect(execute).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(candidate[2]).toBeLessThanOrEqual(1);
  },
);

test.each([legacy, modern])(
  "%s bootstrap retains genuine denial and failure",
  async (version) => {
    const method = version === legacy ? "initialize" : "server/discover";
    const params =
      version === legacy
        ? { protocolVersion: legacy, clientInfo, capabilities: {} }
        : { _meta: modernMeta };
    const message = { jsonrpc: "2.0", id: 254, method, params };
    const headers = {
      accept,
      "content-type": "application/json",
      "mcp-protocol-version": version,
      ...(version === modern && { "mcp-method": method }),
    };
    for (const [kind, authorization, status, auditCount, token] of [
      ["missing", undefined, 401, 1, undefined],
      [
        "invalid",
        "Bearer synthetic-admitted, Bearer synthetic-other",
        401,
        1,
        "",
      ],
      [
        "insufficient",
        "Bearer synthetic-insufficient",
        403,
        1,
        "synthetic-insufficient",
      ],
      [
        "unavailable",
        "Bearer synthetic-unavailable",
        503,
        0,
        "synthetic-unavailable",
      ],
    ]) {
      vi.clearAllMocks();
      if (kind === "insufficient") {
        evaluateAdmission.mockImplementationOnce(async () => ({
          decision: {
            success: false,
            error: {
              ...DelegatedAdmissionErrors.insufficientPermission,
              recoveryPermission: mcpBootstrapPermission,
            },
          },
          subjectId: syntheticSubject,
        }));
      }
      const baseline = await app.inject({
        method: "POST",
        url: "/mcp",
        remoteAddress: "127.0.0.1",
        headers: {
          ...headers,
          host,
          "x-forwarded-proto": "https",
          ...(authorization && { authorization }),
        },
        payload: message,
      });
      const projected = bind(message);
      expect(projected.intent).toEqual({ operation: "bootstrap" });
      let callbacks = 0;
      const response = await sdkExchange(
        { message: projected.message, headers },
        async (_ref, name) => {
          expect(name).toBe("bootstrap");
          callbacks++;
          return { kind };
        },
        "",
        AbortSignal.timeout(2000),
      );
      expect(baseline.statusCode).toBe(status);
      expect(response.status).toBe(status);
      expect(response.headers["www-authenticate"]).toBe(
        baseline.headers["www-authenticate"],
      );
      expect(admit.mock.calls[0][0]).toMatchObject({
        permission: mcpBootstrapPermission,
        token,
      });
      expect(admit).toHaveBeenCalledTimes(1);
      expect(callbacks).toBe(1);
      expect(record).toHaveBeenCalledTimes(auditCount);
      expect(execute).not.toHaveBeenCalled();
      console.log(
        "BOOTSTRAP-DENIAL",
        JSON.stringify({
          version,
          kind,
          status,
          callbacks,
          auditCount,
          challenge: Boolean(response.headers["www-authenticate"]),
        }),
      );
    }
  },
);
