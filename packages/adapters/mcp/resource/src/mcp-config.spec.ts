import { describe, expect, it } from "vitest";

import { parseMcpConfig } from "./mcp-config.js";

const enabled = {
  enabled: true,
  resource: "https://issuer.example.test/mcp",
};

describe("parseMcpConfig", () => {
  it("returns no settings when MCP is unset or disabled", () => {
    expect(parseMcpConfig(undefined)).toBeUndefined();
    expect(parseMcpConfig('{"enabled":false}')).toBeUndefined();
  });

  it("preserves the enabled resource declaration", () => {
    expect(parseMcpConfig(JSON.stringify(enabled))).toEqual(enabled);
  });

  it.each([
    ["malformed JSON", '{"enabled":true'],
    ["an invalid discriminator", '{"enabled":"true"}'],
    ["unknown fields", '{"enabled":false,"extra":"canary"}'],
    ["missing resource", JSON.stringify({ ...enabled, resource: undefined })],
    [
      "the obsolete shared proxy field",
      JSON.stringify({ ...enabled, trustedProxyAddress: "192.0.2.1" }),
    ],
  ])("rejects %s without exposing the configuration", (_name, raw) => {
    expect(() => parseMcpConfig(raw)).toThrow(/^Invalid MCP configuration$/u);
  });
});
