import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  expect,
  type Page,
  type Response,
  test as base,
} from "@playwright/test";

import {
  type Checkpoint,
  checkpointType,
  type SignOutPhase,
} from "#fixture/checkpoints";
import { check } from "#fixture/isolation";
import { newMailbox, waitForMail } from "#fixture/mailbox";

type Actor = () => Promise<Page>;

// Every actor owns a different context, including two sessions of one account.
export const test = base.extend<{ actor: Actor }>({
  actor: async ({ browser, baseURL }, use) => {
    check(baseURL && /^https:\/\/localhost:\d+$/u.test(baseURL));
    check(readFileSync(join(homedir(), "origin"), "utf8") === baseURL);
    const pages = new Set<Page>();
    try {
      await use(async () => {
        const page = await browser.newPage({
          baseURL,
          locale: "en-US",
          ignoreHTTPSErrors: false,
        });
        pages.add(page);
        return page;
      });
    } finally {
      await Promise.all([...pages].map((page) => page.context().close()));
    }
  },
});

export function checkpoint(phase: Checkpoint) {
  test.info().annotations.push({ type: checkpointType, description: phase });
}

export const password = () => "A!b9" + randomUUID();
export interface Account {
  email: string;
  password: string;
}

export function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

export async function submit(
  page: Page,
  action: string,
  operation: string,
  status: number,
  onUnexpectedStatus?: (actual: number) => void,
) {
  const match = (reply: Response) =>
    reply.url() === new URL("/v1/iam/" + operation, page.url()).href &&
    reply.request().method() === "POST";
  const [response] = await Promise.all([
    page.waitForResponse(match),
    button(page, action).click(),
  ]);
  const actual = response.status();
  if (actual !== status) {
    onUnexpectedStatus?.(actual);
  }
  expect(actual).toBe(status);
  return response;
}

// Never return profile details, secrets or cookies in an assertion failure.
export async function protectedAccess(page: Page, account?: Account) {
  const expected = account?.email ?? null;
  const matches = await page.evaluate(async (email) => {
    const response = await fetch("/v1/iam/me", {
      cache: "no-store",
      redirect: "error",
    });
    const body = await response.json();
    return email === null
      ? response.status === 401 &&
          body.error?.code === "authentication.unauthorized" &&
          !("data" in body)
      : response.status === 200 &&
          body.data?.email === email &&
          body.data?.isEmailVerified === true;
  }, expected);
  expect(matches).toBe(true);
}

// The fresh installation offers both username and email. Let capabilities load
// before choosing email explicitly rather than relying on option order.
async function enterEmail(page: Page, email: string) {
  await page
    .getByRole("combobox", { name: "Identifier type" })
    .selectOption("email");
  await page.getByLabel("Sign-in identifier", { exact: true }).fill(email);
}

export async function register(page: Page) {
  const account = { email: newMailbox(), password: password() };
  await page.goto("/signup");
  await enterEmail(page, account.email);
  // SignUpPage nests the changing policy hint inside the password label.
  const primary = page.locator('input[name="password"]');
  const confirmation = page.getByLabel("Password confirmation", {
    exact: true,
  });
  await expect(primary).toHaveAttribute("autocomplete", "new-password");
  await expect(confirmation).toHaveAttribute("name", "passwordConfirmation");
  await primary.fill(account.password);
  await confirmation.fill(account.password);
  await submit(page, "Create account", "signup", 201);
  return account;
}

export async function mailLink(
  page: Page,
  account: Account,
  kind: "verify" | "recovery",
) {
  const verification = kind === "verify";
  const text = await waitForMail(
    account.email,
    verification ? "Please verify your email" : "Account recovery",
  );
  const prefix = verification ? "Open this link: " : "";
  const url = text.trim();
  const origin = process.env.E2E_ORIGIN;
  check(origin && new URL(page.url()).origin === origin);
  check(
    url.startsWith(
      prefix + origin + "/" + kind + (verification ? "#" : "?") + "token=",
    ),
  );
  const link = new URL(url.slice(prefix.length));
  const params = new URLSearchParams(
    verification ? link.hash.slice(1) : link.search,
  );
  const token = params.get("token");
  check(
    link.origin === origin &&
      link.pathname === "/" + kind &&
      params.size === 1 &&
      token &&
      /^[a-zA-Z0-9_-]+$/u.test(token),
  );
  check(verification ? !link.search : !link.hash);
  return link.href;
}

export async function verifiedAccount(page: Page) {
  const account = await register(page);
  await page.goto(await mailLink(page, account, "verify"));
  await submit(page, "Confirm my email address", "verify", 204);
  await expect(page.getByRole("status")).toHaveText(
    "Your email address has been verified successfully.",
  );
  return account;
}

export async function signIn(
  page: Page,
  account: Account,
  status: 204 | 401 | 202 = 204,
) {
  await page.goto("/signin");
  await enterEmail(page, account.email);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await submit(page, "Sign in", "signin", status);
  if (status === 204) {
    await page.waitForURL("**/profile");
    await protectedAccess(page, account);
    return;
  }
  if (status === 401) {
    await expect(page.getByRole("alert")).toHaveText(
      "Unable to sign in. Check your identifier and password, then try again.",
    );
  } else {
    await expect(
      page.getByLabel("Authenticator app or backup code"),
    ).toBeVisible();
  }
  await protectedAccess(page);
}

export async function signOut(
  page: Page,
  observe?: (phase: SignOutPhase) => void,
) {
  await submit(page, "Sign out", "signout", 204, () =>
    observe?.("unexpectedResponse"),
  );
  observe?.("navigation");
  await page.waitForURL("**/signin");
  observe?.("sessionRead");
  // React can reach /signin before the full document is replaced. Probe with the
  // same actor's cookies and fixture base URL, independent of either document.
  const response = await page.context().request.get("/v1/iam/me", {
    headers: { "cache-control": "no-store" },
    maxRedirects: 0,
  });
  try {
    const status = response.status();
    const body: { error?: { code?: unknown } } | null =
      status === 401 ? await response.json().catch(() => null) : null;
    const denied =
      status === 401 &&
      body !== null &&
      typeof body === "object" &&
      body.error?.code === "authentication.unauthorized" &&
      !("data" in body);
    if (!denied) {
      observe?.(
        status >= 200 && status < 300 ? "sessionSuccess" : "sessionMismatch",
      );
    }
    expect(denied).toBe(true);
  } finally {
    await response.dispose();
  }
}
