import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import { AUDIT_ACCEPTANCE_TOPIC } from "@architecture/audit/application";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import {
  NotificationEntity,
  NotificationSeverityValueObject,
} from "@architecture/notifications/domain";
import {
  KyselyNotificationRepositoryAdapter,
  type NotificationDatabase,
} from "@architecture/notifications-persistence-kysely";
import { createPostgresDatabase } from "@architecture/postgres-runtime";
import { prepareDatabase } from "@architecture/postgres-runtime/preparation";
import { sql } from "kysely";
import { expect, it, vi } from "vitest";

import { collectProgress } from "./progress.js";

const integrationUrl = process.env["IAM_INTEGRATION_DATABASE_URL"];

function launchWorker(env: NodeJS.ProcessEnv) {
  const entry = fileURLToPath(new URL("../dist/main.js", import.meta.url));
  const child = spawn(process.execPath, [entry], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    output += String(chunk);
  });

  return {
    child,
    output: () => output,
    started: async () => {
      await vi.waitFor(
        () => {
          expect(output).toContain("worker.started");
          expect(output).toContain("worker.audit.purge_succeeded");
        },
        { timeout: 8_000 },
      );
    },
    stop: async (signal: NodeJS.Signals = "SIGKILL") => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(signal);
      }
      return closed;
    },
  };
}

async function withPreparedDatabase(
  run: (fixture: {
    owner: ReturnType<typeof createPostgresDatabase>;
    api: ReturnType<typeof createPostgresDatabase>;
    worker: ReturnType<typeof createPostgresDatabase>;
    env: NodeJS.ProcessEnv;
  }) => Promise<void>,
) {
  const url = new URL(integrationUrl ?? "");
  if (!url.pathname.startsWith("/iam_refactor_test")) {
    throw new Error("Expected disposable integration database");
  }
  const suffix = randomUUID().replaceAll("-", "");
  const database = `iam_refactor_test_exec_${suffix}`;
  const apiLogin = { user: `api_${suffix}`, password: randomUUID() };
  const workerLogin = { user: `worker_${suffix}`, password: randomUUID() };
  const oauthLogin = { user: `oauth_${suffix}`, password: randomUUID() };
  const gatewayLogin = {
    user: `mcp_gateway_${suffix}`,
    password: randomUUID(),
  };
  const admin = createPostgresDatabase({ connectionString: url.href });
  const testUrl = new URL(url);
  testUrl.pathname = "/" + database;
  const owner = createPostgresDatabase({
    connectionString: testUrl.href,
    max: 1,
  });
  const connection = {
    host: url.hostname,
    port: Number(url.port),
    database,
    max: 1,
  };
  const api = createPostgresDatabase({ ...connection, ...apiLogin });
  const worker = createPostgresDatabase({ ...connection, ...workerLogin });
  const env = {
    SYSTEMROOT: process.env["SYSTEMROOT"],
    WORKER_DATABASE_HOST: testUrl.hostname,
    WORKER_DATABASE_PORT: testUrl.port,
    WORKER_DATABASE_NAME: database,
    WORKER_DATABASE_USER: workerLogin.user,
    WORKER_DATABASE_PASSWORD: workerLogin.password,
    WORKER_SMTP_HOST: "127.0.0.1",
    WORKER_SMTP_PORT: "1",
    WORKER_SMTP_USERNAME: "smtp-fixture",
    WORKER_SMTP_PASSWORD: "smtp-sentinel",
    WORKER_SMTP_FROM_ADDRESS: "fixture@example.test",
    WORKER_NOTIFICATION_CHANNELS: "email",
  };
  try {
    await sql`create database ${sql.id(database)}`.execute(admin);
    await prepareDatabase(owner, {
      api: apiLogin,
      worker: workerLogin,
      oauth: oauthLogin,
      mcpGateway: gatewayLogin,
    });
    await run({ owner, api, worker, env });
  } finally {
    await Promise.all([api.destroy(), worker.destroy(), owner.destroy()]);
    try {
      await sql`drop database if exists ${sql.id(database)}`.execute(admin);
      await sql`drop role if exists ${sql.id(workerLogin.user)}, ${sql.id(apiLogin.user)}, ${sql.id(oauthLogin.user)}, ${sql.id(gatewayLogin.user)}`.execute(
        admin,
      );
    } finally {
      await admin.destroy();
    }
  }
}

function acceptedFact(eventId: string) {
  return {
    eventId,
    topic: AUDIT_ACCEPTANCE_TOPIC,
    version: 1,
    aggregateId: eventId,
    occurredAt: new Date(),
    context: { actorType: "system" },
    payload: {
      type: "fixture.independent",
      result: "success",
      metadata: { safe: "payload-sentinel" },
      retentionDays: 30,
    },
  };
}

