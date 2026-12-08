import { fileURLToPath } from "node:url";

export default {
  root: fileURLToPath(new URL("../../..", import.meta.url)),
  test: { include: ["scripts/spikes/mcp-runtime/route-differential.test.ts"] },
};
