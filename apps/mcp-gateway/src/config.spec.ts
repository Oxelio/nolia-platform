import { expect, it } from "vitest";

import { loadGatewayConfig } from "./config.js";

const issuer = "https://nolia.test";
const settings = {
  trustedProxyAddress: "127.0.0.1",
  publicListen: { address: "127.0.0.1", port: 3002 },
  privateListen: { address: "127.0.0.2", port: 3003 },
  tls: { caFile: "ca.pem", certFile: "cert.pem", keyFile: "key.pem" },
  peer: { identity: "mcp.peer", endpoint: "https://mcp.peer:3004/protocol" },
};

function environment(config: typeof settings = settings): NodeJS.ProcessEnv {
  return {
    MCP_CONFIG: JSON.stringify({ enabled: true, resource: issuer + "/mcp" }),
    MCP_GATEWAY_CONFIG: JSON.stringify(config),
    DELEGATED_OAUTH_ISSUER: issuer,
    DELEGATED_OAUTH_ACCESS_TOKEN_KEYS: JSON.stringify([
      Buffer.alloc(32, 1).toString("base64url"),
    ]),
    MCP_GATEWAY_DATABASE_HOST: "database",
    MCP_GATEWAY_DATABASE_NAME: "fixture",
    MCP_GATEWAY_DATABASE_USER: "fixture",
    MCP_GATEWAY_DATABASE_PASSWORD: "fixture-only",
  };
}

it("disables the listener without reading workload or database settings", () => {
  expect(loadGatewayConfig({})).toBeUndefined();
  expect(
    loadGatewayConfig({ MCP_CONFIG: '{"enabled":false}' }),
  ).toBeUndefined();
});

it("binds the configured routes and verifies the exact last-hop address", () => {
  const config = loadGatewayConfig(environment());
  expect(config?.isTrustedProxy("127.0.0.1")).toBe(true);
  expect(config?.isTrustedProxy("127.0.0.2")).toBe(false);
  expect(config?.peer.endpoint.pathname).toBe("/protocol");
  expect(config?.database.port).toBe(5432);

  const ipv6 = loadGatewayConfig(
    environment({
      ...settings,
      trustedProxyAddress: "0:0:0:0:0:0:0:1",
      privateListen: { ...settings.privateListen, address: "::ffff:127.0.0.2" },
    }),
  );
  expect(ipv6?.isTrustedProxy("::1")).toBe(true);
  expect(ipv6?.isTrustedProxy("::2")).toBe(false);
  expect(ipv6?.privateListen.address).toBe("::ffff:127.0.0.2");
});

it.each(["0.0.0.0", "0:0:0:0:0:0:0:0", "::ffff:0.0.0.0", "::ffff:0:0"])(
  "refuses wildcard listener address %s",
  (address) => {
    expect(() =>
      loadGatewayConfig(
        environment({
          ...settings,
          publicListen: { ...settings.publicListen, address },
        }),
      ),
    ).toThrow("Invalid MCP listener configuration");
    expect(() =>
      loadGatewayConfig(
        environment({
          ...settings,
          privateListen: { ...settings.privateListen, address },
        }),
      ),
    ).toThrow("Invalid MCP listener configuration");
  },
);

it("refuses ambiguous listener configuration and inconsistent resource identity", () => {
  expect(() =>
    loadGatewayConfig(
      environment({
        ...settings,
        privateListen: {
          ...settings.privateListen,
          port: settings.publicListen.port,
        },
      }),
    ),
  ).toThrow("Invalid MCP listener configuration");
  expect(() =>
    loadGatewayConfig({
      ...environment(),
      DELEGATED_OAUTH_ISSUER: "https://different.test",
    }),
  ).toThrow("Invalid MCP resource configuration");
});

it.each([
  "http://mcp.peer:3004/protocol",
  "https://mcp.peer:3004/other",
  "https://mcp.peer:3004/protocol?route=other",
])("refuses a peer URL outside the fixed private route", (endpoint) => {
  expect(() =>
    loadGatewayConfig(
      environment({
        ...settings,
        peer: { ...settings.peer, endpoint },
      }),
    ),
  ).toThrow();
});
