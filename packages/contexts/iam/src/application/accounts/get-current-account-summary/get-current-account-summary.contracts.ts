import type { Result, ValueOf } from "@architecture/foundation";

export const GetCurrentAccountSummaryErrors = {
  invalidId: { code: "user.invalid_id" },
  notFound: { code: "user.not_found" },
} as const;

export interface CurrentAccountSummary {
  readonly username?: string;
  readonly emailVerified?: boolean;
  readonly createdAt: string;
}

export interface AccountSummaryReader {
  findAccountSummary(
    accountId: string,
  ): Promise<
    (Omit<CurrentAccountSummary, "createdAt"> & { createdAt: Date }) | null
  >;
}

export interface GetCurrentAccountSummary {
  execute(
    input: GetCurrentAccountSummaryInput,
  ): Promise<GetCurrentAccountSummaryOutput>;
}

export interface GetCurrentAccountSummaryInput {
  readonly actorUserId: string;
}

export type GetCurrentAccountSummaryOutput = Result<
  CurrentAccountSummary,
  ValueOf<typeof GetCurrentAccountSummaryErrors>
>;