it.skipIf(!integrationUrl)(
  "processes durable entries with the API and Redis outside its configuration",
  async () => {
    await withPreparedDatabase(async ({ owner, api, worker, env }) => {
      const eventId = randomUUID();
      const oldPending = randomUUID();
      const recentRetry = randomUUID();
      const outbox = new KyselyOutboxWriterAdapter(
        api.$pickTables<keyof MessagingDatabase>(),
      );
      await owner.transaction().execute(async (trx) => {
        // Keep both fixture rows outside the runnable queue during collection.
        const writer = new KyselyOutboxWriterAdapter(
          trx.$pickTables<keyof MessagingDatabase>(),
        );
        await writer.append([
          acceptedFact(oldPending),
          acceptedFact(recentRetry),
        ]);
        const deferredUntil = new Date(Date.now() + 3_600_000);
        await trx
          .updateTable("messaging_outbox")
          .set({
            available_at: deferredUntil,
            occurred_at: new Date(Date.now() - 3_600_000),
          })
          .where("id", "=", oldPending)
          .execute();
        await trx
          .updateTable("messaging_outbox")
          .set({ available_at: deferredUntil, status: "failed", attempts: 1 })
          .where("id", "=", recentRetry)
          .execute();
      });
      await outbox.append([acceptedFact(eventId)]);
      const processFixture = launchWorker(env);
      try {
        await processFixture.started();
        await vi.waitFor(
          async () => {
            const settled = await owner
              .selectFrom("messaging_outbox")
              .select("status")
              .where("id", "=", eventId)
              .executeTakeFirstOrThrow();
            expect(settled.status).toBe("published");
          },
          { timeout: 8_000 },
        );
        expect(
          await owner
            .selectFrom("audit_events")
            .select("type")
            .where("id", "=", eventId)
            .executeTakeFirstOrThrow(),
        ).toEqual({ type: "fixture.independent" });
        expect(processFixture.child.exitCode).toBeNull();
        const progress = await collectProgress(
          worker,
          new AbortController().signal,
        );
        expect(progress).toMatchObject({
          outbox: {
            succeeded: 1,
            due: 0,
            future: 2,
            awaitingRetry: 1,
            recordedAttempts: 2,
          },
          notifications: { succeeded: 0, due: 0 },
        });
        expect(progress?.outbox.oldestOutstandingSeconds).toBeGreaterThan(300);
        expect(progress?.outbox.oldestRetriedSeconds).toBeLessThan(300);
        expect(JSON.stringify(progress)).not.toContain("payload-sentinel");
        if (process.platform !== "win32") {
          expect(await processFixture.stop("SIGTERM")).toEqual([0, null]);
          expect(processFixture.output()).toContain("worker.stopped");
        }
        expect(processFixture.output()).not.toContain("payload-sentinel");
        expect(processFixture.output()).not.toContain("smtp-sentinel");
      } finally {
        await processFixture.stop();
      }
    });
  },
  30_000,
);

