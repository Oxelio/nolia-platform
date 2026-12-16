import { expect, type Page, type Request } from "@playwright/test";

import { check } from "#fixture/isolation";

import {
  button,
  mailLink,
  password,
  protectedAccess,
  register,
  signIn,
  signOut,
  submit,
  test,
  verifiedAccount,
} from "./actors.ts";

// SF-EMAIL-VERIFICATION-001: inert entry, explicit confirmation, single use.
test(
  "register and confirm once",
  { tag: ["@E2E-01", "@E2E-02", "@E2E-03"] },
  async ({ actor }) => {
    const page = await actor();
    const account = await register(page);
    const link = await mailLink(page, account, "verify");
    const token = new URL(link).hash.slice("#token=".length);
    let confirmations = 0;
    let exposed = false;
    const observe = (request: Request) => {
      const url = new URL(request.url());
      if (url.pathname === "/v1/iam/verify" && request.method() === "POST") {
        confirmations++;
      }
      if (url.pathname.includes(token) || url.search.includes(token)) {
        exposed = true;
      }
    };
    page.on("request", observe);
    await page.goto(link);
    const confirm = "Confirm my email address";
    await expect(button(page, confirm)).toBeEnabled();
    expect(new URL(page.url()).hash.length).toBe(0);
    expect(confirmations).toBe(0);
    await submit(page, confirm, "verify", 204);
    await expect(page.getByRole("status")).toHaveText(
      "Your email address has been verified successfully.",
    );
    expect(confirmations).toBe(1);
    // A fresh document, not a component re-render with the original state.
    await page.goto("/signin");
    await page.goto(link);
    await submit(page, confirm, "verify", 400);
    await expect(page.getByRole("alert")).toHaveText(
      "The verification link is invalid.",
    );
    expect(confirmations).toBe(2);
    expect(exposed).toBe(false);
    page.off("request", observe);
    await signIn(page, account);
  },
);

// Effective contracts: SignInPage, ProfilePage, IAM sign-in/out and protected routes.
test(
  "deny, authenticate, revoke the other session and sign out",
  { tag: ["@E2E-04", "@E2E-05", "@E2E-06", "@E2E-07", "@E2E-08"] },
  async ({ actor }) => {
    const first = await actor();
    await first.goto("/profile");
    await first.waitForURL("**/signin");
    await protectedAccess(first);
    const account = await verifiedAccount(first);
    await signIn(first, { ...account, password: password() }, 401);
    await signIn(first, account);
    const second = await actor();
    await signIn(second, account);
    const revoke = button(second, "Revoke");
    await expect(revoke).toHaveCount(2);
    // The dialog distinguishes the two otherwise identical controls.
    const other = second
      .locator("div")
      .filter({
        has: revoke,
        hasNot: second.getByText("Current session", { exact: true }),
      })
      .filter({ has: second.getByText(/Last activity:/u) });
    const action = other.getByRole("button", { name: "Revoke", exact: true });
    await expect(action).toHaveCount(1);
    second.once("dialog", async (dialog) => {
      if (
        dialog.message() ===
        "Revoke this session? The associated device will be signed out."
      ) {
        await dialog.accept();
      } else {
        await dialog.dismiss();
      }
    });
    await action.click();
    await expect(revoke).toHaveCount(1);
    await protectedAccess(first);
    await protectedAccess(second, account);
    await signOut(second);
  },
);

async function ownSession(page: Page) {
  const session = await page.evaluate(async () => {
    const response = await fetch("/v1/iam/me/sessions", {
      cache: "no-store",
      redirect: "error",
    });
    const { data } = await response.json();
    if (
      response.status !== 200 ||
      !Array.isArray(data) ||
      data.length !== 1 ||
      data[0]?.isCurrent !== true
    ) {
      return null;
    }
    return data[0].sessionId as unknown;
  });
  check(typeof session === "string" && session.length > 0);
  return session;
}

// Effective GET /me/sessions: each account sees only its own active session.
test(
  "keep two account session lists independent",
  { tag: "@E2E-15" },
  async ({ actor }) => {
    const a = await actor();
    const b = await actor();
    const first = await verifiedAccount(a);
    const second = await verifiedAccount(b);
    await signIn(a, first);
    await signIn(b, second);
    const session = await ownSession(a);
    expect(session !== (await ownSession(b))).toBe(true);
    await signOut(b);
    await protectedAccess(a, first);
    expect((await ownSession(a)) === session).toBe(true);
  },
);
