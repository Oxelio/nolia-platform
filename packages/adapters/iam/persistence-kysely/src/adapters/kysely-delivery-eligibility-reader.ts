import type {
  AffectedUserDeliveryEligibility,
  AffectedUserDeliveryEligibilityReader,
} from "@architecture/iam/application";
import type { Kysely } from "kysely";

import type { IamDatabase } from "#persistence/schema";

import { erasureWitnessKey } from "./erasure-witness-key.js";

export class KyselyDeliveryEligibilityReader implements AffectedUserDeliveryEligibilityReader {
  constructor(private readonly db: Kysely<IamDatabase>) {}

  async readAffectedUserDeliveryEligibility(
    userId: string,
  ): Promise<AffectedUserDeliveryEligibility> {
    try {
      const result = await this.db
        .selectNoFrom((eb) => [
          eb
            .exists(
              eb.selectFrom("iam_users").select("id").where("id", "=", userId),
            )
            .as("account_exists"),
          eb
            .exists(
              eb
                .selectFrom("iam_account_erasure_evidence")
                .select("subject_key")
                .where("subject_key", "=", erasureWitnessKey(userId)),
            )
            .as("witness_exists"),
        ])
        .executeTakeFirstOrThrow({ signal: AbortSignal.timeout(5_000) });
      if (result.account_exists === result.witness_exists) {
        return "unresolved";
      }
      return result.account_exists ? "eligible" : "erased";
    } catch {
      return "unresolved";
    }
  }
}
