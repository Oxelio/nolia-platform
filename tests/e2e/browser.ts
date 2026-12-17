import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { chromium } from "@playwright/test";

// 'page.pause' provides Playwright Inspector recording without the CLI's
// default unsandboxed Chromium launch. No generated source is persisted.
const origin = process.env.E2E_ORIGIN;
if (
  !origin ||
  readFileSync(join(homedir(), "origin"), "utf8") !== origin ||
  !/^https:\/\/localhost:\d+$/u.test(origin)
) {
  throw new Error("Missing fixture");
}
const record = process.argv[2] === "codegen";
const browser = await chromium.launch({
  chromiumSandbox: true,
  headless: !record,
});
try {
  const page = await browser.newPage({
    locale: "en-US",
    ignoreHTTPSErrors: false,
  });
  const response = await page.goto(origin);
  if (response?.status() !== 200 || !(await response.securityDetails())) {
    throw new Error("Web HTTPS unavailable");
  }
  const status = await page.evaluate(
    async () => (await fetch("/v1/iam/password-policy")).status,
  );
  if (status !== 200) {
    throw new Error("API unavailable");
  }
  if (record) {
    await page.pause();
  }
} finally {
  await browser.close();
}
