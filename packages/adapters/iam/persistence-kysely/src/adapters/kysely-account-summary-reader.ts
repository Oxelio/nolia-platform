import type { AccountSummaryReader } from "@architecture/iam/application";
import type { Kysely } from "kysely";

import type { IamDatabase } from "#persistence/schema";

export class KyselyAccountSummaryReader implements AccountSummaryReader {
  constructor(private readonly db: Kysely<IamDatabase>) {}

  async findAccountSummary(accountId: string) {
    const row = await this.db
      .selectFrom("iam_users as account")
      .leftJoin("iam_login_identities as username", (join) =>
        join
          .onRef("username.user_id", "=", "account.id")
          .on("username.kind", "=", "username"),
      )
      .leftJoin("iam_login_identities as email", (join) =>
        join
          .onRef("email.user_id", "=", "account.id")
          .on("email.kind", "=", "email"),
      )
      .select([
        "account.created_at",
        "username.normalized_value as username",
        "email.verification_status as email_verification",
      ])
      .where("account.id", "=", accountId)
      .executeTakeFirst();
    if (!row) {
      return null;
    }
    return {
      createdAt: row.created_at,
      ...(row.username !== null && { username: row.username }),
      ...(row.email_verification !== null && {
        emailVerified: row.email_verification === "verified",
      }),
    };
  }
}
