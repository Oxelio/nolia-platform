import { DatabasePrerequisiteError } from "@architecture/postgres-runtime";

import { loadWorkerConfig } from "./config.js";
import { startWorker, workerDiagnostic } from "./worker.js";

const stopping = new AbortController();
const keepAlive = setInterval(() => undefined, 60_000);
const starting = Promise.resolve().then(() =>
  startWorker(loadWorkerConfig(), stopping.signal),
);

function stop(signal: NodeJS.Signals) {
  if (stopping.signal.aborted) {
    return;
  }
  stopping.abort();
  const watchdog = setTimeout(() => {
    workerDiagnostic("worker.shutdown_timeout");
    process.exit(1);
  }, 60_000);
  workerDiagnostic("worker.stopping", { signal });
  void starting
    .then(
      async (worker) => {
        try {
          await worker.close();
          workerDiagnostic("worker.stopped");
        } catch {
          workerDiagnostic("worker.shutdown_failed");
          process.exitCode = 1;
        }
      },
      () => undefined,
    )
    .finally(() => {
      clearInterval(keepAlive);
      clearTimeout(watchdog);
    });
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);
try {
  await starting;
} catch (error) {
  workerDiagnostic("worker.startup_failed", {
    prerequisite:
      error instanceof DatabasePrerequisiteError
        ? error.prerequisite
        : "configuration_or_composition",
  });
  process.exitCode = 1;
  clearInterval(keepAlive);
}
