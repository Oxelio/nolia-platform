import { describe, expect, it } from "vitest";

import { parseMcpConfig } from "./mcp-config.js";

const enabled = {
  enabled: true,
  resource: "https://issuer.example.test/mcp",
  trustedProxyAddress: "192.0.2.1",
};

describe("parseMcpConfig", () => {
  it("returns no settings when MCP is unset or disabled", () => {
    expect(parseMcpConfig(undefined)).toBeUndefined();
    expect(parseMcpConfig('{"enabled":false}')).toBeUndefined();
  });

  it.each(["192.0.2.1", "2001:db8::1"])(
    "preserves the enabled settings with proxy address %s",
    (trustedProxyAddress) => {
      const settings = { ...enabled, trustedProxyAddress };

      expect(parseMcpConfig(JSON.stringify(settings))).toEqual(settings);
    },
  );

  it.each([
    ["malformed JSON", '{"enabled":true'],
    ["an invalid discriminator", '{"enabled":"true"}'],
    ["unknown fields", '{"enabled":false,"extra":"canary"}'],
    ["missing resource", JSON.stringify({ ...enabled, resource: undefined })],
    [
      "a scoped proxy address",
      JSON.stringify({ ...enabled, trustedProxyAddress: "fe80::1%eth0" }),
    ],
    [
      "a proxy address range",
      JSON.stringify({ ...enabled, trustedProxyAddress: "192.0.2.0/24" }),
    ],
  ])("rejects %s without exposing the configuration", (_name, raw) => {
    expect(() => parseMcpConfig(raw)).toThrow(/^Invalid MCP configuration$/u);
  });
});
