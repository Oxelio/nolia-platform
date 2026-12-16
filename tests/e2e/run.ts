import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { withFixture } from "./fixture.ts";
import { modes, readSummary, runSuite } from "./runner.ts";

const privateDir = join(import.meta.dirname, ".private");
const report = join(privateDir, "summary.txt");

async function main(command: string | undefined) {
  if (process.argv.length !== 3) {
    throw new Error();
  }
  if (command === "report") {
    process.stdout.write(readSummary(report));
    return;
  }
  const mode =
    command === "fixture" ? command : modes.find((value) => value === command);
  if (
    !mode ||
    Object.keys(process.env).some((k) => k.startsWith("E2E_")) ||
    (process.env.CI && mode !== "headless")
  ) {
    throw new Error();
  }
  const evidence =
    !process.env.CI &&
    mode !== "fixture" &&
    mode !== "ui" &&
    mode !== "codegen";
  if (evidence) {
    rmSync(report, { force: true });
  }
  if (mode === "ui" || mode === "codegen") {
    console.warn(
      "Local diagnostics may contain sensitive synthetic data. Do not retain or upload.",
    );
  }
  const result = await withFixture((fixture) =>
    runSuite(
      mode,
      join(import.meta.dirname, "journeys"),
      fixture.origin,
      fixture,
    ),
  );
  if (evidence) {
    mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    writeFileSync(report, result.summary, { flag: "wx", mode: 0o600 });
  }
  process.stdout.write(result.summary);
  process.exitCode = result.exitCode;
}

main(process.argv[2]).catch((error: unknown) => {
  const safe =
    error instanceof Error &&
    /^E2E [a-z]+ failed \(nolia-e2e-[a-f0-9]{24}\)\.$/u.test(error.message);
  console.error(
    safe ? error.message : "E2E runner failed or report unavailable.",
  );
  process.exitCode = 1;
});
