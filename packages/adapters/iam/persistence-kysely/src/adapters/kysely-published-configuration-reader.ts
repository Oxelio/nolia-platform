import type { PublishedConfigurationReader } from "@architecture/iam/application";
import type { Kysely } from "kysely";

import type { IamDatabase } from "#persistence/schema";

import { configurationRevision } from "./configuration-revision.js";

export class KyselyPublishedConfigurationReader implements PublishedConfigurationReader {
  constructor(private readonly db: Kysely<IamDatabase>) {}

  async readPublished() {
    return configurationRevision(
      await this.db
        .selectFrom("iam_security_config_revisions")
        .selectAll()
        .where("status", "=", "published")
        .orderBy("version", "desc")
        .executeTakeFirstOrThrow(),
    );
  }
}
