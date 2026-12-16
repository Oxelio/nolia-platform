import { loadProtocolConfig } from "./config.js";
import { startProtocolRuntime } from "./runtime.js";

const starting = Promise.resolve().then(async () => {
  const config = loadProtocolConfig();
  if (!config) {
    console.info("mcp.disabled");
    return undefined;
  }
  const runtime = await startProtocolRuntime(config);
  console.info("mcp.started", { certificateExpiresAt: runtime.expiresAt });
  return runtime;
});

let stopping = false;
function stop() {
  if (stopping) {
    return;
  }
  stopping = true;
  const watchdog = setTimeout(() => {
    console.error("mcp.shutdown_timeout");
    process.exit(1);
  }, 15_000).unref();
  void starting
    .then((runtime) => runtime?.close())
    .catch(() => {
      console.error("mcp.shutdown_failed");
      process.exitCode = 1;
    })
    .finally(() => clearTimeout(watchdog));
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);
try {
  await starting;
} catch {
  console.error("mcp.startup_failed");
  process.exitCode = 1;
}
