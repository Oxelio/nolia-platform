import { expect, it } from "vitest";

import { createMcpResource, mcpPath } from "./index.js";

it("declares the stable resource and its approved permissions", () => {
  const uri = `https://issuer.example.test${mcpPath}`;

  expect(createMcpResource(uri)).toEqual({
    id: "mcp",
    uri: "https://issuer.example.test/mcp",
    requiredClientPermissions: ["notifications.preferences.read"],
    permissions: [
      {
        code: "notifications.preferences.read",
        description: "Read notification preferences",
      },
      { code: "account.read", description: "Read account summary" },
      {
        code: "notifications.preferences.write",
        description: "Change notification preferences",
      },
    ],
  });
});
