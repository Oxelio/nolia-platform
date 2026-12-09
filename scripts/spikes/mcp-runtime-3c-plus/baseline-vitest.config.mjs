import { fileURLToPath } from "node:url";

export default {
  root: fileURLToPath(new URL("../../..", import.meta.url)),
  test: {
    include: ["scripts/spikes/mcp-runtime-3c-plus/baseline-route.test.mjs"],
  },
};
