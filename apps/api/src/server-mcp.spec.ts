import type { GetCurrentAccount } from "@architecture/iam/application";
import { mcpPath } from "@architecture/mcp-resource";
import type { InteractiveNotificationsApplication } from "@architecture/notifications/application";
import { describe, expect, it, vi } from "vitest";

import { mcpAppMimeType, mcpAppUri } from "#adapters/mcp/mcp-app-resource";
import type { McpAdmit } from "#adapters/mcp/mcp-authorization";
import { loadMcpOptions, mcpMetadataPath } from "#config/mcp.config";

const state = vi.hoisted(() => ({ buildModule: vi.fn() }));
vi.mock("./composition-root/application.module.js", () => ({
  buildApplicationModule: state.buildModule,
}));

import { buildServer } from "./server.js";

const issuer = "https://issuer.example.test";
const mcp = loadMcpOptions(
  JSON.stringify({
    enabled: true,
    resource: issuer + mcpPath,
    trustedProxyAddress: "127.0.0.1",
  }),
  { issuer, trustProxy: true },
);
const container = () => ({
  iam: { accounts: {}, authentication: {}, administration: {} },
  audit: {},
  configuration: {},
  notifications: {},
  securityEvents: {},
  dispose: vi.fn(),
});

async function toolsFixture() {
  const getCurrentAccount = vi.fn<GetCurrentAccount["execute"]>();
  const getPreferences = vi
    .fn<InteractiveNotificationsApplication["getPreferences"]["execute"]>()
    .mockResolvedValue({
      success: true,
      value: [{ channel: "sms", enabled: false }],
    });
  const updatePreference = vi
    .fn<InteractiveNotificationsApplication["updatePreference"]["execute"]>()
    .mockResolvedValue({
      success: true,
      value: undefined,
    });
  const accountId = "private-internal-account-id";
  const admitResource = vi.fn<McpAdmit>().mockResolvedValue({
    success: true,
    value: { accountId },
  });
  const base = container();
  state.buildModule.mockResolvedValueOnce({
    ...base,
    iam: {
      ...base.iam,
      accounts: { getCurrentAccount: { execute: getCurrentAccount } },
    },
    notifications: {
      getPreferences: { execute: getPreferences },
      updatePreference: { execute: updatePreference },
    },
    oauth: { issuer, admitResource },
    mcp,
  });
  const app = await buildServer();
  const post = (method: string, params?: unknown) =>
    app.inject({
      method: "POST",
      url: mcpPath,
      remoteAddress: "127.0.0.1",
      headers: {
        host: new URL(issuer).host,
        "x-forwarded-proto": "https",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "bEaReR synthetic-access-token",
      },
      payload: { jsonrpc: "2.0", id: 1, method, params },
    });
  return {
    app,
    post,
    getCurrentAccount,
    getPreferences,
    updatePreference,
    admitResource,
    accountId,
  };
}

function wireResult(response: { body: string }) {
  return JSON.parse(
    /^data: (\{.*\})$/mu.exec(response.body)?.[1] ?? response.body,
  ) as unknown;
}

