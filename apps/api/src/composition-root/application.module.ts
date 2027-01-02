// @file apps/api/src/composition-root/application.module.ts

import {
  AcceptAuditEntryUseCase,
  type AuditQueriesApplication,
  type AuditRetention,
  createAuditAccountExporter,
  createAuditQueries,
  createAuditRetention,
} from "@architecture/audit/application";
import {
  type AuditDatabase,
  KyselyAuditRepositoryAdapter,
} from "@architecture/audit-persistence-kysely";
import { Sha256AuditPseudonymizerAdapter } from "@architecture/audit-sha256";
import type {
  IamApplication,
  PublishedConfigurationReader,
  SecurityEventRecorder,
} from "@architecture/iam/application";
import type { ProtectedResource } from "@architecture/iam/domain";
import { NodemailerEmailSenderAdapter } from "@architecture/iam-email-nodemailer";
import {
  type IamDatabase,
  KyselyUserAdapter,
} from "@architecture/iam-persistence-kysely";
import { KyselyPublishedConfigurationReader } from "@architecture/iam-persistence-kysely";
import { parseOAuthIssuer } from "@architecture/iam-persistence-kysely/oauth-credentials";
import {
  createMcpResource,
  mcpPath,
  parseMcpConfig,
} from "@architecture/mcp-resource";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import {
  createInteractiveNotifications,
  type InteractiveNotificationsApplication,
} from "@architecture/notifications/application";
import {
  KyselyNotificationPreferenceRepositoryAdapter,
  KyselyNotificationRepositoryAdapter,
  type NotificationDatabase,
} from "@architecture/notifications-persistence-kysely";
import { verifyRuntimeDatabase } from "@architecture/postgres-runtime";
import { PrivateProjects } from "@nolia/project-workspaces";
import {
  PostgresProjects,
  RepositoryReaderClient,
} from "@nolia/project-workspaces-installation";

import { IamAuditAccessAdapter } from "#adapters/audit/iam-audit-access.adapter";
import { bindManagedDecision } from "#composition-root/managed-analysis.module";
import { loadConfig } from "#config/app.config";
import type { ManagedDecision } from "#features/managed-analysis/decision";

import { bindPrivateProfiles } from "./agent-profiles.module.js";
import { createDatabase } from "./database.module.js";
import { buildIamModule } from "./iam.module.js";
import { createRedis } from "./redis.module.js";

export interface ApplicationModule {
  readonly projects?: PrivateProjects | undefined;
  readonly projectReader?: RepositoryReaderClient | undefined;
  readonly profiles: ReturnType<typeof bindPrivateProfiles>;
  readonly iam: IamApplication;
  readonly securityEvents: SecurityEventRecorder;
  readonly configuration: PublishedConfigurationReader;
  readonly audit: AuditRetention;
  readonly auditQueries: AuditQueriesApplication;
  readonly notifications: InteractiveNotificationsApplication;
  readonly managedAnalysis?: ManagedDecision | undefined;
  readonly webOrigin: string;

  dispose(): Promise<void>;
}

