import { join } from "node:path";

import { defineConfig } from "@playwright/test";

const { E2E_PRIVATE_DIR, E2E_SUITE, E2E_ORIGIN } = process.env;
if (!E2E_PRIVATE_DIR || !E2E_SUITE) {
  throw new Error("Use the E2E runner.");
}

export default defineConfig({
  testDir: E2E_SUITE,
  testMatch: "**/*.spec.ts",
  outputDir: join(E2E_PRIVATE_DIR, "results"),
  preserveOutput: "never",
  reporter: [["./summary.reporter.ts"]],
  captureGitInfo: { commit: false, diff: false },
  forbidOnly: true,
  failOnFlakyTests: true,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  globalTimeout: 15 * 60_000,
  use: {
    ...(E2E_ORIGIN ? { baseURL: E2E_ORIGIN } : {}),
    locale: "en-US",
    ignoreHTTPSErrors: false,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        launchOptions: { chromiumSandbox: true },
      },
    },
    { name: "firefox", use: { browserName: "firefox" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