describe("MCP composition in the API runtime", () => {
  it("mounts only the opt-in MCP and discovery routes alongside existing OAuth", async () => {
    state.buildModule.mockResolvedValueOnce(container());
    const disabled = await buildServer();
    try {
      expect(disabled.hasRoute({ method: "POST", url: mcpPath })).toBe(false);
      expect(disabled.hasRoute({ method: "GET", url: mcpMetadataPath })).toBe(
        false,
      );
    } finally {
      await disabled.close();
    }
    state.buildModule.mockResolvedValueOnce({
      ...container(),
      oauth: { issuer, admitResource: vi.fn() },
      mcp,
    });
    const enabled = await buildServer();
    try {
      expect(enabled.hasRoute({ method: "POST", url: mcpPath })).toBe(true);
      expect(enabled.hasRoute({ method: "GET", url: mcpMetadataPath })).toBe(
        true,
      );
      expect(
        enabled.hasRoute({
          method: "GET",
          url: "/.well-known/oauth-authorization-server",
        }),
      ).toBe(true);
    } finally {
      await enabled.close();
    }
  });

  it("fails closed and cleans up if a matching provider was not built", async () => {
    for (const oauth of [
      undefined,
      { issuer: "https://different.example.test" },
    ]) {
      const module = { ...container(), oauth, mcp };
      state.buildModule.mockResolvedValueOnce(module);
      await expect(buildServer()).rejects.toThrow("Invalid MCP configuration");
      expect(module.dispose).toHaveBeenCalledOnce();
    }
  });

  it("advertises exactly the three operation-specific tool contracts", async () => {
    const { app, post, admitResource } = await toolsFixture();
    try {
      const response = await post("tools/list");
      const empty = {
        type: "object",
        properties: {},
        additionalProperties: false,
      };
      const readOnly = { readOnlyHint: true };
      const oauth = (scope: string, hasView = false) => ({
        securitySchemes: [{ type: "oauth2", scopes: [scope] }],
        ...(hasView && { ui: { resourceUri: mcpAppUri } }),
      });
      expect(wireResult(response)).toMatchObject({
        result: {
          tools: [
            {
              name: "get_my_account",
              inputSchema: empty,
              annotations: readOnly,
              _meta: oauth("account.read", true),
            },
            {
              name: "get_notification_preferences",
              inputSchema: empty,
              annotations: readOnly,
              _meta: oauth("notifications.preferences.read", true),
            },
            {
              name: "set_notification_preference",
              inputSchema: {
                type: "object",
                properties: {
                  channel: { type: "string", enum: ["email", "slack", "sms"] },
                  enabled: { type: "boolean" },
                },
                required: ["channel", "enabled"],
                additionalProperties: false,
              },
              annotations: { readOnlyHint: false, idempotentHint: true },
              _meta: oauth("notifications.preferences.write"),
            },
          ],
        },
      });
      expect(admitResource).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("serves only the static App resource with a restrictive CSP, without an IAM decision", async () => {
    const { app, post, admitResource } = await toolsFixture();
    const resource = {
      uri: mcpAppUri,
      mimeType: mcpAppMimeType,
      _meta: {
        ui: {
          csp: {
            connectDomains: [],
            resourceDomains: [],
            frameDomains: [],
            baseUriDomains: [],
          },
        },
      },
    };
    try {
      expect(wireResult(await post("resources/list"))).toMatchObject({
        result: { resources: [{ name: "account_preferences", ...resource }] },
      });
      const read = await post("resources/read", { uri: mcpAppUri });
      expect(read.headers["cache-control"]).toBe("no-store");
      expect(wireResult(read)).toMatchObject({
        result: {
          contents: [
            {
              ...resource,
              text: expect.stringContaining("default-src 'none'"),
            },
          ],
        },
      });
      expect(read.body).not.toContain("synthetic-access-token");
      expect(read.body).not.toContain("private-internal-account-id");
      const unknown = await post("resources/read", {
        uri: "ui://architecture-web/unknown.html",
      });
      expect(wireResult(unknown)).toMatchObject({ error: { code: -32602 } });
      expect(admitResource).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns only a username or a fully masked email and the applicable account facts", async () => {
    const { app, post, getCurrentAccount, admitResource, accountId } =
      await toolsFixture();
    const email = "private-email@example.test";
    const createdAt = "2026-11-28T13:14:15.000Z";
    const account = {
      userId: accountId,
      email,
      isEmailVerified: false,
      role: "admin",
      createdAt,
      updatedAt: "2026-11-29T16:17:18.000Z",
      loginIdentifiers: [
        { kind: "email", value: email, verificationStatus: "pending" },
      ],
    } as const;
    try {
      getCurrentAccount
        .mockResolvedValueOnce({ success: true, value: account })
        .mockResolvedValueOnce({
          success: true,
          value: {
            ...account,
            email: null,
            loginIdentifiers: [
              {
                kind: "username",
                value: "synthetic-alice",
                verificationStatus: "not_required",
              },
            ],
          },
        });
      const call = () => post("tools/call", { name: "get_my_account" });
      const masked = await call();
      const username = await call();
      expect(wireResult(masked)).toEqual({
        jsonrpc: "2.0",
        id: 1,
        result: {
          structuredContent: {
            identifier: "••••@••••",
            emailVerified: false,
            creationDate: "2026-11-28",
          },
          content: [
            {
              type: "text",
              text: "Account: ••••@••••. Created: 2026-11-28. Email verification: unverified.",
            },
          ],
        },
      });
      expect(wireResult(username)).toMatchObject({
        result: {
          structuredContent: {
            identifier: "synthetic-alice",
            creationDate: "2026-11-28",
          },
        },
      });
      expect(username.body).not.toContain("emailVerified");
      for (const sensitive of [
        accountId,
        email,
        createdAt,
        account.updatedAt,
        "admin",
        "synthetic-access-token",
      ]) {
        expect(masked.body + username.body).not.toContain(sensitive);
      }
      expect(admitResource).toHaveBeenCalledWith(
        expect.objectContaining({
          token: "synthetic-access-token",
          permission: "account.read",
        }),
      );
      expect(getCurrentAccount.mock.calls).toEqual([
        [{ actorUserId: accountId }],
        [{ actorUserId: accountId }],
      ]);
    } finally {
      await app.close();
    }
  });

  it("reports an expected account refusal safely and distinguishes it from dependency failure", async () => {
    const { app, post, getCurrentAccount } = await toolsFixture();
    try {
      getCurrentAccount
        .mockResolvedValueOnce({
          success: false,
          error: { code: "user.invalid_id" },
        })
        .mockResolvedValueOnce({
          success: false,
          error: { code: "user.not_found" },
        });
      const call = () => post("tools/call", { name: "get_my_account" });
      const invalid = await call();
      const missing = await call();
      expect(invalid.statusCode).toBe(200);
      expect(wireResult(invalid)).toEqual(wireResult(missing));
      expect(wireResult(missing)).toMatchObject({
        result: {
          isError: true,
          content: [{ text: "Account summary unavailable." }],
        },
      });
      expect(missing.body).not.toContain("user.not_found");
    } finally {
      await app.close();
    }
  });

  it("rejects unsupported channels, omitted state, bulk changes and account selectors before dispatch", async () => {
    const { app, post, admitResource, getPreferences, updatePreference } =
      await toolsFixture();
    try {
      const call = (args: unknown) =>
        post("tools/call", {
          name: "set_notification_preference",
          arguments: args,
        });
      const unsupported = await call({
        channel: "private-canary",
        enabled: false,
      });
      expect(unsupported.statusCode).toBe(400);
      expect(unsupported.json()).toMatchObject({
        error: { message: "Unsupported notification channel" },
      });
      expect(unsupported.body).not.toContain("private-canary");
      for (const args of [
        { channel: "email" },
        { channel: "email", enabled: "false" },
        { channels: ["email", "sms"], enabled: false },
        { channel: "email", enabled: false, accountId: "foreign-account" },
      ]) {
        expect((await call(args)).statusCode).toBe(400);
      }
      expect(
        (
          await post("tools/call", {
            name: "get_notification_preferences",
            arguments: { accountId: "foreign-account" },
          })
        ).statusCode,
      ).toBe(400);
      expect(admitResource).not.toHaveBeenCalled();
      expect(getPreferences).not.toHaveBeenCalled();
      expect(updatePreference).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns a failed tool result when an admitted update rejects after the legacy stream starts", async () => {
    const { app, post, getPreferences, updatePreference } =
      await toolsFixture();
    try {
      updatePreference.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        throw Object.assign(new Error("private-dependency-details"), {
          code: "55P03",
        });
      });
      const response = await post("tools/call", {
        name: "set_notification_preference",
        arguments: { channel: "email", enabled: false },
      });
      expect(response.statusCode).toBe(200);
      expect(wireResult(response)).toMatchObject({
        result: {
          isError: true,
          content: [{ text: "The operation could not be completed." }],
        },
      });
      expect(response.headers["www-authenticate"]).toBeUndefined();
      expect(response.body).not.toMatch(
        /private-dependency-details|structuredContent|preference: disabled/u,
      );
      expect(getPreferences).not.toHaveBeenCalled();
      expect(updatePreference).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });
});
