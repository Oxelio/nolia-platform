import { DatabasePrerequisiteError } from "@architecture/postgres-runtime";

import { loadGatewayConfig } from "./config.js";
import { initializeExecution } from "./execution.js";
import { startGateway } from "./server.js";
import { loadIdentity } from "./transport.js";

const stopping = new AbortController();
const starting = Promise.resolve().then(async () => {
  const config = loadGatewayConfig();
  if (!config) {
    console.info("mcp_gateway.disabled");
    return;
  }
  const tls = await loadIdentity(config.tls);
  const execution = await initializeExecution(config);
  try {
    if (stopping.signal.aborted) {
      await execution.close();
      return;
    }
    const gateway = await startGateway(config, tls, execution.execute);
    console.info("mcp_gateway.started");
    return async () => {
      try {
        await gateway.close();
      } finally {
        await execution.close();
      }
    };
  } catch (error) {
    await execution.close();
    throw error;
  }
});

function stop() {
  if (stopping.signal.aborted) {
    return;
  }
  stopping.abort();
  const watchdog = setTimeout(() => {
    console.error("mcp_gateway.shutdown_timeout");
    process.exit(1);
  }, 15_000);
  void starting
    .then(
      (close) => close?.(),
      () => undefined,
    )
    .catch(() => {
      console.error("mcp_gateway.shutdown_failed");
      process.exitCode = 1;
    })
    .finally(() => clearTimeout(watchdog));
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);
try {
  await starting;
} catch (error) {
  console.error("mcp_gateway.startup_failed", {
    prerequisite:
      error instanceof DatabasePrerequisiteError
        ? error.prerequisite
        : "configuration_or_composition",
  });
  process.exitCode = 1;
}
