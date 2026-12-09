import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { buildMcpRoutes } from "../../../apps/api/src/adapters/mcp/mcp.routes";
import { preferenceState } from "../../../apps/api/src/adapters/mcp/mcp-tool-contract";
import { createOAuthResourceAdmission } from "../../../packages/adapters/iam/persistence-kysely/src/oauth/resource-admission";

const requireApi = createRequire(
  new URL("../../../apps/api/package.json", import.meta.url),
);
const Fastify = requireApi("fastify");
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
