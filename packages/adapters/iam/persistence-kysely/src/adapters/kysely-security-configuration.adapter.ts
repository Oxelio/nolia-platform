import { randomUUID } from "node:crypto";

import type { ConfigurationStore } from "@architecture/iam/application";
import { createIamSecurityEvent } from "@architecture/iam/application";
import { changedPolicyKeys, policyValue } from "@architecture/iam/domain";
import type { OutboxWriter } from "@architecture/messaging/application";
import { type Kysely, sql } from "kysely";

import type { IamDatabase } from "#persistence/schema";

import {
  hasAdministrativeAccess,
  lockAdministrativeAccess,
} from "./administrative-access.js";
import {
  configurationMetadata,
  configurationRevision,
} from "./configuration-revision.js";
import { KyselyPublishedConfigurationReader } from "./kysely-published-configuration-reader.js";
export class KyselySecurityConfigurationAdapter implements ConfigurationStore {
  constructor(
    private readonly db: Kysely<IamDatabase>,
    private readonly outbox: (transaction: Kysely<IamDatabase>) => OutboxWriter,
  ) {}
  readPublished() {
    return new KyselyPublishedConfigurationReader(this.db).readPublished();
  }

  async readCenter() {
    return this.db
      .transaction()
      .setIsolationLevel("repeatable read")
      .execute(async (trx) => {
        const reader = new KyselySecurityConfigurationAdapter(trx, this.outbox);
        return {
          published: await reader.readPublished(),
          revisions: await reader.history(),
        };
      });
  }
  async history() {
    return (
      await this.db
        .selectFrom("iam_security_config_revisions")
        .selectAll()
        .orderBy("version", "desc")
        .limit(50)
        .execute()
    ).map((row) => configurationMetadata(row));
  }
  async find(id: string) {
    const row = await this.db
      .selectFrom("iam_security_config_revisions")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();
    return row ? configurationRevision(row) : null;
  }
  async countAdministratorsWithoutMfa() {
    const row = await this.db
      .selectFrom("iam_users")
      .leftJoin("iam_mfa_settings", "iam_users.id", "iam_mfa_settings.user_id")
      .select(({ fn }) => fn.countAll<number>().as("count"))
      .where("iam_users.role", "=", "admin")
      .where("iam_users.status", "=", "active")
      .where("iam_mfa_settings.enabled_at", "is", null)
      .executeTakeFirstOrThrow();
    return Number(row.count);
  }
  async publish(input: Parameters<ConfigurationStore["publish"]>[0]) {
    return this.db.transaction().execute(async (trx) => {
      await lockAdministrativeAccess(trx);
      await sql`select pg_advisory_xact_lock(728194001)`.execute(trx);
      const current = await trx
        .selectFrom("iam_security_config_revisions")
        .selectAll()
        .where("status", "=", "published")
        .orderBy("version", "desc")
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (current.version !== input.expectedVersion) {
        return null;
      }
      const actor = await trx
        .selectFrom("iam_users")
        .selectAll()
        .where("id", "=", input.actorId)
        .forUpdate()
        .executeTakeFirst();
      if (actor?.role !== "admin" || actor.status !== "active") {
        return "unauthorized" as const;
      }
      if (
        input.expectedActorSessionVersion !== undefined &&
        actor.session_version !== input.expectedActorSessionVersion
      ) {
        return "reauthentication_required" as const;
      }
      if (!(await hasAdministrativeAccess(trx, input.values))) {
        return "last_administrator" as const;
      }
      const previous = configurationRevision(current);
      const changedKeys = changedPolicyKeys(previous.values, input.values);
      const changes = changedKeys.map((key) => ({
        key,
        before: policyValue(previous.values, key),
        after: policyValue(input.values, key),
      }));
      const id = randomUUID(),
        now = new Date();
      await trx
        .updateTable("iam_security_config_revisions")
        .set({ status: "superseded" })
        .where("id", "=", current.id)
        .execute();
      const row = await trx
        .insertInto("iam_security_config_revisions")
        .values({
          id,
          version: current.version + 1,
          status: "published",
          values: JSON.stringify(input.values),
          representation_version: 2,
          comparison_data: sql<
            { key: string; before: unknown; after: unknown }[]
          >`${JSON.stringify(changes)}::jsonb`,
          justification: input.justification,
          origin: input.origin ?? "administration",
          restored_from_revision_id: input.restoredFromRevisionId ?? null,
          created_by: input.actorId,
          created_at: now,
          published_at: now,
          previous_revision_id: current.id,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.outbox(trx).append([
        createIamSecurityEvent({
          type: "security.config.published",
          eventId: randomUUID(),
          occurredAt: now,
          revisionId: id,
          actorId: input.actorId,
          version: row.version,
          changedKeys,
          justification: input.justification,
        }),
      ]);
      return configurationRevision(row);
    });
  }
}
