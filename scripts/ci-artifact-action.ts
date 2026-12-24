import { join } from "node:path";

import { verifyReadback } from "./ci-artifact-readback.ts";
import { isolatedReader, uploadIdentity } from "./ci-artifact-reader.ts";

const cancellation = new AbortController();
const cancel = () =>
  cancellation.abort(new Error("Coverage readback cancelled"));
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
try {
  const {
    LCOV_ID,
    LCOV_DIGEST,
    GITHUB_RUN_ATTEMPT,
    RUNNER_TEMP,
    GITHUB_WORKSPACE,
  } = process.env;
  const wanted = uploadIdentity(LCOV_ID, LCOV_DIGEST, GITHUB_RUN_ATTEMPT);
  if (!RUNNER_TEMP || !GITHUB_WORKSPACE) {
    throw new Error("Missing runner paths");
  }
  await verifyReadback({
    reference: join(GITHUB_WORKSPACE, "coverage", "lcov.info"),
    output: join(RUNNER_TEMP, "coverage-roundtrip"),
    read: (directory, signal) =>
      isolatedReader(
        new URL("./ci-artifact-action-worker.ts", import.meta.url),
        [
          String(wanted.id),
          wanted.digest,
          String(GITHUB_RUN_ATTEMPT),
          directory,
        ],
        signal,
      ),
    log: (line) => console.log(line),
    signal: cancellation.signal,
  });
} catch (error) {
  // The reader never forwards credentials, SDK messages or signed blob URLs.
  console.error(
    `Coverage readback failed: ${error instanceof Error ? error.message : "unknown failure"}`,
  );
  process.exitCode = 1;
} finally {
  process.removeListener("SIGINT", cancel);
  process.removeListener("SIGTERM", cancel);
}
