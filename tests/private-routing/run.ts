import assert from "node:assert/strict";
import { parseArgs } from "node:util";

import { chromium } from "@playwright/test";

import { positiveControls } from "./controls.ts";
import { at, draftMark, factMark } from "./fixtures/catalogue.ts";
import { identify, qualifyHost } from "./identity.ts";
import { journeys, verifySandbox } from "./journey.ts";
import { serve } from "./server.ts";

const { values } = parseArgs({
  options: {
    candidate: { type: "string" },
    "pr-head": { type: "string" },
    base: { type: "string" },
    assets: { type: "string" },
    fixtures: { type: "string" },
    demo: { type: "boolean" },
  },
});
async function main() {
  assert.ok(values.assets, "Pass --assets apps/ai-workspace-web/dist");
  if (values.demo) {
    const site = await serve(values.assets, Date.now());
    console.log("Synthetic preview: " + site.origin + "/fixture/verified");
    console.log(
      "Use only invented text. Named resource: " +
        factMark +
        "; allow Desk and Plan, choose Explore or Plan. Evidence expires in one minute. Stop with Ctrl+C. This preview is not acceptance.",
    );
    process.once("SIGINT", () => {
      void site.close();
    });
    return;
  }
  assert.ok(
    values.candidate && values["pr-head"] && values.base && values.fixtures,
    "Supply all three candidate identities, assets and fixtures",
  );
  const hashes = identify(
    values.candidate,
    values["pr-head"],
    values.base,
    values.assets,
    values.fixtures,
  );
  qualifyHost();
  console.log(
    JSON.stringify({
      candidate: values.candidate,
      head: values["pr-head"],
      base: values.base,
      node: process.version,
      platform: process.platform,
      assets: hashes,
    }),
  );
  console.log("PASS host identity and loopback-only network interfaces/routes");
  const site = await serve(values.assets, at);
  try {
    const browser = await chromium.launch({
      channel: "chromium",
      headless: true,
      chromiumSandbox: true,
    });
    try {
      const context = await browser.newContext();
      try {
        const p = await context.newPage();
        await verifySandbox(await context.newCDPSession(p), p);
      } finally {
        await context.close();
      }
      console.log("PASS active Chromium sandbox: " + browser.version());
      await positiveControls(browser, site.origin, [draftMark, factMark]);
      await journeys(browser, site.origin);
      console.log(
        "PASS all implemented controls and journeys. Independent QA must review the exact candidate and any outstanding evidence.",
      );
    } finally {
      await browser.close();
    }
  } finally {
    await site.close();
  }
}
main().catch((e) => {
  console.error(
    "NOT DEMONSTRATED: " +
      (e instanceof Error ? e.message : "qualification failed"),
  );
  process.exitCode = 1;
});
