import { createHash, randomUUID } from "node:crypto";

import type {
  AccountDeletionStore,
  DeletionRequest,
} from "@architecture/iam/application";
import { createIamSecurityEvent } from "@architecture/iam/application";
import type { OutboxWriter } from "@architecture/messaging/application";
import { type Kysely, sql } from "kysely";

import type { IamAccountDeletionTable, IamDatabase } from "#persistence/schema";

import {
  currentAccessPolicy,
  hasAdministrativeAccess,
  lockAdministrativeAccess,
} from "./administrative-access.js";
import { invalidateDelegatedAccount } from "./delegated-revocation.js";
import { erasureWitnessKey } from "./erasure-witness-key.js";
import { KyselyUserAdapter } from "./kysely-user.adapter.js";

function deletion(row: IamAccountDeletionTable): DeletionRequest {
  return {
    id: row.id,
    userId: row.user_id,
    previousStatus: row.previous_status,
    scheduledFor: row.scheduled_for,
    cancelledAt: row.cancelled_at,
    executedAt: row.executed_at,
  };
}
export interface ProjectDeletionDependencies {
  hasOwned(trx: Kysely<IamDatabase>, id: string): Promise<boolean>;
  record(trx: Kysely<IamDatabase>, id: string, attempt: string): Promise<void>;
  cancel(trx: Kysely<IamDatabase>, id: string): Promise<void>;
  complete(trx: Kysely<IamDatabase>, id: string): Promise<boolean>;
}
export class KyselyAccountDeletionAdapter implements AccountDeletionStore {
  constructor(
    private readonly db: Kysely<IamDatabase>,
    private readonly outbox: (trx: Kysely<IamDatabase>) => OutboxWriter,
    private readonly projects?: ProjectDeletionDependencies,
  ) {}

