import { DatabasePrerequisiteError } from "@architecture/postgres-runtime";

import { loadOAuthConfig } from "./config/oauth.config.js";
import { buildOAuthServer } from "./server.js";

const stopping = new AbortController();
const starting = Promise.resolve().then(async () => {
  const config = loadOAuthConfig();
  const server = await buildOAuthServer(config);
  try {
    if (!stopping.signal.aborted) {
      await server.listen({
        host: config.listenAddress ?? "0.0.0.0",
        port: config.port,
      });
      console.info("oauth.started");
    }
    return server;
  } catch (error) {
    try {
      await server.close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "OAuth listen and cleanup failed",
      );
    }
    throw error;
  }
});

function stop(signal: NodeJS.Signals) {
  if (stopping.signal.aborted) {
    return;
  }
  stopping.abort();
  const watchdog = setTimeout(() => {
    console.error("oauth.shutdown_timeout");
    process.exit(1);
  }, 15_000);
  console.info("oauth.stopping", { signal });
  void starting
    .then(
      async (server) => {
        try {
          await server.close();
          console.info("oauth.stopped");
        } catch {
          console.error("oauth.shutdown_failed");
          process.exitCode = 1;
        }
      },
      () => undefined,
    )
    .finally(() => clearTimeout(watchdog));
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);
try {
  await starting;
} catch (error) {
  console.error("oauth.startup_failed", {
    prerequisite:
      error instanceof DatabasePrerequisiteError
        ? error.prerequisite
        : "configuration_or_composition",
  });
  process.exitCode = 1;
}
