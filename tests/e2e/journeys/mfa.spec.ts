import { expect, type Page } from "@playwright/test";

import { authenticator } from "#fixture/authenticator";
import { backupSignOutCheckpoints } from "#fixture/checkpoints";

import {
  button,
  checkpoint,
  protectedAccess,
  signIn,
  signOut,
  submit,
  test,
  verifiedAccount,
} from "./actors.ts";

const currentWindow = () => Math.floor(Date.now() / 30_000);
async function enroll(page: Page, password: string) {
  checkpoint("mfa-enrollment");
  await page
    .getByPlaceholder("Current password", { exact: true })
    .fill(password);
  await submit(page, "Set up MFA", "me/mfa/enrollment", 201);
  checkpoint("mfa-confirmation");
  await expect(page.getByAltText("TOTP setup QR code")).toBeVisible();
  const secret = await page.getByText(/^[A-Z2-7]{32}$/u).innerText();
  const step = currentWindow();
  await page
    .getByPlaceholder("TOTP or backup code")
    .fill(authenticator(secret, step));
  await submit(page, "Confirm enrollment", "me/mfa/enrollment/confirm", 200);
  checkpoint("mfa-activation");
  const codes = page.getByText(/^(?:[A-F0-9]{4}-){3}[A-F0-9]{4}$/u);
  await expect(codes).toHaveCount(10);
  const backup = await codes.first().innerText();
  await submit(
    page,
    "I saved these codes, enable MFA",
    "me/mfa/enrollment/backup-codes/confirm",
    204,
  );
  await page.waitForURL("**/signin");
  return { secret, step, backup };
}

function checkpointBackupResponse(status: number) {
  if (status === 401 || status === 403) {
    checkpoint("mfa-backup-http-denied");
  } else if (status === 429) {
    checkpoint("mfa-backup-http-limited");
  } else if (status >= 500) {
    checkpoint("mfa-backup-http-error");
  } else {
    checkpoint("mfa-backup-http-unexpected");
  }
}

async function answer(
  page: Page,
  value: string,
  trial: "totp" | "backup" | "replay",
) {
  const status = trial === "replay" ? 401 : 204;
  if (trial === "backup") {
    checkpoint("mfa-backup-fill");
  }
  await page.getByLabel("Authenticator app or backup code").fill(value);
  if (trial === "backup") {
    checkpoint("mfa-backup-submit");
  }
  await submit(
    page,
    "Verify second factor",
    "mfa/challenge/verify",
    status,
    trial === "backup" ? checkpointBackupResponse : undefined,
  );
  if (status === 204) {
    if (trial === "backup") {
      checkpoint("mfa-backup-profile");
    }
    await page.waitForURL("**/profile");
  }
}

// SF-MFA-001: enrollment, activation, mandatory challenge and one-use backup codes.
test(
  "require a second factor and consume a backup code once",
  { tag: ["@E2E-09", "@E2E-10", "@E2E-11"] },
  async ({ actor }) => {
    checkpoint("mfa-accounts");
    const owner = await actor();
    const other = await actor();
    const account = await verifiedAccount(owner);
    await signIn(owner, account);
    await signIn(other, account);
    const { secret, step, backup } = await enroll(owner, account.password);
    checkpoint("mfa-revocation");
    await protectedAccess(other);
    checkpoint("mfa-challenge");
    await signIn(owner, account, 202);
    // Never reuse the activation window, and never adjust the application clock.
    checkpoint("mfa-next-window");
    await expect.poll(currentWindow, { timeout: 32_000 }).toBeGreaterThan(step);
    checkpoint("mfa-totp");
    await answer(owner, authenticator(secret, currentWindow()), "totp");
    await protectedAccess(owner, account);
    await expect(button(owner, "Disable MFA")).toBeVisible();
    checkpoint("mfa-backup");
    await signOut(owner, (phase) =>
      checkpoint(backupSignOutCheckpoints[phase]),
    );
    checkpoint("mfa-backup-challenge");
    await signIn(owner, account, 202);
    await answer(owner, backup, "backup");
    checkpoint("mfa-backup-session");
    await protectedAccess(owner, account);
    checkpoint("mfa-backup-reuse");
    await signOut(owner);
    await signIn(owner, account, 202);
    await answer(owner, backup, "replay");
    await expect(owner.getByRole("alert")).toHaveText(
      "Unable to verify the second factor. Check your code or sign in again.",
    );
    await protectedAccess(owner);
  },
);
