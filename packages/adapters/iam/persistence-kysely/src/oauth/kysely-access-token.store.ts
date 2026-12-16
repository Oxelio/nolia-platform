import type { Transaction } from "kysely";

import type { IamDatabase } from "#persistence/schema";

import type {
  AccessTokenFamily,
  AccessTokenReader,
  AccessTokenRecord,
} from "./access-token.contracts.js";

export class KyselyAccessTokenStore implements AccessTokenReader {
  constructor(private readonly db: Transaction<IamDatabase>) {}

  async findAccessToken(
    indices: readonly string[],
    now: Date,
  ): Promise<AccessTokenRecord | undefined> {
    if (indices.length === 0) {
      return;
    }
    const records = await this.db
      .selectFrom("iam_oauth_access_tokens")
      .select(["id", "account_id", "family_id", "payload", "expires_at"])
      .where("id", "in", indices)
      .where("expires_at", ">", now)
      .limit(2)
      .execute();
    if (records.length > 1) {
      throw new Error("OAuth access-token index is ambiguous");
    }
    const record = records[0];
    return (
      record && {
        index: record.id,
        accountId: record.account_id,
        familyId: record.family_id,
        payload: record.payload,
        expiresAt: record.expires_at,
      }
    );
  }

  async findActiveFamily(
    familyId: string,
    now: Date,
  ): Promise<AccessTokenFamily | undefined> {
    const family = await this.db
      .selectFrom("iam_oauth_families as family")
      .innerJoin(
        "iam_delegated_clients as client",
        "client.id",
        "family.client_id",
      )
      .select([
        "family.account_id",
        "family.client_id",
        "family.grant_id",
        "family.authority",
        "client.public_id",
      ])
      .where("family.id", "=", familyId)
      .where("family.revoked", "=", false)
      .where("family.expires_at", ">", now)
      .executeTakeFirst();
    return (
      family && {
        accountId: family.account_id,
        clientId: family.client_id,
        publicClientId: family.public_id,
        grantId: family.grant_id,
        authority: family.authority,
      }
    );
  }

  async saveAccessToken(record: AccessTokenRecord): Promise<void> {
    const saved = await this.db
      .insertInto("iam_oauth_access_tokens")
      .values({
        id: record.index,
        account_id: record.accountId,
        family_id: record.familyId,
        payload: record.payload,
        expires_at: record.expiresAt,
      })
      .onConflict((conflict) =>
        conflict
          .column("id")
          .doUpdateSet({
            payload: record.payload,
            expires_at: record.expiresAt,
          })
          .where("iam_oauth_access_tokens.account_id", "=", record.accountId)
          .where("iam_oauth_access_tokens.family_id", "=", record.familyId),
      )
      .returning("id")
      .executeTakeFirst();
    if (!saved) {
      throw new Error("OAuth access-token lineage changed");
    }
  }

  async destroyAccessToken(indices: readonly string[]): Promise<void> {
    if (indices.length > 0) {
      await this.db
        .deleteFrom("iam_oauth_access_tokens")
        .where("id", "in", indices)
        .execute();
    }
  }

  async purgeExpiredAccessTokens(cutoff: Date, limit: number): Promise<void> {
    await this.db
      .deleteFrom("iam_oauth_access_tokens")
      .where("id", "in", (query) =>
        query
          .selectFrom("iam_oauth_access_tokens")
          .select("id")
          .where("expires_at", "<=", cutoff)
          .orderBy("expires_at")
          .limit(limit),
      )
      .execute();
  }
}
