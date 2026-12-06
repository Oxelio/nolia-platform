import { EventEmitter } from "node:events";

import { IamAuditSecurityEventRecorder } from "@architecture/iam-audit-bridge";
import { KyselyDelegatedAuthorizationAdapter } from "@architecture/iam-persistence-kysely";
import { RedisSessionReader } from "@architecture/iam-session-redis";
import { createMcpResource } from "@architecture/mcp-resource";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  db: { $pickTables: vi.fn(), destroy: vi.fn<() => Promise<void>>() },
  openDatabase: vi.fn(),
  verifyDatabase: vi.fn<() => Promise<void>>(),
  openSessionStore: vi.fn<(options: unknown, client: EventEmitter) => void>(),
  disconnectSessionStore: vi.fn(),
  createProvider: vi.fn(),
  purgeExpired: vi.fn<() => Promise<void>>(),
}));

vi.mock("@architecture/postgres-runtime", () => ({
  createPostgresDatabase: state.openDatabase,
  verifyRuntimeDatabase: state.verifyDatabase,
}));

vi.mock("ioredis", () => ({
  Redis: class extends EventEmitter {
    readonly disconnect = state.disconnectSessionStore;

    constructor(options: unknown) {
      super();
      state.openSessionStore(options, this);
    }
  },
}));

vi.mock("./adapters/oauth-provider.js", () => ({
  createOAuthProvider: state.createProvider,
}));

import type { OAuthRuntimeConfig } from "./config/oauth.config.js";
import { createOAuthRuntime } from "./oauth-runtime.js";

const disabled: OAuthRuntimeConfig = {
  database: {
    host: "postgres",
    port: 5432,
    database: "disposable",
    user: "oauth",
    password: "synthetic-password",
  },
  port: 3001,
  issuer: undefined,
  resources: [],
};

const enabled = {
  ...disabled,
  issuer: {
    options: {
      issuer: "https://issuer.example.test",
      accessTokenKeys: [Buffer.alloc(32, 1)],
      cookieKeys: [Buffer.alloc(32, 2).toString("base64url")],
      artifactKeys: [Buffer.alloc(32, 3)],
      bindingKeys: [Buffer.alloc(32, 4)],
      jwks: { keys: [] },
      trustProxy: false,
    },
    redis: { host: "redis", port: 6379 },
  },
  resources: [createMcpResource("https://issuer.example.test/mcp")],
} satisfies OAuthRuntimeConfig;