export async function buildApplicationModule(
  delegatedResources: readonly ProtectedResource[] = [],
): Promise<ApplicationModule> {
  const config = loadConfig();
  const webOrigin = new URL(process.env["WEB_ORIGIN"] ?? config.smtp.verifyUrl)
    .origin;
  const issuer = parseOAuthIssuer(process.env["DELEGATED_OAUTH_ISSUER"]);
  const mcp = parseMcpConfig(process.env["MCP_CONFIG"]);
  if (mcp && (!issuer || mcp.resource !== issuer + mcpPath)) {
    throw new Error("Invalid MCP configuration");
  }
  const mcpResource = mcp && createMcpResource(mcp.resource);
  if (
    mcpResource &&
    delegatedResources.some(
      ({ id, uri }) => id === mcpResource.id || uri === mcpResource.uri,
    )
  ) {
    throw new Error("Invalid MCP configuration");
  }

  const db = createDatabase(config.database);
  let disconnectRedis: (() => void) | undefined;
  try {
    await verifyRuntimeDatabase(db, "api", config.database.user);
    const redis = createRedis(config.redis);
    disconnectRedis = () => redis.disconnect();
    const email = new NodemailerEmailSenderAdapter(
      config.smtp.host,
      config.smtp.port,
      config.smtp.username,
      config.smtp.password,
      config.smtp.from,
      config.smtp.verifyUrl,
    );
    const messagingDb = db.$pickTables<keyof MessagingDatabase>();
    const auditDb = db.$pickTables<keyof AuditDatabase>();
    const notificationDb = db.$pickTables<keyof NotificationDatabase>();
    const iamDb = db.$pickTables<keyof IamDatabase>();
    const outbox = new KyselyOutboxWriterAdapter(messagingDb);
    const pseudonymizer = new Sha256AuditPseudonymizerAdapter();
    const acceptance = new AcceptAuditEntryUseCase(outbox, pseudonymizer);
    const auditRepository = new KyselyAuditRepositoryAdapter(auditDb);
    const audit = createAuditRetention(auditRepository);
    const profiles = bindPrivateProfiles(db);
    const iamModule = buildIamModule(
      db,
      redis,
      email,
      outbox,
      createAuditAccountExporter(auditRepository),
      acceptance,
      {
        profiles: { exportFor: (user) => profiles.list(user) },
        encryptionKey: config.security.encryptionKey,
        recoveryUrl: config.smtp.recoveryUrl,
        deletionCancellationUrl: config.smtp.deletionCancellationUrl,
        delegatedResources: mcpResource
          ? [...delegatedResources, mcpResource]
          : delegatedResources,
      },
    );
    const notificationStores = {
      notificationRepository: new KyselyNotificationRepositoryAdapter(
        notificationDb,
      ),
      preferenceRepository: new KyselyNotificationPreferenceRepositoryAdapter(
        notificationDb,
      ),
    };
    const notifications = createInteractiveNotifications(notificationStores);
    const auditQueries = createAuditQueries({
      repository: auditRepository,
      acceptance,
      access: new IamAuditAccessAdapter(
        new KyselyUserAdapter(iamDb),
        iamModule.configuration,
      ),
    });
    const projects =
      process.env["NOLIA_PROJECT_QUALIFICATION"] === "1"
        ? new PrivateProjects(
            new PostgresProjects(db, async (trx, actor, projectId, action) => {
              const policy = await new KyselyPublishedConfigurationReader(
                trx.$pickTables<keyof IamDatabase>(),
              ).readPublished();
              const auditEvents = new AcceptAuditEntryUseCase(
                new KyselyOutboxWriterAdapter(
                  trx.$pickTables<keyof MessagingDatabase>(),
                ),
                pseudonymizer,
              );
              await auditEvents.acceptOrThrow({
                type: "project." + action,
                result: "success",
                context: {
                  actorType: "user",
                  actorId: actor,
                  subjectId: actor,
                },
                metadata: { projectId },
                retentionDays: policy.values.audit.retentionDays,
              });
            }),
          )
        : undefined;
    return {
      projects,
      projectReader:
        projects && process.env["NOLIA_PROJECT_READER"] === "1"
          ? new RepositoryReaderClient(db)
          : undefined,
      profiles,
      iam: iamModule.iam,
      configuration: iamModule.configuration,
      securityEvents: iamModule.securityEvents,
      audit,
      auditQueries,
      notifications,
      managedAnalysis: bindManagedDecision(
        redis,
        webOrigin,
        config.security.encryptionKey,
        process.env["NOLIA_MANAGED_DESCRIPTOR"],
      ),
      webOrigin,

      async dispose() {
        const closed = await Promise.allSettled([redis.quit(), db.destroy()]);
        const failures = closed
          .filter((result) => result.status === "rejected")
          .map((result) => result.reason as unknown);
        if (failures.length) {
          throw new AggregateError(
            failures,
            "Application resource cleanup failed",
          );
        }
      },
    };
  } catch (error) {
    disconnectRedis?.();
    try {
      await db.destroy();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Application initialization and cleanup failed",
      );
    }
    throw error;
  }
}
