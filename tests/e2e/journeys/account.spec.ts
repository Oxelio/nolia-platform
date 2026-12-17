import { expect, type Frame, type Page, type Request } from "@playwright/test";

import { check } from "#fixture/isolation";

import {
  button,
  checkpoint,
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
    const target = await ownSession(first);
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
    // The pending button is renamed before the server has revoked anything.
    const endpoint = new URL("/v1/iam/me/sessions/" + target, second.url());
    const [revocation] = await Promise.all([
      second.waitForResponse(
        (reply) =>
          reply.request().method() === "DELETE" &&
          reply.url() === endpoint.href,
      ),
      action.click(),
    ]);
    expect(revocation.status()).toBe(204);
    await expect(
      second.getByText("The session was revoked.", { exact: true }),
    ).toBeVisible();
    await expect(second.getByText(/Last activity:/u)).toHaveCount(1);
    await expect(
      second.getByText("Current session", { exact: true }),
    ).toBeVisible();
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

// NotificationsPage defaults an unconfigured channel to enabled. Check a
// fresh server read as well as the UI: an optimistic checkbox is not evidence.
async function emailPreference(page: Page, enabled: boolean) {
  checkpoint("preferences-open");
  const endpoint = new URL("/v1/notifications/preferences", page.url());
  const signInURL = new URL("/signin", endpoint).href;
  const observeRedirect = (frame: Frame) => {
    if (frame === page.mainFrame() && frame.url() === signInURL) {
      checkpoint("preferences-redirect-signin");
    }
  };
  page.on("framenavigated", observeRedirect);
  const [reply] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url() === endpoint.href,
    ),
    page.goto("/notifications"),
  ]).finally(() => page.off("framenavigated", observeRedirect));
  checkpoint("preferences-data");
  expect(reply.status()).toBe(200);
  const body = await reply.json().catch(() => null);
  check(Array.isArray(body?.data));
  const rows = body.data.filter(
    (row: { channel: string }) => row.channel === "email",
  );
  expect(
    rows.length === 0
      ? enabled
      : rows.length === 1 && rows[0].enabled === enabled,
  ).toBe(true);
  checkpoint("preferences-control");
  const email = page.getByRole("checkbox", { name: "Email", exact: true });
  await expect(email).toBeChecked({ checked: enabled });
  return email;
}

// Effective session lists and notification preferences are scoped to each account.
test(
  "keep two account session lists and preferences independent",
  { tag: "@E2E-15" },
  async ({ actor }) => {
    checkpoint("isolation-accounts");
    const a = await actor();
    const b = await actor();
    const first = await verifiedAccount(a);
    const second = await verifiedAccount(b);
    await signIn(a, first);
    await signIn(b, second);
    checkpoint("isolation-sessions");
    const session = await ownSession(a);
    expect(session !== (await ownSession(b))).toBe(true);
    const email = await emailPreference(a, true);
    await emailPreference(b, true);
    checkpoint("preferences-update");
    const endpoint = new URL("/v1/notifications/preferences/email", a.url());
    const [update] = await Promise.all([
      a.waitForResponse(
        (reply) =>
          reply.request().method() === "PUT" && reply.url() === endpoint.href,
      ),
      email.click(),
    ]);
    expect(update.status()).toBe(204);
    await expect(email).not.toBeChecked();
    await emailPreference(a, false);
    await emailPreference(b, true);
    checkpoint("isolation-signout");
    await b.goto("/profile");
    await signOut(b);
    await protectedAccess(a, first);
    expect((await ownSession(a)) === session).toBe(true);
  },
);