it.skipIf(!integrationUrl)(
  "settles concurrent work and recovers a crashed provider handoff without losing acknowledgement",
  async () => {
    await withPreparedDatabase(async ({ owner, api, worker, env }) => {
      let calls = 0;
      const provider = createServer((request, response) => {
        request.resume();
        calls += 1;
        if (calls > 1) {
          response.writeHead(204).end();
        }
      });
      provider.listen(0, "127.0.0.1");
      await once(provider, "listening");
      const address = provider.address();
      if (!address || typeof address === "string") {
        provider.close();
        throw new Error("Missing synthetic provider port");
      }
      const settings = {
        ...env,
        WORKER_NOTIFICATION_CHANNELS: "email,slack",
        WORKER_SLACK_WEBHOOK_URL:
          "http://127.0.0.1:" + address.port + "/provider-sentinel",
      };
      const processes: ReturnType<typeof launchWorker>[] = [];
      function start() {
        const fixture = launchWorker(settings);
        processes.push(fixture);
        return fixture;
      }
      try {
        const recipient = randomUUID();
        const now = new Date();
        await owner
          .insertInto("iam_users")
          .values({
            id: recipient,
            role: "admin",
            status: "active",
            session_version: 1,
            created_at: now,
            updated_at: now,
          })
          .execute();
        const notifications = new KyselyNotificationRepositoryAdapter(
          worker.$pickTables<keyof NotificationDatabase>(),
        );
        const inbox = new KyselyNotificationRepositoryAdapter(
          api.$pickTables<keyof NotificationDatabase>(),
        );
        const severity = NotificationSeverityValueObject.create("warning");
        if (!severity.success) {
          throw new Error("Missing severity fixture");
        }
        const severityValue = severity.value;
        async function seed() {
          const source = randomUUID();
          const notification = NotificationEntity.create(
            {
              recipientId: recipient,
              sourceEventId: source,
              type: "iam.session-started",
              severity: severityValue,
              title: "title-sentinel",
              message: "body-sentinel",
              deliveries: [
                {
                  channel: "slack",
                  destination: "security",
                  audience: "administrator",
                },
              ],
            },
            now,
          );
          await notifications.createForEvent(source, [notification]);
          return notification.identifier.value;
        }
        const delivery = (id: string) =>
          owner
            .selectFrom("notification_deliveries")
            .select([
              "status",
              "attempts",
              "claim_token",
              "last_error",
              "last_provider_outcome",
            ])
            .where("notification_id", "=", id)
            .executeTakeFirstOrThrow();
        const firstId = await seed();
        const first = start();
        await first.started();
        await vi.waitFor(() => expect(calls).toBe(1), { timeout: 8_000 });
        const firstClaim = await delivery(firstId);
        expect(firstClaim).toMatchObject({
          status: "processing",
          attempts: 1,
          claim_token: expect.any(String),
        });
        expect(await inbox.markReadForRecipient(firstId, recipient)).toBe(true);
        const acknowledgedAt = (
          await owner
            .selectFrom("notifications")
            .select("read_at")
            .where("id", "=", firstId)
            .executeTakeFirstOrThrow()
        ).read_at;

        const second = start();
        await second.started();
        const secondId = await seed();
        const eventIds = Array.from({ length: 24 }, () => randomUUID());
        await new KyselyOutboxWriterAdapter(
          api.$pickTables<keyof MessagingDatabase>(),
        ).append(eventIds.map(acceptedFact));
        await vi.waitFor(
          async () => {
            expect(await delivery(secondId)).toMatchObject({
              status: "sent",
              attempts: 1,
            });
            const settled = await owner
              .selectFrom("audit_events")
              .select("id")
              .where("id", "in", eventIds)
              .execute();
            expect(settled).toHaveLength(eventIds.length);
          },
          { timeout: 8_000 },
        );
        expect(await delivery(firstId)).toEqual(firstClaim);
        expect(calls).toBe(2);

        await first.stop("SIGKILL");
        // Advance the persisted lease timestamp instead of waiting five minutes.
        await owner
          .updateTable("notification_deliveries")
          .set({ claimed_at: new Date(Date.now() - 6 * 60_000) })
          .where("notification_id", "=", firstId)
          .execute();
        await vi.waitFor(
          async () => {
            expect(await delivery(firstId)).toMatchObject({
              status: "failed",
              attempts: 1,
              claim_token: null,
              last_provider_outcome: "unknown",
            });
          },
          { timeout: 8_000 },
        );
        await owner
          .updateTable("notification_deliveries")
          .set({ available_at: new Date(0) })
          .where("notification_id", "=", firstId)
          .execute();
        await vi.waitFor(
          async () => {
            expect(await delivery(firstId)).toMatchObject({
              status: "sent",
              attempts: 2,
              claim_token: null,
            });
          },
          { timeout: 8_000 },
        );
        expect(calls).toBe(3);
        expect(
          (
            await owner
              .selectFrom("notifications")
              .select("read_at")
              .where("id", "=", firstId)
              .executeTakeFirstOrThrow()
          ).read_at,
        ).toEqual(acknowledgedAt);
        expect(
          (
            await owner
              .selectFrom("messaging_outbox")
              .select("status")
              .where("id", "in", eventIds)
              .execute()
          ).map((row) => row.status),
        ).toEqual(eventIds.map(() => "published"));

        await owner.transaction().execute(async (transaction) => {
          await sql`lock table messaging_outbox in access exclusive mode`.execute(
            transaction,
          );
          await vi.waitFor(
            () =>
              expect(second.output()).toContain(
                '"event":"worker.poll_failed","loop":"outbox"',
              ),
            { timeout: 8_000 },
          );
        });
        const afterLock = randomUUID();
        await new KyselyOutboxWriterAdapter(
          api.$pickTables<keyof MessagingDatabase>(),
        ).append([acceptedFact(afterLock)]);
        await vi.waitFor(
          async () => {
            const row = await owner
              .selectFrom("messaging_outbox")
              .select("status")
              .where("id", "=", afterLock)
              .executeTakeFirstOrThrow();
            expect(row.status).toBe("published");
          },
          { timeout: 8_000 },
        );
        for (const process of processes) {
          expect(process.output()).not.toMatch(
            /(?:title|body|provider|payload|smtp)-sentinel/,
          );
        }
      } finally {
        await Promise.all(processes.map((process) => process.stop()));
        provider.closeAllConnections();
        await new Promise<void>((resolve, reject) => {
          provider.close((error) => (error ? reject(error) : resolve()));
        });
      }
    });
  },
  45_000,
);
