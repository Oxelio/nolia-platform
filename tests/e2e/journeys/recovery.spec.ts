import { isDeepStrictEqual } from "node:util";

import { expect, type Page } from "@playwright/test";

import { newMailbox } from "#fixture/mailbox";

import {
  mailLink,
  password,
  protectedAccess,
  signIn,
  submit,
  test,
  verifiedAccount,
} from "./actors.ts";

async function requestInstructions(page: Page, email: string) {
  await page.goto("/recovery");
  await page.getByLabel("Email address").fill(email);
  const response = await submit(page, "Send instructions", "recovery", 202);
  // Both cases must match the same public contract, with no extra fields.
  // Never send the actual payload or a JSON parse error to an assertion.
  const generic = await response.json().then(
    (body: unknown) =>
      isDeepStrictEqual(body, {
        data: {
          message:
            "If the account is eligible, recovery instructions will be sent.",
        },
      }),
    () => false,
  );
  expect(generic).toBe(true);
  await expect(
    page.getByText("If the account is eligible, instructions have been sent."),
  ).toBeVisible();
}

async function reset(
  page: Page,
  link: string,
  value: string,
  status: 204 | 400,
) {
  await page.goto(link);
  await page.getByLabel("New password").fill(value);
  await page.getByLabel("Confirmation").fill(value);
  await submit(page, "Reset password", "recovery/reset", status);
}

// SF-ACCOUNT-RECOVERY-001: public request, reset token and session invalidation.
test(
  "recover once, with equivalent public feedback and no surviving session",
  { tag: ["@E2E-12", "@E2E-13", "@E2E-14"] },
  async ({ actor }) => {
    const first = await actor();
    const second = await actor();
    const recovery = await actor();
    const account = await verifiedAccount(first);
    await signIn(first, account);
    await signIn(second, account);
    await requestInstructions(recovery, newMailbox());
    await requestInstructions(recovery, account.email);
    const link = await mailLink(recovery, account, "recovery");
    const next = password();
    await reset(recovery, link, next, 204);
    await expect(
      recovery.getByText(
        "Your password has been reset. All sessions have been revoked.",
      ),
    ).toBeVisible();
    for (const page of [recovery, first, second]) {
      await protectedAccess(page);
    }
    await reset(recovery, link, password(), 400);
    await expect(recovery.getByRole("alert")).toHaveText(
      "This recovery link is invalid or has expired.",
    );
    await signIn(recovery, account, 401);
    await signIn(recovery, { ...account, password: next });
  },
);
