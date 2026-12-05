import type { AccountRecipientReader } from "@architecture/iam/application";
import type { Kysely } from "kysely";

import type { IamDatabase } from "#persistence/schema";

export class KyselyAccountRecipientReader implements AccountRecipientReader {
  constructor(private readonly db: Kysely<IamDatabase>) {}

  async findRecipientContact(userId: string) {
    const row = await this.db
      .selectFrom("iam_users as user")
      .leftJoin("iam_login_identities as email_identity", (join) =>
        join
          .onRef("email_identity.user_id", "=", "user.id")
          .on("email_identity.kind", "=", "email")
          .on("email_identity.verification_status", "=", "verified"),
      )
      .select(["user.id", "email_identity.normalized_value as email"])
      .where("user.id", "=", userId)
      .executeTakeFirst();
    return row ? { id: row.id, email: row.email ?? null } : null;
  }

  async listActiveAdministratorIds(): Promise<string[]> {
    const rows = await this.activeAdministrators().execute();
    return rows.map((row) => row.id);
  }

  async isActiveAdministrator(userId: string): Promise<boolean> {
    const row = await this.activeAdministrators()
      .where("id", "=", userId)
      .executeTakeFirst();
    return row !== undefined;
  }

  private activeAdministrators() {
    return this.db
      .selectFrom("iam_users")
      .select("id")
      .where("role", "=", "admin")
      .where("status", "=", "active");
  }
}
