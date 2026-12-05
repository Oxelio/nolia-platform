import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  db: { destroy: vi.fn(), $pickTables: vi.fn() },
  redis: { quit: vi.fn(), disconnect: vi.fn() },
  createRedis: vi.fn(),
  buildIam: vi.fn(),
  loadOAuth: vi.fn(),
  poll: vi.fn(),
  verifyDatabase: vi.fn(),
}));
vi.mock("#config/oauth.config", () => ({ loadOAuthOptions: state.loadOAuth }));
vi.mock("#config/app.config", () => ({
  loadConfig: () => ({
    database: { user: "api_fixture" },
    redis: {},
    smtp: {
      host: "localhost",
      port: 1025,
      username: "",
      password: "",
      from: "test@example.test",
      verifyUrl: "http://localhost/verify",
    },
    security: {},
  }),
}));
vi.mock("./database.module.js", () => ({ createDatabase: () => state.db }));
vi.mock("./redis.module.js", () => ({ createRedis: state.createRedis }));
vi.mock("./iam.module.js", () => ({ buildIamModule: state.buildIam }));
vi.mock("@architecture/postgres-runtime", () => ({
  verifyRuntimeDatabase: state.verifyDatabase,
}));
vi.mock("@architecture/node-runtime", () => ({
  startBackgroundPolling: state.poll,
}));

import { KyselyAuditRepositoryAdapter } from "@architecture/audit-persistence-kysely";

import { buildApplicationModule } from "./application.module.js";

beforeEach(() => {
  vi.resetAllMocks();
  state.createRedis.mockReturnValue(state.redis);
  state.db.$pickTables.mockReturnValue(state.db);
  state.buildIam.mockResolvedValue({
    iam: {},
    configuration: {},
    securityEvents: {},
  });
  state.poll.mockReturnValue(async () => undefined);
  state.db.destroy.mockResolvedValue(undefined);
  state.redis.quit.mockResolvedValue(undefined);
});

afterEach(() => vi.unstubAllEnvs());

describe("MCP application composition", () => {
  it("registers no MCP resource by default", async () => {
    vi.stubEnv("MCP_CONFIG", undefined);
    const app = await buildApplicationModule();
    try {
      expect(app.mcp).toBeUndefined();
      expect(state.buildIam.mock.calls[0]?.at(-1)).toMatchObject({
        delegatedResources: [],
      });
    } finally {
      await app.dispose();
    }
  });

  it("supplies one resource with the independent grants and exact bootstrap policy to IAM and OAuth", async () => {
    const issuer = "https://issuer.example.test";
    const resource = issuer + "/mcp";
    const oauth = { issuer, trustProxy: true };
    state.loadOAuth.mockReturnValue(oauth);
    vi.stubEnv(
      "MCP_CONFIG",
      JSON.stringify({
        enabled: true,
        resource,
        trustedProxyAddress: "192.0.2.1",
      }),
    );
    const app = await buildApplicationModule();
    try {
      expect(app.mcp).toMatchObject({ issuer, resourceUri: resource });
      expect(state.buildIam.mock.calls[0]?.at(-1)).toMatchObject({
        oauth,
        delegatedResources: [
          {
            id: "mcp",
            uri: resource,
            requiredClientPermissions: ["notifications.preferences.read"],
            permissions: [
              { code: "notifications.preferences.read" },
              { code: "account.read" },
              { code: "notifications.preferences.write" },
            ],
          },
        ],
      });
      await expect(
        buildApplicationModule([
          {
            id: "existing",
            uri: resource,
            permissions: [],
          },
        ]),
      ).rejects.toThrow("Invalid MCP configuration");
      expect(state.createRedis).toHaveBeenCalledOnce();
    } finally {
      await app.dispose();
    }
  });

  it("fails before opening dependencies when enabled configuration cannot be bound to OAuth", async () => {
    vi.stubEnv(
      "MCP_CONFIG",
      '{"enabled":true,"resource":"https://issuer.example.test/mcp","trustedProxyAddress":"192.0.2.1"}',
    );
    await expect(buildApplicationModule()).rejects.toThrow(
      "Invalid MCP configuration",
    );
    expect(state.createRedis).not.toHaveBeenCalled();
    expect(state.buildIam).not.toHaveBeenCalled();
  });
});

describe("API composition lifecycle", () => {
  it("serves manual Audit purge without scheduling background consumers", async () => {
    const purge = vi
      .spyOn(KyselyAuditRepositoryAdapter.prototype, "purgeExpired")
      .mockResolvedValue(0);
    const app = await buildApplicationModule();
    try {
      expect(state.verifyDatabase).toHaveBeenCalledExactlyOnceWith(
        state.db,
        "api",
        "api_fixture",
      );
      expect(state.poll).not.toHaveBeenCalled();
      await app.audit.purge();
      expect(purge).toHaveBeenCalledOnce();
    } finally {
      purge.mockRestore();
      await app.dispose();
    }
  });

  it("fails closed before Redis or HTTP assembly when preflight fails", async () => {
    const failure = new Error("database preflight failed");
    state.verifyDatabase.mockRejectedValueOnce(failure);
    await expect(buildApplicationModule()).rejects.toBe(failure);
    expect(state.createRedis).not.toHaveBeenCalled();
    expect(state.poll).not.toHaveBeenCalled();
    expect(state.db.destroy).toHaveBeenCalledOnce();
  });

  it("closes PostgreSQL when Redis creation throws", async () => {
    const failure = new Error("Redis construction failed");
    state.createRedis.mockImplementation(() => {
      throw failure;
    });
    await expect(buildApplicationModule()).rejects.toBe(failure);
    expect(state.db.destroy).toHaveBeenCalledOnce();
    expect(state.poll).not.toHaveBeenCalled();
  });
  it("disconnects Redis and destroys PostgreSQL after initialization failure", async () => {
    const failure = new Error("IAM initialization failed");
    state.buildIam.mockRejectedValue(failure);
    await expect(buildApplicationModule()).rejects.toBe(failure);
    expect(state.redis.disconnect).toHaveBeenCalledOnce();
    expect(state.db.destroy).toHaveBeenCalledOnce();
    expect(state.poll).not.toHaveBeenCalled();
  });
  it("waits for API-local OAuth retention before closing connections", async () => {
    state.buildIam.mockResolvedValueOnce({ oauth: { purgeExpired: vi.fn() } });
    let complete!: () => void;
    const stop = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    state.poll.mockReturnValueOnce(stop);
    const app = await buildApplicationModule(),
      disposing = app.dispose();
    expect(stop).toHaveBeenCalledOnce();
    expect(state.poll.mock.calls[0]?.[2]).toBe(60_000);
    expect(state.db.destroy).not.toHaveBeenCalled();
    expect(state.redis.quit).not.toHaveBeenCalled();
    complete();
    await disposing;
    expect(state.db.destroy).toHaveBeenCalledOnce();
    expect(state.redis.quit).toHaveBeenCalledOnce();
  });
  it("attempts both resource cleanups and preserves cleanup errors", async () => {
    const failure = new Error("Redis quit failed");
    state.redis.quit.mockRejectedValue(failure);
    const app = await buildApplicationModule();
    await expect(app.dispose()).rejects.toBeInstanceOf(AggregateError);
    expect(state.db.destroy).toHaveBeenCalledOnce();
  });
});
