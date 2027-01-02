import {
  AuditAcceptanceEventHandler,
  AuditIntegrationEventHandler,
  createAuditEventConsumer,
  createAuditRetention,
} from "@architecture/audit/application";
import {
  type AuditDatabase,
  KyselyAuditRepositoryAdapter,
} from "@architecture/audit-persistence-kysely";
import { Sha256AuditPseudonymizerAdapter } from "@architecture/audit-sha256";
import {
  type IamDatabase,
  KyselyAccountRecipientReader,
  KyselyDeliveryEligibilityReader,
  KyselyPublishedConfigurationReader,
} from "@architecture/iam-persistence-kysely";
import { OutboxWorker } from "@architecture/messaging/application";
import {
  KyselyOutboxRepositoryAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import { startBackgroundPolling } from "@architecture/node-runtime";
import { createAsynchronousNotifications } from "@architecture/notifications/application";
import {
  KyselyNotificationPreferenceRepositoryAdapter,
  KyselyNotificationRepositoryAdapter,
  type NotificationDatabase,
} from "@architecture/notifications-persistence-kysely";
import {
  createPostgresDatabase,
  verifyRuntimeDatabase,
} from "@architecture/postgres-runtime";
import {
  bindProjectReader,
  bindProjectReconciler,
  serveRepositoryReads,
} from "@nolia/project-workspaces-installation";

import type { WorkerConfig } from "./config.js";
import { IamNotificationRecipientDirectoryAdapter } from "./iam-notification-recipient-directory.adapter.js";
import { notificationProviders } from "./notification-providers.js";
import { collectProgress } from "./progress.js";
import { createWorkerRouter } from "./worker-router.js";

type ProcessingLoop = "outbox" | "notifications" | "audit" | "projects";
interface LoopHealth {
  active: boolean;
  lastCompletedAt: number | null;
  consecutiveFailures: number;
}

function health(): LoopHealth {
  return { active: false, lastCompletedAt: null, consecutiveFailures: 0 };
}

export function workerDiagnostic(event: string, details: object = {}) {
  console.log(JSON.stringify({ event, ...details }));
}

export async function startWorker(config: WorkerConfig, stopping: AbortSignal) {
  const deliveries = notificationProviders(config);
  const db = createPostgresDatabase({
    ...config.database,
    max: 4,
    connectionTimeoutMillis: 5_000,
    options: "-c statement_timeout=30000 -c lock_timeout=5000",
  });
  const schedulers: (() => Promise<void>)[] = [];
  let closing: Promise<void> | undefined;
  function close() {
    closing ??= (async () => {
      const completed = await Promise.allSettled(
        schedulers.map((stop) => stop()),
      );
      await db.destroy();
      if (completed.some((result) => result.status === "rejected")) {
        throw new Error("Worker poll cleanup failed");
      }
    })();
    return closing;
  }
  try {
    await verifyRuntimeDatabase(db, "worker", config.database.user);
    if (stopping.aborted) {
      return { close };
    }
    const iamDb = db.$pickTables<keyof IamDatabase>();
    const configuration = new KyselyPublishedConfigurationReader(iamDb);
    const auditRepository = new KyselyAuditRepositoryAdapter(
      db.$pickTables<keyof AuditDatabase>(),
    );
    const auditEvents = createAuditEventConsumer(
      auditRepository,
      new Sha256AuditPseudonymizerAdapter(),
    );
    const auditRetention = createAuditRetention(auditRepository);
    const notificationDb = db.$pickTables<keyof NotificationDatabase>();
    const notifications = createAsynchronousNotifications({
      notificationRepository: new KyselyNotificationRepositoryAdapter(
        notificationDb,
      ),
      preferenceRepository: new KyselyNotificationPreferenceRepositoryAdapter(
        notificationDb,
      ),
      recipientDirectory: new IamNotificationRecipientDirectoryAdapter(
        new KyselyAccountRecipientReader(iamDb),
        new KyselyDeliveryEligibilityReader(iamDb),
      ),
      deliveries,
    });
    const router = createWorkerRouter({
      acceptance: new AuditAcceptanceEventHandler(auditEvents),
      audit: new AuditIntegrationEventHandler(auditEvents, {
        getRetentionDays: async () =>
          (await configuration.readPublished()).values.audit.retentionDays,
      }),
      notifications: notifications.integrationEventHandler,
    });
    const outbox = new OutboxWorker(
      new KyselyOutboxRepositoryAdapter(
        db.$pickTables<keyof MessagingDatabase>(),
      ),
      router,
      {
        error: (details, message) => {
          if (message === "Outbox dispatch failed") {
            workerDiagnostic("worker.outbox.dispatch_failed");
            if (details.settled) {
              workerDiagnostic("worker.attempt_failed", { loop: "outbox" });
            }
          } else {
            workerDiagnostic("worker.outbox.ownership_lost");
          }
        },
      },
    );
    const startedAt = Date.now();
    const loops = {
      outbox: health(),
      notifications: health(),
      audit: health(),
      ...(process.env["NOLIA_PROJECT_QUALIFICATION"] === "1"
        ? { projects: health() }
        : {}),
    };
    let lastAuditSuccess: number | null = null;
    let previousDeadLetters: number | undefined;

    function poll(
      name: ProcessingLoop,
      work: () => Promise<unknown>,
      intervalMs: number,
      immediate = false,
    ) {
      const state = loops[name];
      if (!state) {
        throw new Error("Unconfigured Worker loop");
      }
      schedulers.push(
        startBackgroundPolling(
          async () => {
            if (stopping.aborted) {
              return;
            }
            state.active = true;
            try {
              await work();
              state.consecutiveFailures = 0;
            } finally {
              state.active = false;
              state.lastCompletedAt = Date.now();
            }
          },
          () => {
            state.consecutiveFailures += 1;
            workerDiagnostic("worker.poll_failed", {
              loop: name,
              consecutiveFailures: state.consecutiveFailures,
            });
          },
          intervalMs,
          immediate,
        ),
      );
    }

    if (process.env["NOLIA_PROJECT_QUALIFICATION"] === "1") {
      if (process.env["NOLIA_PROJECT_READER"] === "1") {
        schedulers.push(await serveRepositoryReads(bindProjectReader(db)));
      }
      const reconciler = bindProjectReconciler(db);
      poll("projects", () => reconciler.run(), 2_000, true);
    }
    poll("outbox", () => outbox.drain(50, stopping), 1_000);
    poll(
      "notifications",
      async () => {
        const result = await notifications.deliverPending.execute({
          signal: stopping,
          onFailedAttempt: () =>
            workerDiagnostic("worker.attempt_failed", {
              loop: "notifications",
            }),
        });
        if (!result.success) {
          throw new Error("Notification delivery poll rejected");
        }
      },
      1_000,
    );
    poll(
      "audit",
      async () => {
        const deleted = await auditRetention.purge();
        lastAuditSuccess = Date.now();
        workerDiagnostic("worker.audit.purge_succeeded", { deleted });
      },
      3_600_000,
      true,
    );

    schedulers.push(
      startBackgroundPolling(
        async () => {
          if (stopping.aborted) {
            return;
          }
          workerDiagnostic("worker.heartbeat", { loops, lastAuditSuccess });
          const now = Date.now();
          if (now - (lastAuditSuccess ?? startedAt) >= 7_200_000) {
            workerDiagnostic("worker.audit.purge_overdue");
          }
        },
        () => workerDiagnostic("worker.heartbeat_failed"),
        30_000,
        true,
      ),
      startBackgroundPolling(
        async () => {
          if (stopping.aborted) {
            return;
          }
          const queues = await collectProgress(db, stopping);
          if (!queues || stopping.aborted) {
            return;
          }
          workerDiagnostic("worker.progress", queues);
          const now = Date.now();
          const deadLetters =
            queues.outbox.deadLetters + queues.notifications.deadLetters;
          if (
            previousDeadLetters !== undefined &&
            deadLetters > previousDeadLetters
          ) {
            workerDiagnostic("worker.dead_letters_increased", {
              increase: deadLetters - previousDeadLetters,
            });
          }
          previousDeadLetters = deadLetters;
          for (const name of ["outbox", "notifications"] as const) {
            const queue = queues[name];
            if (
              queue.expiredClaims > 0 ||
              (queue.oldestActionableSeconds ?? 0) > 300 ||
              (queue.oldestRetriedSeconds ?? 0) > 300 ||
              (queue.due > 0 &&
                now - (loops[name].lastCompletedAt ?? startedAt) > 300_000)
            ) {
              workerDiagnostic("worker.queue_attention", { loop: name });
            }
          }
        },
        () => workerDiagnostic("worker.progress_failed"),
        30_000,
      ),
    );
    workerDiagnostic("worker.started", {
      channels: deliveries.map(({ channel }) => channel),
    });
    return { close };
  } catch (error) {
    await close();
    throw error;
  }
}
