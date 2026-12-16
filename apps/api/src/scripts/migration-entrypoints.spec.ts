import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const chain = {
    ifExists: () => chain,
    cascade: () => chain,
    execute: vi.fn(),
  };
  const db = {
    destroy: vi.fn(),
    schema: {
      dropSchema: vi.fn(() => chain),
      createSchema: vi.fn(() => chain),
    },
  };
  return {
    db,
    create: vi.fn((_options: unknown) => db),
    prepare: vi.fn(),
    checkRuntimeRoles: vi.fn(),
    loadReset: vi.fn(() => false),
    migrate: vi.fn(),
    verify: vi.fn(),
  };
});
vi.mock("@architecture/postgres-runtime", async (original) => ({
  ...(await original<typeof import("@architecture/postgres-runtime")>()),
  createPostgresDatabase: state.create,
  verifyRuntimeDatabase: state.verify,
}));
vi.mock(
  import("@architecture/postgres-runtime/preparation"),
  async (original) => ({
    ...(await original()),
    assertRuntimeRolesProvisionable: state.checkRuntimeRoles,
    prepareDatabase: state.prepare,
    migrateDatabase: state.migrate,
  }),
);
vi.mock("./preparation-config.js", () => ({
  loadDatabasePreparationConfig: () => ({
    user: "owner",
    password: "fixture-owner",
  }),
  loadRuntimeLogins: () => ({
    api: { user: "api", password: "fixture-api" },
    worker: { user: "worker", password: "fixture-worker" },
    oauth: { user: "oauth", password: "fixture-oauth" },
    mcpGateway: { user: "mcp_gateway", password: "fixture-gateway" },
  }),
  loadOAuthProtocolReset: state.loadReset,
}));

afterEach(() => {
  process.exitCode = 0;
  vi.restoreAllMocks();
  state.prepare.mockReset();
  state.checkRuntimeRoles.mockReset();
  state.migrate.mockReset();
  vi.clearAllMocks();
});
const entrypoints = [
  ["up", () => import("./migrate-up.js")],
  ["down", () => import("./migrate-down.js")],
  ["reset", () => import("./migrate-reset.js")],
] as const;

it.each(entrypoints)(
  "%s uses the preparation login and always closes its connections",
  async (name, load) => {
    vi.resetModules();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await load();
    expect(state.create.mock.calls[0]).toEqual([
      { user: "owner", password: "fixture-owner", max: 1 },
    ]);
    expect(state.db.schema.dropSchema).toHaveBeenCalledTimes(
      name === "reset" ? 1 : 0,
    );
    if (name === "reset") {
      expect(state.checkRuntimeRoles).toHaveBeenCalledBefore(
        state.db.schema.dropSchema,
      );
    }
    expect(state.migrate).toHaveBeenCalledTimes(name === "down" ? 1 : 0);
    expect(state.prepare).toHaveBeenCalledTimes(name === "down" ? 0 : 1);
    expect(state.loadReset).toHaveBeenCalledTimes(name === "up" ? 1 : 0);
    expect(state.verify).toHaveBeenCalledTimes(name === "down" ? 0 : 4);
    expect(state.db.destroy).toHaveBeenCalledTimes(name === "down" ? 1 : 5);
    if (name !== "down") {
      expect(state.verify).toHaveBeenCalledWith(state.db, "oauth", "oauth");
      expect(state.verify).toHaveBeenCalledWith(
        state.db,
        "mcpGateway",
        "mcp_gateway",
      );
      expect(state.prepare).toHaveBeenCalledWith(
        state.db,
        expect.objectContaining({
          oauth: { user: "oauth", password: "fixture-oauth" },
          mcpGateway: { user: "mcp_gateway", password: "fixture-gateway" },
        }),
        { allowOAuthProtocolReset: false },
      );
    }
  },
);

it("forwards an explicit cutover opt-in to migrate-up", async () => {
  vi.resetModules();
  state.loadReset.mockReturnValueOnce(true);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  await import("./migrate-up.js");
  expect(state.prepare).toHaveBeenCalledWith(state.db, expect.anything(), {
    allowOAuthProtocolReset: true,
  });
});

it("keeps the existing schema when a configured role cannot be provisioned", async () => {
  vi.resetModules();
  state.checkRuntimeRoles.mockRejectedValueOnce(
    new Error("synthetic role failure"),
  );
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await import("./migrate-reset.js");
  expect(stderr).toHaveBeenCalledWith(
    "Database preparation failed: runtime identity validation",
  );
  expect(state.db.schema.dropSchema).not.toHaveBeenCalled();
  expect(state.prepare).not.toHaveBeenCalled();
  expect(state.db.destroy).toHaveBeenCalledOnce();
});

it.each(entrypoints)(
  "%s minimizes failures and closes the owner before returning",
  async (_, load) => {
    vi.resetModules();
    const failure = new Error("private diagnostic sentinel");
    state.prepare.mockRejectedValueOnce(failure);
    state.migrate.mockRejectedValueOnce(failure);
    const stderr = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    await load();
    expect(process.exitCode).toBe(1);
    expect(stderr).toHaveBeenCalledWith(
      "Database preparation failed: migration and bootstrap",
    );
    expect(state.db.destroy).toHaveBeenCalledOnce();
    expect(state.verify).not.toHaveBeenCalled();
  },
);
