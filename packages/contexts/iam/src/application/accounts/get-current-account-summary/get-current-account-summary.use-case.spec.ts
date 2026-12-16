import { expect, it, vi } from "vitest";

import { UserIdentifierValueObject } from "#value-objects/user-identifier.value-object";

import { GetCurrentAccountSummaryUseCase } from "./get-current-account-summary.use-case.js";

const actorUserId = UserIdentifierValueObject.generate().value;
const createdAt = new Date("2026-01-02T03:04:05.000Z");

it.each([
  {},
  { username: "fixture.username" },
  { emailVerified: false },
  { username: "fixture.username", emailVerified: true },
])(
  "preserves optional account facts and uses the existing date representation",
  async (facts) => {
    const findAccountSummary = vi.fn().mockResolvedValue({
      ...facts,
      createdAt,
      email: "fixture@example.test",
    });
    await expect(
      new GetCurrentAccountSummaryUseCase({ findAccountSummary }).execute({
        actorUserId,
      }),
    ).resolves.toEqual({
      success: true,
      value: { ...facts, createdAt: createdAt.toISOString() },
    });
    expect(findAccountSummary).toHaveBeenCalledExactlyOnceWith(actorUserId);
  },
);

it("reports invalid and unavailable accounts without concealing technical failure", async () => {
  const findAccountSummary = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("unavailable"));
  const summary = new GetCurrentAccountSummaryUseCase({ findAccountSummary });
  await expect(summary.execute({ actorUserId: "invalid" })).resolves.toEqual({
    success: false,
    error: { code: "user.invalid_id" },
  });
  expect(findAccountSummary).not.toHaveBeenCalled();
  await expect(summary.execute({ actorUserId })).resolves.toEqual({
    success: false,
    error: { code: "user.not_found" },
  });
  await expect(summary.execute({ actorUserId })).rejects.toThrow("unavailable");
});
