import type { AuditDatabase } from "@architecture/audit-persistence-kysely";
import type { IamDatabase } from "@architecture/iam-persistence-kysely";
import type { MessagingDatabase } from "@architecture/messaging-persistence-kysely";
import type { NotificationDatabase } from "@architecture/notifications-persistence-kysely";
import type { ProfileDatabase } from "@nolia/agent-profiles-persistence-kysely";
import { Kysely, PostgresDialect } from "kysely";
import { Pool, type PoolConfig } from "pg";

export type RuntimeDatabase = IamDatabase &
  MessagingDatabase &
  AuditDatabase &
  NotificationDatabase &
  ProfileDatabase;

export function createPostgresDatabase(config: PoolConfig) {
  return new Kysely<RuntimeDatabase>({
    dialect: new PostgresDialect({
      pool: new Pool({
        ...config,
        options: `-c search_path=public ${config.options ?? ""}`,
      }),
    }),
  });
}
