import { randomUUID } from "node:crypto";

import { AcceptAuditEntryUseCase } from "@architecture/audit/application";
import { Sha256AuditPseudonymizerAdapter } from "@architecture/audit-sha256";
import {
  type IamDatabase,
  KyselyPublishedConfigurationReader,
} from "@architecture/iam-persistence-kysely";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import { PrivateProfiles } from "@nolia/agent-profiles";
import {
  KyselyProfileStore,
  type ProfileDatabase,
} from "@nolia/agent-profiles-persistence-kysely";
import type { Kysely } from "kysely";

import type { AppDatabase } from "./database.module.js";
export function bindPrivateProfiles(db: Kysely<AppDatabase>) {
  const store = new KyselyProfileStore((run) =>
    db.transaction().execute((trx) => {
      const iam = trx.$pickTables<keyof IamDatabase>();
      const configuration = new KyselyPublishedConfigurationReader(iam);
      const outbox = new KyselyOutboxWriterAdapter(
        trx.$pickTables<keyof MessagingDatabase>(),
      );
      const audit = new AcceptAuditEntryUseCase(
        outbox,
        new Sha256AuditPseudonymizerAdapter(),
      );
      return run({
        database: trx.$pickTables<keyof ProfileDatabase>(),
        async ownerIsActive(owner) {
          const user = await iam
            .selectFrom("iam_users")
            .select("status")
            .where("id", "=", owner)
            .forUpdate()
            .executeTakeFirst();
          return user?.status === "active";
        },
        async accepted(owner, profileId, action) {
          const policy = await configuration.readPublished();
          await audit.acceptOrThrow({
            type: "agent-profile." + action,
            result: "success",
            context: { actorType: "user", actorId: owner, subjectId: owner },
            metadata: { profileId },
            retentionDays: policy.values.audit.retentionDays,
          });
        },
      });
    }),
  );
  return new PrivateProfiles(store, randomUUID, () => new Date().toISOString());
}
