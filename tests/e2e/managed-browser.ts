import { chromium } from "@playwright/test";

/** Isolated optional witness; browser dependency belongs solely to the E2E workspace. */
export function launchManagedBrowser(executablePath: string, home: string) {
  return chromium.launch({
    executablePath,
    chromiumSandbox: true,
    env: { HOME: home, PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
  });
}
