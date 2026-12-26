import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type {
  FullResult,
  Reporter,
  Suite,
  TestCase,
} from "@playwright/test/reporter";

import { checkpointType, isCheckpoint } from "./checkpoints.ts";

// Use tags, not titles: a single journey can cover multiple design groups.
const group = /^@E2E-(?:0[1-9]|1[0-6])$/u;
const browsers = ["chromium", "firefox", "webkit"];

function outcome(test: TestCase) {
  const result = test.results.at(-1);
  if (test.outcome() === "flaky") {
    return "flaky";
  }
  if (!result) {
    return "missing";
  }
  if (result.status !== "passed") {
    return result.status;
  }
  if (
    test.expectedStatus !== "passed" ||
    test.results.length !== 1 ||
    result.retry !== 0
  ) {
    return "failed";
  }
  return "passed";
}

// Nothing from stdout, stderr, errors, attachments, filenames or titles
// reaches the parent. The CLI's own exit code remains independently binding.
export default class SummaryReporter implements Reporter {
  private tests: TestCase[] = [];
  printsToStdio() {
    return true;
  }
  onBegin(_config: unknown, suite: Suite) {
    this.tests = suite.allTests();
  }
  async onEnd(result: FullResult) {
    const expected = process.env.E2E_MATRIX === "1" ? browsers : ["chromium"];
    const covered = new Set<string>();
    const lines: string[] = [];
    let passed = result.status === "passed";
    for (const test of this.tests) {
      const browser = test.parent.project()?.name;
      const groups = test.tags.filter((tag) => group.test(tag));
      if (!browser || !expected.includes(browser) || !groups.length) {
        passed = false;
        continue;
      }
      const status = outcome(test);
      if (status !== "passed") {
        passed = false;
      }
      const duration = test.results.reduce(
        (sum, r) => sum + Math.max(0, Math.round(r.duration)),
        0,
      );
      const retries = Math.max(0, test.results.length - 1);
      for (const tag of groups) {
        const id = browser + " " + tag.slice(1);
        covered.add(id);
        lines.push(`${id} ${status} ${duration}ms retries=${retries}`);
      }
      if (status === "failed" || status === "timedOut") {
        const last = test.results
          .at(-1)
          ?.annotations.filter((a) => a.type === checkpointType)
          .at(-1)?.description;
        if (isCheckpoint(last)) {
          lines.push(`${browser} checkpoint ${last}`);
        }
      }
    }
    // An absent project or evidence group must not turn a partial run green.
    const missing = expected.length * 16 - covered.size;
    if (missing !== 0) {
      passed = false;
    }
    const status =
      !passed && result.status === "passed" ? "failed" : result.status;
    const skipped = this.tests.filter((t) => t.outcome() === "skipped").length;
    lines.push(
      `suite ${status} cases=${this.tests.length} missing=${missing} skipped=${skipped} duration=${Math.round(result.duration)}ms`,
    );
    const dir = process.env.E2E_PRIVATE_DIR;
    if (!dir) {
      throw new Error("Missing private output directory");
    }
    writeFileSync(join(dir, "summary.txt"), lines.join("\n") + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    return { status } as const;
  }
}
