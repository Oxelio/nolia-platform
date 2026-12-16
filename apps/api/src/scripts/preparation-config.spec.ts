import { createPostgresDatabase } from "@architecture/postgres-runtime";
import { config } from "dotenv";
import { expect, it, vi } from "vitest";

import {
  loadDatabasePreparationConfig,
  loadOAuthProtocolReset,
  loadRuntimeLogins,
} from "./preparation-config.js";
import { runDatabasePreparation } from "./run-database-preparation.js";

vi.mock("dotenv", () => ({ config: vi.fn() }));
vi.mock("@architecture/postgres-runtime", async (original) => ({
  ...(await original<typeof import("@architecture/postgres-runtime")>()),
  createPostgresDatabase: vi.fn(),
  verifyRuntimeDatabase: vi.fn(),
}));

const base = {
  DATABASE_HOST: "postgres",
  DATABASE_PORT: "5432",
  DATABASE_NAME: "fixture",
  PREPARATION_DATABASE_USER: "fixture_owner",
  PREPARATION_DATABASE_PASSWORD: "owner-sentinel",
  API_DATABASE_USER: "fixture_api",
  API_DATABASE_PASSWORD: "api-sentinel",
  WORKER_DATABASE_USER: "fixture_worker",
  WORKER_DATABASE_PASSWORD: "worker-sentinel",
  OAUTH_DATABASE_USER: "fixture_oauth",
  OAUTH_DATABASE_PASSWORD: "oauth-sentinel",
  MCP_GATEWAY_DATABASE_USER: "fixture_mcp_gateway",
  MCP_GATEWAY_DATABASE_PASSWORD: "gateway-sentinel",
};

it("keeps managed preparation independent from an application's stale dotenv file", () => {
  vi.mocked(config).mockClear();
  expect(
    loadDatabasePreparationConfig({ ...base, NOLIA_MANAGED_ENV: "1" }).user,
  ).toBe(base.PREPARATION_DATABASE_USER);
  expect(config).not.toHaveBeenCalled();
});

it("loads owner and runtime values without requiring any API or provider configuration", () => {
  expect(loadDatabasePreparationConfig(base)).toEqual({
    host: "postgres",
    port: 5432,
    database: "fixture",
    user: "fixture_owner",
    password: "owner-sentinel",
  });
  expect(config).toHaveBeenCalledWith({
    path: expect.objectContaining({
      pathname: expect.stringMatching(/\/apps\/api\/\.env\.preparation$/),
    }),
    quiet: true,
  });
  expect(loadRuntimeLogins(base)).toEqual({
    api: { user: "fixture_api", password: "api-sentinel" },
    worker: { user: "fixture_worker", password: "worker-sentinel" },
    oauth: { user: "fixture_oauth", password: "oauth-sentinel" },
    mcpGateway: { user: "fixture_mcp_gateway", password: "gateway-sentinel" },
  });
});

it("rejects missing owner and separate runtime credentials", () => {
  expect(() =>
    loadDatabasePreparationConfig({
      ...base,
      PREPARATION_DATABASE_USER: undefined,
      DATABASE_USER: "fixture_api",
      DATABASE_PASSWORD: "api-sentinel",
    }),
  ).toThrow(/^Invalid database preparation configuration$/);
  expect(() =>
    loadRuntimeLogins({
      ...base,
      WORKER_DATABASE_PASSWORD: undefined,
    }),
  ).toThrow(/^Invalid runtime login configuration$/);
  expect(() =>
    loadRuntimeLogins({ ...base, OAUTH_DATABASE_PASSWORD: undefined }),
  ).toThrow(/^Invalid runtime login configuration$/);
  expect(() =>
    loadRuntimeLogins({ ...base, MCP_GATEWAY_DATABASE_PASSWORD: undefined }),
  ).toThrow(/^Invalid runtime login configuration$/);
});

it("requires an explicit true value to opt in to an OAuth protocol reset", () => {
  expect(loadOAuthProtocolReset({})).toBe(false);
  expect(loadOAuthProtocolReset({ OAUTH_ALLOW_PROTOCOL_RESET: "false" })).toBe(
    false,
  );
  expect(loadOAuthProtocolReset({ OAUTH_ALLOW_PROTOCOL_RESET: "true" })).toBe(
    true,
  );
  expect(() =>
    loadOAuthProtocolReset({ OAUTH_ALLOW_PROTOCOL_RESET: "1" }),
  ).toThrow(/^Invalid OAuth protocol reset configuration$/);
});

it.each([
  { WORKER_DATABASE_USER: base.API_DATABASE_USER },
  { WORKER_DATABASE_PASSWORD: base.API_DATABASE_PASSWORD },
  { WORKER_DATABASE_USER: "invalid name" },
  { WORKER_DATABASE_USER: "pg_worker" },
  { WORKER_DATABASE_USER: "public" },
  { WORKER_DATABASE_USER: "none" },
  { WORKER_DATABASE_PASSWORD: "a\u0007\u00a0synthetic-fixture" },
  { WORKER_DATABASE_PASSWORD: base.PREPARATION_DATABASE_PASSWORD },
  { OAUTH_DATABASE_USER: base.WORKER_DATABASE_USER },
  { OAUTH_DATABASE_PASSWORD: base.API_DATABASE_PASSWORD },
  { OAUTH_DATABASE_USER: base.PREPARATION_DATABASE_USER },
  { OAUTH_DATABASE_PASSWORD: base.PREPARATION_DATABASE_PASSWORD },
  { MCP_GATEWAY_DATABASE_USER: base.API_DATABASE_USER },
  { MCP_GATEWAY_DATABASE_USER: base.PREPARATION_DATABASE_USER },
  { MCP_GATEWAY_DATABASE_PASSWORD: base.OAUTH_DATABASE_PASSWORD },
  {
    PREPARATION_DATABASE_PASSWORD: "a\u0301-fixture",
    MCP_GATEWAY_DATABASE_PASSWORD: "á-fixture",
  },
  {
    API_DATABASE_PASSWORD: "a\u0301-fixture",
    WORKER_DATABASE_PASSWORD: "á-fixture",
  },
  {
    API_DATABASE_PASSWORD: "a\u0301-fixture",
    OAUTH_DATABASE_PASSWORD: "á-fixture",
  },
])(
  "validates runtime logins before opening the reset connection",
  async (overrides) => {
    const previousExitCode = process.exitCode;
    const logger = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    for (const [key, value] of Object.entries({ ...base, ...overrides })) {
      vi.stubEnv(key, value);
    }
    try {
      await runDatabasePreparation("reset");
      expect(createPostgresDatabase).not.toHaveBeenCalled();
      expect(logger).toHaveBeenCalledExactlyOnceWith(
        "Database preparation failed: configuration",
      );
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = previousExitCode;
      logger.mockRestore();
      vi.unstubAllEnvs();
    }
  },
);