beforeEach(() => {
  vi.useFakeTimers();
  state.openDatabase.mockReturnValue(state.db);
  state.db.$pickTables.mockReturnValue(state.db);
  state.db.destroy.mockResolvedValue(undefined);
  state.verifyDatabase.mockResolvedValue(undefined);
  state.createProvider.mockReturnValue({ purgeExpired: state.purgeExpired });
  state.purgeExpired.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it("preflights the OAuth database and allocates no issuer resources when disabled", async () => {
  const runtime = await createOAuthRuntime(disabled);

  expect(state.openDatabase).toHaveBeenCalledExactlyOnceWith({
    ...disabled.database,
    max: 4,
    connectionTimeoutMillis: 5_000,
    options: "-c statement_timeout=2000 -c lock_timeout=500",
  });
  expect(state.verifyDatabase).toHaveBeenCalledExactlyOnceWith(
    state.db,
    "oauth",
    disabled.database.user,
  );
  expect(runtime.issuer).toBeUndefined();
  expect(state.openSessionStore).not.toHaveBeenCalled();
  expect(state.createProvider).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);

  const closing = runtime.close();
  expect(runtime.close()).toBe(closing);
  await closing;
  expect(state.db.destroy).toHaveBeenCalledExactlyOnceWith();
});

it("wires the issuer after preflight and waits for active retention work before releasing connections", async () => {
  const activePoll = Promise.withResolvers<undefined>();
  state.purgeExpired.mockReturnValueOnce(activePoll.promise);
  const runtime = await createOAuthRuntime(enabled);

  expect(state.verifyDatabase).toHaveBeenCalledBefore(state.openSessionStore);
  expect(state.openSessionStore).toHaveBeenCalledExactlyOnceWith(
    {
      ...enabled.issuer.redis,
      connectTimeout: 2_000,
      commandTimeout: 2_000,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
    },
    expect.any(EventEmitter),
  );
  expect(state.createProvider).toHaveBeenCalledExactlyOnceWith(
    enabled.issuer.options,
    expect.any(KyselyDelegatedAuthorizationAdapter),
    expect.any(RedisSessionReader),
    enabled.resources,
  );
  expect(runtime.issuer?.provider.purgeExpired).toBe(state.purgeExpired);
  expect(runtime.issuer?.audit).toBeInstanceOf(IamAuditSecurityEventRecorder);

  await vi.advanceTimersByTimeAsync(59_999);
  expect(state.purgeExpired).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(state.purgeExpired).toHaveBeenCalledTimes(1);

  runtime.stopMaintenance();
  const closing = runtime.close();
  expect(runtime.close()).toBe(closing);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(state.purgeExpired).toHaveBeenCalledTimes(1);
  expect(state.disconnectSessionStore).not.toHaveBeenCalled();
  expect(state.db.destroy).not.toHaveBeenCalled();

  activePoll.resolve(undefined);
  await closing;
  expect(state.disconnectSessionStore).toHaveBeenCalledExactlyOnceWith();
  expect(state.db.destroy).toHaveBeenCalledExactlyOnceWith();
  expect(state.disconnectSessionStore).toHaveBeenCalledBefore(state.db.destroy);
});

it("reports Redis connection transitions and retention failures without exposing errors", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const failure = new Error("synthetic sensitive diagnostic");
  state.purgeExpired.mockRejectedValueOnce(failure);
  const runtime = await createOAuthRuntime(enabled);
  const sessionStore = state.openSessionStore.mock.calls[0]?.[1];
  if (!sessionStore) {
    throw new Error("Missing session store fixture");
  }

  sessionStore.emit("ready");
  sessionStore.emit("error", failure);
  sessionStore.emit("error", failure);
  sessionStore.emit("ready");
  sessionStore.emit("ready");
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    "OAuth session store connection failed",
  );
  expect(info).toHaveBeenCalledExactlyOnceWith(
    "OAuth session store connection recovered",
  );

  await vi.advanceTimersByTimeAsync(120_000);
  expect(error).toHaveBeenCalledExactlyOnceWith(
    "OAuth protocol retention poll failed",
  );
  expect(state.purgeExpired).toHaveBeenCalledTimes(2);
  await runtime.close();
});

it("releases PostgreSQL when preflight fails before the session store opens", async () => {
  const failure = new Error("synthetic preflight failure");
  state.verifyDatabase.mockRejectedValueOnce(failure);

  await expect(createOAuthRuntime(enabled)).rejects.toBe(failure);
  expect(state.openSessionStore).not.toHaveBeenCalled();
  expect(state.createProvider).not.toHaveBeenCalled();
  expect(state.db.destroy).toHaveBeenCalledExactlyOnceWith();
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves both issuer initialization and cleanup failures while still closing PostgreSQL", async () => {
  const startupFailure = new Error("synthetic initialization failure");
  const disconnectFailure = new Error("synthetic disconnect failure");
  state.createProvider.mockImplementationOnce(() => {
    throw startupFailure;
  });
  state.disconnectSessionStore.mockImplementationOnce(() => {
    throw disconnectFailure;
  });

  await expect(createOAuthRuntime(enabled)).rejects.toMatchObject({
    name: "AggregateError",
    errors: [startupFailure, disconnectFailure],
  });
  expect(state.disconnectSessionStore).toHaveBeenCalledExactlyOnceWith();
  expect(state.db.destroy).toHaveBeenCalledExactlyOnceWith();
  expect(vi.getTimerCount()).toBe(0);
});
