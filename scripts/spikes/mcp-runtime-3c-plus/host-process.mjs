import { readFile } from "node:fs/promises";
import { startProtocolHost } from "./protocol.mjs";

process.once("message", async ({ ca, tlsIdentity, origins, appPath }) => {
  try {
    const appHtml = await readFile(appPath, "utf8");
    const server = await startProtocolHost({
      ca,
      tlsIdentity,
      origins,
      appHtml,
      observe: (event) => process.send({ event }),
    });
    process.send({ port: server.address().port, pid: process.pid });
    process.once("disconnect", () => {
      server.closeAllConnections();
      server.close();
    });
  } catch {
    process.send({ event: "startup-failed" });
    process.exitCode = 1;
    process.disconnect();
  }
});
