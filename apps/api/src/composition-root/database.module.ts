import {
  createPostgresDatabase,
  type RuntimeDatabase,
} from "@architecture/postgres-runtime";

import type { AppConfig } from "#config/app.config";

export type AppDatabase = RuntimeDatabase;

export function createDatabase(config: AppConfig["database"]) {
  const { name, ...connection } = config;
  return createPostgresDatabase({ ...connection, database: name });
}
