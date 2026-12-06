import { sql } from "kysely";
import type { Migration } from "kysely/migration";

import { lockAdministrativeAccess } from "#adapters/administrative-access";

export function createIamOAuthAccessTokenMigrations({
  allowOAuthProtocolReset = false,
}: { readonly allowOAuthProtocolReset?: boolean } = {}): Record<
  string,
  Migration
> {
  return {
    "015_isolate_iam_oauth_access_tokens": {
      async up(db) {
        // The PostgreSQL migrator runs this transition in a single transaction.
        if (!db.isTransaction) {
          throw new Error(
            "OAuth credential storage migration requires a transaction",
          );
        }
        await sql`set local lock_timeout = '4s'`.execute(db);
        await lockAdministrativeAccess(db);
        await sql`
          lock table iam_oauth_families, iam_oauth_artifacts, iam_oauth_pending
          in access exclusive mode
        `.execute(db);

        const { rows } = await sql<{ populated: boolean }>`
          select exists (select 1 from iam_oauth_families)
              or exists (select 1 from iam_oauth_artifacts)
              or exists (select 1 from iam_oauth_pending) as populated
        `.execute(db);
        if (rows[0]?.populated) {
          if (allowOAuthProtocolReset !== true) {
            throw new Error(
              "OAuth protocol state exists; explicit reset authorization is required",
            );
          }
          await db.deleteFrom("iam_oauth_pending").execute();
          await db.deleteFrom("iam_oauth_artifacts").execute();
          await db.deleteFrom("iam_oauth_families").execute();
        }

        await db.schema
          .alterTable("iam_oauth_artifacts")
          .addCheckConstraint(
            "iam_oauth_artifacts_private_models",
            sql`model <> 'AccessToken'`,
          )
          .execute();
        await db.schema
          .createTable("iam_oauth_access_tokens")
          .addColumn("id", "text", (column) => column.primaryKey())
          .addColumn("account_id", "uuid", (column) =>
            column.notNull().references("iam_users.id").onDelete("cascade"),
          )
          .addColumn("family_id", "text", (column) =>
            column
              .notNull()
              .references("iam_oauth_families.id")
              .onDelete("cascade"),
          )
          .addColumn("payload", "bytea", (column) => column.notNull())
          .addColumn("expires_at", "timestamptz", (column) => column.notNull())
          .execute();

        const indexes = ["account_id", "family_id", "expires_at"].map(
          (column) =>
            db.schema
              .createIndex(`iam_oauth_access_tokens_${column}`)
              .on("iam_oauth_access_tokens")
              .column(column),
        );
        await indexes.reduce(
          (previous, index) => previous.then(() => index.execute()),
          Promise.resolve(),
        );
      },
      down() {
        return Promise.reject(
          new Error(
            "OAuth credential storage requires controlled recovery or a forward migration",
          ),
        );
      },
    },
  };
}
