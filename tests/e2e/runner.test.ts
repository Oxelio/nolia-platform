import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { Page, Response } from "@playwright/test";

import {
  backupSignOutCheckpoints,
  isCheckpoint,
  type SignOutPhase,
} from "./checkpoints.ts";
import { signOut } from "./journeys/actors.ts";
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

test("the parent independently rejects unlisted or contaminated checkpoints", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nolia-summary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "summary.txt");
  const totals = "suite failed cases=1 missing=14 skipped=0 duration=1ms";
  for (const phase of [canary, "preferences-open " + canary, "other"]) {
    writeFileSync(file, `chromium checkpoint ${phase}\n${totals}\n`);
    assert.throws(() => readSummary(file), { message: "Invalid E2E summary" });
  }
});

test("post-sign-out probe keeps the actor context without using the page document", async (t) => {
  const cases = [
    ["success", ["navigation", "sessionRead"]],
    ["response", ["unexpectedResponse"]],
    ["navigation", ["navigation"]],
    ["read", ["navigation", "sessionRead"]],
    ["accepted", ["navigation", "sessionRead", "sessionSuccess"]],
    ["redirect", ["navigation", "sessionRead", "sessionMismatch"]],
    ["wrong-code", ["navigation", "sessionRead", "sessionMismatch"]],
    ["protected-data", ["navigation", "sessionRead", "sessionMismatch"]],
    ["malformed", ["navigation", "sessionRead", "sessionMismatch"]],
  ] as const;
  for (const [outcome, expected] of cases) {
    await t.test(outcome, async () => {
      const phases: SignOutPhase[] = [];
      const interrupted = new Error("Synthetic failure");
      const reply = {
        url: () => origin + "/v1/iam/signout",
        request: () => ({ method: () => "POST" }),
        status: () => (outcome === "response" ? 400 : 204),
      } as Response;
      let click = false;
      let signedOut = false;
      let requests = 0;
      let reads = 0;
      let disposals = 0;
      const request = {
        get: async (target: string, options: unknown) => {
          assert.equal(target, "/v1/iam/me");
          assert.deepEqual(options, {
            headers: { "cache-control": "no-store" },
            maxRedirects: 0,
          });
          requests++;
          if (outcome === "read") {
            throw interrupted;
          }
          return {
            status: () => {
              if (outcome === "accepted") {
                return 200;
              }
              return outcome === "redirect" ? 302 : 401;
            },
            json: () => {
              reads++;
              if (outcome === "malformed") {
                return Promise.reject(new SyntaxError(canary));
              }
              const code =
                outcome === "wrong-code"
                  ? "authentication.other"
                  : "authentication.unauthorized";
              return Promise.resolve({
                error: { code },
                ...(outcome === "protected-data" ? { data: canary } : {}),
              });
            },
            dispose: () => {
              disposals++;
              return Promise.resolve();
            },
          };
        },
      };
      const page = {
        url: () => origin + "/profile",
        waitForResponse: async (match: (response: Response) => boolean) => {
          assert.ok(match(reply));
          return reply;
        },
        getByRole: (
          role: string,
          options: { name: string; exact: boolean },
        ) => {
          assert.equal(role, "button");
          assert.deepEqual(options, { name: "Sign out", exact: true });
          return {
            click: () => {
              click = true;
              return Promise.resolve();
            },
          };
        },
        waitForURL: async (target: string) => {
          assert.ok(click);
          assert.equal(target, "**/signin");
          if (outcome === "navigation") {
            throw interrupted;
          }
          signedOut = true;
        },
        context: () => {
          assert.ok(signedOut);
          return { request };
        },
        evaluate: () => assert.fail("The outgoing document is unavailable"),
      } as unknown as Page;
      const operation = signOut(page, (phase) => phases.push(phase));
      if (outcome === "success") {
        await operation;
      } else if (outcome === "navigation" || outcome === "read") {
        await assert.rejects(operation, (error) => error === interrupted);
      } else {
        await assert.rejects(
          operation,
          (error: unknown) =>
            error instanceof Error &&
            error.message.includes("toBe(") &&
            !error.message.includes(canary),
        );
      }
      assert.equal(requests, signedOut ? 1 : 0);
      assert.equal(disposals, signedOut && outcome !== "read" ? 1 : 0);
      assert.equal(
        reads,
        signedOut && !["read", "accepted", "redirect"].includes(outcome)
          ? 1
          : 0,
      );
      assert.deepEqual(phases, expected);
      for (const phase of phases) {
        assert.ok(isCheckpoint(backupSignOutCheckpoints[phase]));
      }
    });
  }
});

// No page or browser fixture: these temporary Playwright cases exercise only
// the runner and reporter; they are not discoverable as product evidence.
const groups = Array.from(
  { length: 16 },
  (_, index) => "@E2E-" + String(index + 1).padStart(2, "0"),
);
for (const scenario of [
  "pass",
  "fail",
  "timeout-checkpoint",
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
   test("${canary}",{tag:${JSON.stringify(tags)}},async({}, info)=>{
    info.annotations.push({type:"nolia-e2e-checkpoint",description:"${canary}"});
    if (${scenario === "fail" || scenario === "pass"}) {
      info.annotations.push({type:"nolia-e2e-checkpoint",description:"preferences-open"});
    }
    if (${scenario === "fail"}) {
      info.annotations.push({type:"nolia-e2e-checkpoint",description:"mfa-backup-http-error"});
    }
    if (${scenario === "timeout-checkpoint"}) {
      info.annotations.push({type:"nolia-e2e-checkpoint",description:"mfa-enrollment"});
      info.setTimeout(300);
      await new Promise(() => {});
    }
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
      assert.match(result.stdout, /cases=0 missing=16/);
    }
    if (scenario === "matrix") {
      assert.match(result.stdout, /cases=3 missing=0/);
    }
    if (scenario === "timeout-checkpoint") {
      assert.match(result.stdout, /E2E-01 timedOut/);
      assert.equal(
        result.stdout
          .split("\n")
          .filter((line) => line === "chromium checkpoint mfa-enrollment")
          .length,
        1,
      );
    } else if (scenario === "fail") {
      assert.equal(
        result.stdout
          .split("\n")
          .filter(
            (line) => line === "chromium checkpoint mfa-backup-http-error",
          ).length,
        1,
      );
    } else {
      assert.ok(!result.stdout.includes(" checkpoint "));
    }
    if (scenario === "fail") {
      assert.match(result.stdout, /E2E-01 failed/);
    }
  });
}
