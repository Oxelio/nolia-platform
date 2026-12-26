import { randomUUID } from "node:crypto";

import {
  createPostgresDatabase,
  type RuntimeDatabase,
} from "@architecture/postgres-runtime";
import { prepareDatabase } from "@architecture/postgres-runtime/preparation";
import { type Kysely, sql } from "kysely";
export const url = process.env["IAM_INTEGRATION_DATABASE_URL"];
export async function disposable(
  run: (
    db: Kysely<RuntimeDatabase>,
    api: Kysely<RuntimeDatabase>,
  ) => Promise<void>,
) {
  const src = new URL(url ?? "");
  if (!src.pathname.startsWith("/iam_refactor_test")) {
    throw new Error("A disposable test database is required");
  }
  const suffix = randomUUID().replaceAll("-", ""),
    name = "iam_refactor_test_" + suffix;
  const login = (name: string) => ({
    user: name + "_" + suffix,
    password: randomUUID(),
  });
  const logins = {
    api: login("api"),
    worker: login("worker"),
    oauth: login("oauth"),
    mcpGateway: login("mcp"),
  };
  const admin = createPostgresDatabase({ connectionString: src.href, max: 1 });
  src.pathname = "/" + name;
  const db = createPostgresDatabase({ connectionString: src.href, max: 3 });
  src.username = logins.api.user;
  src.password = logins.api.password;
  const api = createPostgresDatabase({ connectionString: src.href, max: 4 });
  try {
    await sql`create database ${sql.id(name)}`.execute(admin);
    await prepareDatabase(db, logins);
    await run(db, api);
  } finally {
    await Promise.all([db.destroy(), api.destroy()]);
    try {
      await sql`drop database if exists ${sql.id(name)}`.execute(admin);
      for (const l of Object.values(logins)) {
        await sql`drop role if exists ${sql.id(l.user)}`.execute(admin);
      }
    } finally {
      await admin.destroy();
    }
  }
}
