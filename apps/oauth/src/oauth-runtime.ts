import { AcceptAuditEntryUseCase } from "@architecture/audit/application";
import { Sha256AuditPseudonymizerAdapter } from "@architecture/audit-sha256";
import { IamAuditSecurityEventRecorder } from "@architecture/iam-audit-bridge";
import {
  type IamDatabase,
  KyselyDelegatedAuthorizationAdapter,
  KyselyPublishedConfigurationReader,
} from "@architecture/iam-persistence-kysely";
import { RedisSessionReader } from "@architecture/iam-session-redis";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import { startBackgroundPolling } from "@architecture/node-runtime";
import {
  createPostgresDatabase,
  verifyRuntimeDatabase,
} from "@architecture/postgres-runtime";
import { Redis } from "ioredis";
import type { Kysely } from "kysely";

import {
  createOAuthProvider,
  type OAuthProvider,
} from "./adapters/oauth-provider.js";
import type { OAuthRuntimeConfig } from "./config/oauth.config.js";

export interface OAuthRuntime {
  readonly issuer:
    | {
        readonly provider: OAuthProvider;
        readonly audit: IamAuditSecurityEventRecorder;
      }
    | undefined;

  stopMaintenance(): void;
  close(): Promise<void>;
}

export async function createOAuthRuntime(
  config: OAuthRuntimeConfig,
): Promise<OAuthRuntime> {
  const db = createPostgresDatabase({
    ...config.database,
    max: 4,
    connectionTimeoutMillis: 5_000,
    options: "-c statement_timeout=2000 -c lock_timeout=500",
  });
  let sessionClient: Redis | undefined;
  let stopPolling: (() => Promise<void>) | undefined;
  let stopped: Promise<void> | undefined;
  let closing: Promise<void> | undefined;

  function stopMaintenance() {
    stopped ??= stopPolling?.() ?? Promise.resolve();
    void stopped.catch(() => undefined);
  }

  function close() {
    closing ??= (async () => {
      stopMaintenance();
      try {
        await stopped;
      } finally {
        try {
          sessionClient?.disconnect();
        } finally {
          await db.destroy();
        }
      }
    })();
    return closing;
  }

  try {
    await verifyRuntimeDatabase(db, "oauth", config.database.user);
    if (!config.issuer) {
      return { issuer: undefined, stopMaintenance, close };
    }
    sessionClient = new Redis({
      ...config.issuer.redis,
      connectTimeout: 2_000,
      commandTimeout: 2_000,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
    });
    let sessionStoreFailed = false;
    sessionClient.on("error", () => {
      if (!sessionStoreFailed) {
        sessionStoreFailed = true;
        console.warn("OAuth session store connection failed");
      }
    });
    sessionClient.on("ready", () => {
      if (sessionStoreFailed) {
        sessionStoreFailed = false;
        console.info("OAuth session store connection recovered");
      }
    });

    const iamDb = db.$pickTables<keyof IamDatabase>();
    const outbox = new KyselyOutboxWriterAdapter(
      db.$pickTables<keyof MessagingDatabase>(),
    );
    const acceptance = new AcceptAuditEntryUseCase(
      outbox,
      new Sha256AuditPseudonymizerAdapter(),
    );
    const audit = new IamAuditSecurityEventRecorder(
      new KyselyPublishedConfigurationReader(iamDb),
      acceptance,
    );
    const createOutbox = (transaction: Kysely<IamDatabase>) =>
      new KyselyOutboxWriterAdapter(
        transaction
          .$extendTables<{
            messaging_outbox: MessagingDatabase["messaging_outbox"];
          }>()
          .$pickTables<keyof MessagingDatabase>(),
      );
    const provider = createOAuthProvider(
      config.issuer.options,
      new KyselyDelegatedAuthorizationAdapter(iamDb, createOutbox),
      new RedisSessionReader(sessionClient),
      config.resources,
    );
    stopPolling = startBackgroundPolling(
      provider.purgeExpired,
      () => console.error("OAuth protocol retention poll failed"),
      60_000,
    );
    return { issuer: { provider, audit }, stopMaintenance, close };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "OAuth initialization and cleanup failed",
      );
    }
    throw error;
  }
}
