import { Result } from "@architecture/foundation";

import { UserIdentifierValueObject } from "#value-objects/user-identifier.value-object";

import {
  type AccountSummaryReader,
  type GetCurrentAccountSummary,
  GetCurrentAccountSummaryErrors,
  type GetCurrentAccountSummaryInput,
  type GetCurrentAccountSummaryOutput,
} from "./get-current-account-summary.contracts.js";

export class GetCurrentAccountSummaryUseCase implements GetCurrentAccountSummary {
  constructor(private readonly reader: AccountSummaryReader) {}

  async execute({
    actorUserId,
  }: GetCurrentAccountSummaryInput): Promise<GetCurrentAccountSummaryOutput> {
    const user = UserIdentifierValueObject.create(actorUserId);
    if (!user.success) {
      return Result.failure(GetCurrentAccountSummaryErrors.invalidId);
    }

    const summary = await this.reader.findAccountSummary(user.value.value);
    if (!summary) {
      return Result.failure(GetCurrentAccountSummaryErrors.notFound);
    }

    const { username, emailVerified, createdAt } = summary;
    return Result.success({
      ...(username !== undefined && { username }),
      ...(emailVerified !== undefined && { emailVerified }),
      createdAt: createdAt.toISOString(),
    });
  }
}