  async request(input: Parameters<AccountDeletionStore["request"]>[0]) {
    return this.db.transaction().execute(async (trx) => {
      await lockAdministrativeAccess(trx);
      await sql`select pg_advisory_xact_lock(728194001)`.execute(trx);
      const policy = await currentAccessPolicy(trx);
      if (!policy.accounts.deletion) {
        return "disabled" as const;
      }
      if (
        policy.accounts.deletionGraceDays !== input.confirmedGracePeriodDays
      ) {
        return "grace_period_changed" as const;
      }
      const account = await trx
        .selectFrom("iam_users")
        .selectAll()
        .where("id", "=", input.user.identifier.value)
        .forUpdate()
        .executeTakeFirst();
      if (
        account?.session_version !== input.user.sessionVersion - 1 ||
        account.status !== input.previousStatus ||
        account.role !== input.user.role.value
      ) {
        return "conflict" as const;
      }
      if (input.requireAnotherAdministrator) {
        const other = await hasAdministrativeAccess(trx, policy, account.id);
        if (!other) {
          return "last_administrator" as const;
        }
      }
      if (await this.projects?.hasOwned(trx, account.id)) {
        return "project_disposition_required" as const;
      }
      await trx
        .insertInto("iam_account_deletions")
        .values({
          id: input.id,
          user_id: account.id,
          previous_status: input.previousStatus,
          cancellation_token_hash: input.tokenHash,
          requested_at: input.now,
          scheduled_for: input.scheduledFor,
          cancelled_at: null,
          executed_at: null,
          legal_hold_reason: null,
        })
        .onConflict((c) =>
          c.column("user_id").doUpdateSet({
            previous_status: input.previousStatus,
            cancellation_token_hash: input.tokenHash,
            requested_at: input.now,
            scheduled_for: input.scheduledFor,
            cancelled_at: null,
            executed_at: null,
          }),
        )
        .execute();
      await this.projects?.record(trx, account.id, input.id);
      await new KyselyUserAdapter(trx, this.outbox(trx)).save(input.user);
      await invalidateDelegatedAccount(trx, this.outbox(trx), {
        accountId: account.id,
        reason: "account_deletion_requested",
        actor: { actorType: "user", actorId: account.id },
      });
      await trx
        .updateTable("iam_password_recoveries")
        .set({ invalidated_at: input.now })
        .where("user_id", "=", account.id)
        .where("consumed_at", "is", null)
        .execute();
      await trx
        .updateTable("iam_email_verifications")
        .set({ invalidated: true })
        .where("user_id", "=", account.id)
        .execute();
      await trx
        .updateTable("iam_mfa_challenges")
        .set({ consumed_at: input.now })
        .where("user_id", "=", account.id)
        .where("consumed_at", "is", null)
        .execute();
      await this.outbox(trx).append([
        createIamSecurityEvent({
          type: "account.deletion.requested",
          userId: account.id,
          eventId: randomUUID(),
          occurredAt: new Date(),
          scheduledFor: input.scheduledFor.toISOString(),
        }),
      ]);
      return "saved" as const;
    });
  }
  async find(tokenHash: string) {
    const row = await this.db
      .selectFrom("iam_account_deletions")
      .selectAll()
      .where("cancellation_token_hash", "=", tokenHash)
      .executeTakeFirst();
    return row ? deletion(row) : null;
  }
  async cancel(input: Parameters<AccountDeletionStore["cancel"]>[0]) {
    return this.db.transaction().execute(async (trx) => {
      await lockAdministrativeAccess(trx);
      const user = await trx
        .selectFrom("iam_users")
        .selectAll()
        .where("id", "=", input.user.identifier.value)
        .forUpdate()
        .executeTakeFirst();
      if (
        user?.status !== "pending_deletion" ||
        user.session_version !== input.user.sessionVersion ||
        user.role !== input.user.role.value
      ) {
        return false;
      }
      const result = await trx
        .updateTable("iam_account_deletions")
        .set({ cancelled_at: input.now })
        .where("id", "=", input.requestId)
        .where("user_id", "=", user.id)
        .where("cancelled_at", "is", null)
        .where("executed_at", "is", null)
        .where(
          "scheduled_for",
          ">",
          new Date(Math.max(input.now.getTime(), Date.now())),
        )
        .executeTakeFirst();
      if (Number(result.numUpdatedRows) !== 1) {
        return false;
      }
      await this.projects?.cancel(trx, user.id);
      await new KyselyUserAdapter(trx, this.outbox(trx)).save(input.user);
      await this.outbox(trx).append([
        createIamSecurityEvent({
          type: "account.deletion.cancelled",
          userId: user.id,
          eventId: randomUUID(),
          occurredAt: new Date(),
        }),
      ]);
      return true;
    });
  }
  async due(now: Date) {
    return (
      await this.db
        .selectFrom("iam_account_deletions")
        .selectAll()
        .where("scheduled_for", "<=", now)
        .where("cancelled_at", "is", null)
        .where("executed_at", "is", null)
        .where("legal_hold_reason", "is", null)
        .execute()
    ).map(deletion);
  }
  async eraseIfDue(id: string, now: Date) {
    return this.db.transaction().execute(async (trx) => {
      const initial = await trx
        .selectFrom("iam_account_deletions")
        .select("user_id")
        .where("id", "=", id)
        .executeTakeFirst();
      if (!initial) {
        return null;
      }
      await lockAdministrativeAccess(trx);
      const user = await trx
        .selectFrom("iam_users")
        .selectAll()
        .where("id", "=", initial.user_id)
        .forUpdate()
        .executeTakeFirst();
      if (user?.status !== "pending_deletion") {
        return null;
      }
      const row = await trx
        .selectFrom("iam_account_deletions")
        .selectAll()
        .where("id", "=", id)
        .where("user_id", "=", user.id)
        .where("scheduled_for", "<=", now)
        .where("cancelled_at", "is", null)
        .where("executed_at", "is", null)
        .where("legal_hold_reason", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (
        !row ||
        (this.projects && !(await this.projects.complete(trx, user.id)))
      ) {
        return null;
      }
      await trx.deleteFrom("iam_users").where("id", "=", row.user_id).execute();
      await trx
        .insertInto("iam_account_erasure_evidence")
        .values({ subject_key: erasureWitnessKey(row.user_id) })
        .execute();
      const pseudonym = createHash("sha256").update(row.user_id).digest("hex");
      await this.outbox(trx).append([
        createIamSecurityEvent({
          type: "account.deletion.executed",
          eventId: randomUUID(),
          occurredAt: now,
          pseudonymousSubject: pseudonym,
        }),
      ]);
      return row.user_id;
    });
  }
}
