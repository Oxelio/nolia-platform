import { BlockList, isIP, SocketAddress } from "node:net";

import {
  parseAccessTokenKeys,
  parseOAuthIssuer,
} from "@architecture/iam-persistence-kysely/oauth-credentials";
import { protocolPath } from "@architecture/mcp-execution-contract";
import { mcpPath, parseMcpConfig } from "@architecture/mcp-resource";
import { z } from "zod";

export const metadataPath = "/.well-known/oauth-protected-resource/mcp";
const address = z
  .string()
  .refine((value) => !value.includes("%") && isIP(value) !== 0)
  .transform(
    (address) =>
      new SocketAddress({
        address,
        family: isIP(address) === 4 ? "ipv4" : "ipv6",
      }).address,
  );
const port = z.int().min(1).max(65_535);
const listener = z.strictObject({ address, port });
const filename = z.string().min(1);
const identity = z
  .string()
  .max(253)
  .regex(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u,
  );
const endpoint = z
  .url()
  .transform((value) => new URL(value))
  .refine(
    (url) =>
      url.protocol === "https:" &&
      url.pathname === protocolPath &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "",
  );

const gatewaySettings = z.strictObject({
  trustedProxyAddress: address,
  publicListen: listener,
  privateListen: listener,
  tls: z.strictObject({
    caFile: filename,
    certFile: filename,
    keyFile: filename,
  }),
  peer: z.strictObject({ identity, endpoint }),
});

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env) {
  const resource = parseMcpConfig(env["MCP_CONFIG"]);
  if (!resource) {
    return;
  }
  const issuer = parseOAuthIssuer(env["DELEGATED_OAUTH_ISSUER"]);
  if (!issuer || resource.resource !== issuer + mcpPath) {
    throw new Error("Invalid MCP resource configuration");
  }
  const settings = gatewaySettings.parse(
    JSON.parse(env["MCP_GATEWAY_CONFIG"] ?? ""),
  );
  const wildcard = new Set(["0.0.0.0", "::", "::ffff:0.0.0.0"]);
  if (
    settings.publicListen.port === settings.privateListen.port ||
    wildcard.has(settings.publicListen.address) ||
    wildcard.has(settings.privateListen.address)
  ) {
    throw new Error("Invalid MCP listener configuration");
  }
  const proxy = new BlockList();
  proxy.addAddress(
    settings.trustedProxyAddress,
    isIP(settings.trustedProxyAddress) === 4 ? "ipv4" : "ipv6",
  );
  const database = z
    .strictObject({
      host: z.string().min(1),
      port: port,
      database: z.string().min(1),
      user: z.string().min(1),
      password: z.string().min(1),
    })
    .parse({
      host: env["MCP_GATEWAY_DATABASE_HOST"],
      port: Number(env["MCP_GATEWAY_DATABASE_PORT"] ?? "5432"),
      database: env["MCP_GATEWAY_DATABASE_NAME"],
      user: env["MCP_GATEWAY_DATABASE_USER"],
      password: env["MCP_GATEWAY_DATABASE_PASSWORD"],
    });
  return {
    ...settings,
    issuer,
    host: new URL(issuer).host,
    resourceUri: resource.resource,
    database,
    tokenKeys: parseAccessTokenKeys(env["DELEGATED_OAUTH_ACCESS_TOKEN_KEYS"]),
    isTrustedProxy: (address: string) =>
      proxy.check(address, isIP(address) === 4 ? "ipv4" : "ipv6"),
  };
}

export type GatewayConfig = NonNullable<ReturnType<typeof loadGatewayConfig>>;
