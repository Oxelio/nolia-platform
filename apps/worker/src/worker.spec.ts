import { KyselyAuditRepositoryAdapter } from "@architecture/audit-persistence-kysely";
import { OutboxWorker } from "@architecture/messaging/application";
import { KyselyNotificationRepositoryAdapter } from "@architecture/notifications-persistence-kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const db = { $pickTables: vi.fn(), destroy: vi.fn() };
  const schedules: {
    work: () => Promise<unknown>;
    onError: (error: unknown) => void;
    interval?: number;
    immediate?: boolean;
    stop: () => Promise<void>;
  }[] = [];
  return {
    db,
    schedules,
    open: vi.fn(),
    verify: vi.fn(),
    progress: vi.fn(),
    projectRun: vi.fn(async () => undefined),
    poll: vi.fn(
      (
        work: () => Promise<unknown>,
        onError: (error: unknown) => void,
        interval?: number,
        immediate?: boolean,
      ) => {
        const stop = vi.fn(async () => undefined);
        schedules.push({
          work,
          onError,
          stop,
          ...(interval === undefined ? {} : { interval }),
          ...(immediate === undefined ? {} : { immediate }),
        });
        return stop;
      },
    ),
  };
});

vi.mock("@architecture/postgres-runtime", () => ({
  createPostgresDatabase: state.open,
  verifyRuntimeDatabase: state.verify,
}));
vi.mock("@nolia/project-workspaces-installation", () => ({
  bindProjectReconciler: () => ({ run: state.projectRun }),
}));
vi.mock("@architecture/node-runtime", () => ({
  startBackgroundPolling: state.poll,
}));
vi.mock("./progress.js", () => ({
  collectProgress: state.progress,
}));

import type { WorkerConfig } from "./config.js";
import { startWorker } from "./worker.js";

const config: WorkerConfig = {
  database: {
    host: "postgres",
    port: 5432,
    database: "fixture",
    user: "worker",
    password: "db-sentinel",
  },
  smtp: {
    host: "mailpit",
    port: 1025,
    user: "fixture",
    password: "smtp-sentinel",
    from: "fixture@example.test",
  },
  channels: ["email"],
};

