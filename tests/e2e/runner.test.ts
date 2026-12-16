import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { argumentsFor, modes, readSummary, runSuite } from "./runner.ts";

const canary = "SECRET-email-token-cookie-password-otp";
const origin = "https://localhost:12345";
const root = import.meta.dirname;

test("fixture-dependent commands refuse unowned origins", () => {
  for (const mode of modes) {
    const child = spawnSync(process.execPath, [join(root, "run.ts"), mode], {
      encoding: "utf8",
      env: { ...process.env, E2E_ORIGIN: canary },
    });
    assert.equal(child.status, 1);
    assert.ok(!(child.stdout + child.stderr).includes(canary));
  }
  assert.deepEqual(argumentsFor("codegen", origin).slice(-2), [
    "codegen",
    origin,
  ]);
  assert.ok(argumentsFor("headed", origin).includes("--headed"));
  assert.ok(argumentsFor("ui", origin).includes("--ui"));
  assert.ok(!argumentsFor("matrix", origin).includes("--project=chromium"));
});

test("reject external origins, plain HTTP and URL credentials before launch", async () => {
  for (const value of [
    "https://example.test:12345",
    "http://localhost:12345",
    "https://user@localhost:12345",
  ]) {
    await assert.rejects(runSuite("headless", root, value), /HTTPS loopback/);
  }
});

test("reject malformed summaries before viewing", () => {
  assert.throws(() => readSummary(import.meta.filename), /Invalid E2E summary/);
});

// No page or browser fixture: these temporary Playwright cases exercise only
// the runner and reporter; they are not discoverable as product evidence.
const groups = Array.from(
  { length: 15 },
  (_, index) => "@E2E-" + String(index + 1).padStart(2, "0"),
);
for (const scenario of [
  "pass",
  "fail",
  "skip",
  "missing",
  "zero",
  "expected-failure",
  "matrix",
]) {
  test("synthetic Playwright: " + scenario, { timeout: 45_000 }, (t) => {
    const dir = mkdtempSync(join(root, ".runner-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const tags = scenario === "missing" ? groups.slice(1) : groups;
    const source = `
   import {test, expect} from "@playwright/test";
   test("${canary}",{tag:${JSON.stringify(tags)}},async()=>{
    console.log("${canary}");
    console.error("${canary}");
    test.skip(${scenario === "skip"},"${canary}");
    test.fail(${scenario === "expected-failure"},"${canary}");
    expect("${canary}").toEqual("${scenario === "fail" || scenario === "expected-failure" ? "wrong" : canary}");
   });
  `;
    if (scenario !== "zero") {
      writeFileSync(join(dir, "probe.spec.ts"), source);
    }
    const mode = scenario === "matrix" ? "matrix" : "headless";
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import {runSuite} from "./runner.ts";
      const result = await runSuite(process.argv[1], process.argv[2], process.argv[3]);
      process.stdout.write(result.summary);
      process.exitCode = result.exitCode;
    `,
        mode,
        dir,
        origin,
      ],
      { cwd: root, encoding: "utf8", timeout: 35_000 },
    );
    assert.equal(
      result.status,
      scenario === "pass" || scenario === "matrix" ? 0 : 1,
    );
    assert.ok(!(result.stdout + result.stderr).includes(canary));
    assert.match(result.stdout, /suite (passed|failed) cases=/);
    if (scenario === "skip") {
      assert.match(result.stdout, /skipped=1/);
    }
    if (scenario === "missing") {
      assert.match(result.stdout, /missing=1 /);
    }
    if (scenario === "zero") {
      assert.match(result.stdout, /cases=0 missing=15/);
    }
    if (scenario === "matrix") {
      assert.match(result.stdout, /cases=3 missing=0/);
    }
    if (scenario === "fail") {
      assert.match(result.stdout, /E2E-01 failed/);
    }
  });
}
