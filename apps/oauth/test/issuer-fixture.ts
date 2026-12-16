import { once } from "node:events";

import type { ProtectedResource } from "@architecture/iam/domain";

import { buildOAuthServer } from "#app/server";
import { loadOAuthConfig } from "#config/oauth.config";

if (!process.send) {
  throw new Error("OAuth issuer fixture requires IPC");
}

let server: Awaited<ReturnType<typeof buildOAuthServer>> | undefined;
let closing: Promise<void> | undefined;

function close() {
  closing ??= (async () => {
    try {
      await server?.close();
    } catch {
      console.error("oauth.fixture_shutdown_failed");
      process.exitCode = 1;
    } finally {
      if (process.connected) {
        process.disconnect?.();
      }
    }
  })();
  return closing;
}

try {
  const [fixture] = (await once(process, "message")) as [
    { resources: readonly ProtectedResource[] },
  ];
  const config = loadOAuthConfig();
  server = await buildOAuthServer({ ...config, resources: fixture.resources });
  if (!process.connected) {
    await close();
  } else {
    process.once("disconnect", () => void close());
    process.on("message", (message) => {
      if (message === "shutdown") {
        void close();
      }
    });
    await server.listen({ port: 0, host: "127.0.0.1" });
    const address = server.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Missing OAuth fixture listener");
    }
    process.send({ port: address.port });
  }
} catch {
  console.error("oauth.fixture_startup_failed");
  process.exitCode = 1;
  await close();
}
