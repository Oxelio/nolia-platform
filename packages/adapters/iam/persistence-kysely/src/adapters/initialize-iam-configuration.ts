import { randomUUID } from "node:crypto";

import { DEFAULT_SECURITY_POLICY } from "@architecture/iam/domain";
import { type Kysely, sql } from "kysely";

import type { IamDatabase } from "#persistence/schema";

import { configurationRevision } from "./configuration-revision.js";

export async function initializeIamConfiguration(db: Kysely<IamDatabase>) {
  await db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(728194001)`.execute(trx);
    const existing = await trx
      .selectFrom("iam_security_config_revisions")
      .select("id")
      .where("status", "=", "published")
      .executeTakeFirst();
    if (existing) {
      const stored = await trx
        .selectFrom("iam_security_config_revisions")
        .selectAll()
        .where("id", "=", existing.id)
        .executeTakeFirstOrThrow();
      configurationRevision(stored);
    } else {
      const historical = await trx
        .selectFrom("iam_security_config_revisions")
        .select("id")
        .executeTakeFirst();
      if (historical) {
        throw new Error(
          "IAM configuration history exists without a published revision",
        );
      }
      await trx
        .insertInto("iam_security_config_revisions")
        .values({
          id: randomUUID(),
          version: 1,
          status: "published",
          values: JSON.stringify(DEFAULT_SECURITY_POLICY),
          representation_version: 2,
          origin: "initialization",
          justification: "Deployment initialization",
          created_by: "00000000-0000-0000-0000-000000000000",
          created_at: new Date(),
          published_at: new Date(),
          previous_revision_id: null,
        })
        .execute();
    }
  });
}
