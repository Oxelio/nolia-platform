import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { check, Witness } from "./wire.mjs";
import {
  focus,
  frozen,
  git,
  identify,
  interrupt,
  root,
  setup,
} from "./checkout.mjs";
import { matrix, sameFault } from "./matrix.mjs";

const fields = new Set(
  (
    "git.object git.clone git.checkout git.revision git.dirty verifier.changed verifier.staged tool.pnpm tool.pnpm-version tool.vitest-location " +
    "setup.frozen-install setup.workspace-exports focus.baseline focus.missing focus.report focus.tests " +
    "driver.execution driver.api.not-evaluated driver.web.not-evaluated execution.arguments execution.platform execution.interrupted execution.prerequisite " +
    "cleanup.fastify cleanup.ipc cleanup.checkouts cleanup.process-group cleanup.fault ipc.size ipc.packet port.signup port.session port.preferences-get port.preferences-put port.calls " +
    "producer.status producer.media producer.empty-put producer.userId producer.enabled producer.error-code form.field form.submit form.service-calls " +
    "request.target request.media request.payload request.credentials request.match request.discovery request.count request.consumption wire.204-bytes service.rejected " +
    "signup.userId signup.error-code signup.feedback preferences.enabled preferences.list preferences.put-result preferences.put-parse " +
    "control.count control.observation control.undetected control.unknown capture.count comparison.anchor comparison.observed comparison.triage"
  ).split(" "),
);
const types = new Set([
  "unknown",
  "undefined",
  "null",
  "array",
  "object",
  "boolean",
  "number",
  "string",
  "mismatch",
  "match",
]);
function safeObserved(value) {
  return types.has(value) ||
    (Number.isInteger(value) && value >= 100 && value <= 599)
    ? value
    : "unknown";
}
const report = (data) => console.log(JSON.stringify(data));
async function run() {
  check(process.platform !== "win32", "execution.platform");
  const pins = process.argv.slice(2);
  check(pins.length === 3 && pins[0] !== pins[1], "execution.arguments");
  pins.forEach(identify);
  const [B, C, V] = pins;
  const digests = frozen(V);
  const seed = "public-contract-pilot-v1";
  // Identical synthetic inputs across revisions; expectations are not learned from producer output.
  const derive = (k) =>
    createHash("sha256")
      .update(seed + ":" + k)
      .digest("hex");
  const fixture = {
    userId: randomUUID(),
    email: derive("login").slice(0, 14) + "@example.invalid",
    password: derive("password").slice(0, 24),
    channel: "email",
  };
  report({
    stage: "identity",
    B,
    C,
    V,
    seed,
    node: process.version,
    platform: process.platform,
    git: git(root, "--version").toString().trim(),
    digests,
  });
  const area = mkdtempSync(join(tmpdir(), "nolia-pc-")); // private mode 0700, for both checkouts
  let round;
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const checkouts = {};
    for (const [side, revision] of Object.entries({ B, C })) {
      const { dir, info } = await setup(area, side, revision, V);
      checkouts[side] = dir;
      report({ stage: "setup", side, ...info });
      const existing = await focus(dir);
      report({ stage: "existing", side, ...existing });
      check(
        Object.values(existing).every((group) => group.passed),
        "focus.baseline",
      );
    }
    let requests;
    for (round of ["cold", "warm"]) {
      const start = performance.now();
      requests = await matrix(checkouts, fixture, (row) =>
        report({ round, ...row }),
      );
      report({
        stage: "matrix",
        round,
        ms: Math.round(performance.now() - start),
      });
    }
    const comparison = await sameFault(checkouts.C, fixture, requests);
    report(comparison);
    // An existing failure needs attribution, not automatic deferral.
    check(comparison.existingMissed, "comparison.triage");
  } finally {
    try {
      rmSync(area, { recursive: true, force: true, maxRetries: 3 });
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    }
    check(!existsSync(area), "cleanup.checkouts");
    report({ stage: "cleanup", checkouts: "removed", ipc: "closed" });
  }
  report({
    stage: "disposition",
    recommendation: "keep-opt-in",
    knownCompatibleAlarms: 0,
    limitation:
      "two synthetic seams; historical commits and hosted clients not evaluated",
  });
}
run().catch((error) => {
  report({
    stage: "not-evaluated-or-mismatch",
    field:
      error instanceof Witness && fields.has(error.field)
        ? error.field
        : "execution.prerequisite",
    observed: safeObserved(
      error instanceof Witness ? error.observed : "unknown",
    ),
  });
  process.exitCode = 1;
});