beforeEach(() => {
  state.schedules.length = 0;
  state.db.$pickTables.mockReturnValue(state.db);
  state.open.mockReturnValue(state.db);
  state.verify.mockResolvedValue(undefined);
  state.db.destroy.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([false, true])(
  "reports exactly the configured loop set (projects=%s)",
  async (enabled) => {
    vi.stubEnv("NOLIA_PROJECT_QUALIFICATION", enabled ? "1" : "0");
    const logger = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(OutboxWorker.prototype, "drain").mockResolvedValue(0);
    vi.spyOn(
      KyselyAuditRepositoryAdapter.prototype,
      "purgeExpired",
    ).mockResolvedValue(0);
    vi.spyOn(
      KyselyNotificationRepositoryAdapter.prototype,
      "recoverStaleDeliveries",
    ).mockResolvedValue(undefined);
    vi.spyOn(
      KyselyNotificationRepositoryAdapter.prototype,
      "claimDelivery",
    ).mockResolvedValue(null);
    const worker = await startWorker(config, new AbortController().signal);
    try {
      const heartbeat = state.schedules.find(
        (x) => x.interval === 30_000 && x.immediate,
      );
      for (const poll of state.schedules.filter(
        (x) => (x.interval ?? 0) < 30_000 || x.interval === 3_600_000,
      )) {
        await poll.work();
      }
      await heartbeat?.work();
      const record = logger.mock.calls
        .map(([line]) => JSON.parse(String(line)))
        .find((r) => r.event === "worker.heartbeat");
      expect(Object.keys(record.loops).sort()).toEqual(
        enabled
          ? ["audit", "notifications", "outbox", "projects"]
          : ["audit", "notifications", "outbox"],
      );
      for (const name of Object.keys(record.loops)) {
        expect(record.loops[name]).toMatchObject({
          lastCompletedAt: expect.any(Number),
          consecutiveFailures: 0,
        });
      }
      expect(state.projectRun).toHaveBeenCalledTimes(enabled ? 1 : 0);
    } finally {
      await worker.close();
    }
  },
);

it("checks PostgreSQL before creating pollers and closes the connection on failure", async () => {
  const failure = new Error("synthetic prerequisite failure");
  state.verify.mockRejectedValueOnce(failure);
  await expect(startWorker(config, new AbortController().signal)).rejects.toBe(
    failure,
  );
  expect(state.open).toHaveBeenCalledWith(
    expect.objectContaining({
      max: 4,
      connectionTimeoutMillis: 5_000,
      options: "-c statement_timeout=30000 -c lock_timeout=5000",
    }),
  );
  expect(state.verify).toHaveBeenCalledExactlyOnceWith(
    state.db,
    "worker",
    "worker",
  );
  expect(state.poll).not.toHaveBeenCalled();
  expect(state.db.destroy).toHaveBeenCalledOnce();
});

it("does not schedule work when stop arrived during preflight", async () => {
  const stopping = new AbortController();
  state.verify.mockImplementationOnce(async () => stopping.abort());
  const worker = await startWorker(config, stopping.signal);
  await Promise.all([worker.close(), worker.close()]);
  expect(state.poll).not.toHaveBeenCalled();
  expect(state.db.destroy).toHaveBeenCalledOnce();
});

it("stops a partially created poll set and closes its pool", async () => {
  const stop = vi.fn(async () => undefined);
  state.poll.mockImplementationOnce(() => stop);
  const failure = new Error("scheduler creation failed");
  state.poll.mockImplementationOnce(() => {
    throw failure;
  });
  await expect(startWorker(config, new AbortController().signal)).rejects.toBe(
    failure,
  );
  expect(state.db.destroy).toHaveBeenCalledOnce();
});

it("distinguishes poll completion and failed progress, warns on aged work, and stops before cleanup", async () => {
  const logger = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const failure = new Error("dispatch-secret-sentinel");
  const drain = vi
    .spyOn(OutboxWorker.prototype, "drain")
    .mockRejectedValueOnce(failure)
    .mockResolvedValue(0);
  const purge = vi
    .spyOn(KyselyAuditRepositoryAdapter.prototype, "purgeExpired")
    .mockResolvedValue(2);
  vi.spyOn(
    KyselyNotificationRepositoryAdapter.prototype,
    "recoverStaleDeliveries",
  ).mockResolvedValue(undefined);
  vi.spyOn(
    KyselyNotificationRepositoryAdapter.prototype,
    "claimDelivery",
  ).mockResolvedValue(null);
  const progress = {
    outbox: {
      due: 2,
      deadLetters: 0,
      oldestRetriedSeconds: 301,
    },
    notifications: { due: 1, deadLetters: 0, expiredClaims: 1 },
  };
  const pending = Promise.withResolvers<typeof progress>();
  state.progress
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({
      ...progress,
      outbox: { ...progress.outbox, deadLetters: 1 },
    })
    .mockRejectedValueOnce(new Error("diagnostic-secret-sentinel"));
  const stopping = new AbortController();
  const worker = await startWorker(config, stopping.signal);
  const [outbox, notifications, audit, heartbeat, diagnostic] = state.schedules;
  if (!outbox || !notifications || !audit || !heartbeat || !diagnostic) {
    throw new Error("Missing required poller");
  }
  expect(state.schedules.map(({ interval }) => interval)).toEqual([
    1_000, 1_000, 3_600_000, 30_000, 30_000,
  ]);
  expect(audit.immediate).toBe(true);
  expect(heartbeat.immediate).toBe(true);
  await expect(outbox.work()).rejects.toBe(failure);
  outbox.onError(failure);
  await notifications.work();
  await audit.work();
  const collecting = diagnostic.work();
  await heartbeat.work();
  expect(
    logger.mock.calls.some(([line]) =>
      String(line).includes('"event":"worker.heartbeat"'),
    ),
  ).toBe(true);
  expect(
    logger.mock.calls.some(([line]) =>
      String(line).includes('"event":"worker.progress"'),
    ),
  ).toBe(false);
  pending.resolve(progress);
  await collecting;
  await outbox.work();
  await diagnostic.work();
  await expect(diagnostic.work()).rejects.toThrow("diagnostic-secret-sentinel");
  diagnostic.onError(failure);
  stopping.abort();
  await outbox.work();
  await heartbeat.work();
  await diagnostic.work();
  await Promise.all([worker.close(), worker.close()]);
  expect(drain).toHaveBeenCalledTimes(2);
  expect(purge).toHaveBeenCalledOnce();
  expect(state.progress).toHaveBeenCalledTimes(3);
  for (const { stop } of state.schedules) {
    expect(stop).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledBefore(state.db.destroy);
  }
  expect(state.db.destroy).toHaveBeenCalledOnce();
  const log = logger.mock.calls.map(
    ([line]) => JSON.parse(String(line)) as unknown,
  );
  expect(log).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        event: "worker.poll_failed",
        loop: "outbox",
        consecutiveFailures: 1,
      }),
      expect.objectContaining({
        event: "worker.heartbeat",
        loops: expect.objectContaining({
          outbox: expect.objectContaining({
            lastCompletedAt: expect.any(Number),
            consecutiveFailures: 1,
          }),
        }),
      }),
      expect.objectContaining({
        event: "worker.audit.purge_succeeded",
        deleted: 2,
      }),
      { event: "worker.queue_attention", loop: "outbox" },
      { event: "worker.queue_attention", loop: "notifications" },
      { event: "worker.dead_letters_increased", increase: 1 },
      { event: "worker.progress_failed" },
    ]),
  );
  expect(JSON.stringify(log)).not.toContain("-sentinel");
});
