import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { modes, readSummary, runSuite } from "./runner.ts";

const privateDir = join(import.meta.dirname, ".private");
const report = join(privateDir, "summary.txt");

// Only the owned fixture (#274) may supply an origin. Never accept a CLI URL,
// an environment override or a persistent development instance.
async function main(
  command: string | undefined,
  fixture?: { origin: string; signal: AbortSignal },
) {
  if (command === "report") {
    process.stdout.write(readSummary(report));
    return;
  }
  const mode = modes.find((value) => value === command);
  if (
    !mode ||
    process.argv.length !== 3 ||
    (process.env.CI && mode !== "headless")
  ) {
    throw new Error("Unsupported E2E command");
  }
  if (!fixture) {
    console.error("E2E fixture unavailable (#274); no product tests executed.");
    process.exitCode = 1;
    return;
  }
  const result = await runSuite(
    mode,
    join(import.meta.dirname, "journeys"),
    fixture.origin,
    fixture.signal,
  );
  if (!process.env.CI && mode !== "ui" && mode !== "codegen") {
    mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    writeFileSync(report, result.summary, { mode: 0o600 });
  }
  process.stdout.write(result.summary);
  process.exitCode = result.exitCode;
}

main(process.argv[2]).catch(() => {
  console.error("E2E runner failed or report unavailable.");
  process.exitCode = 1;
});
