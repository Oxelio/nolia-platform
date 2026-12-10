import { BlockList, isIP, SocketAddress } from "node:net";

import {
  parseAccessTokenKeys,
  parseOAuthIssuer,
} from "@architecture/iam-persistence-kysely/oauth-credentials";
import { protocolPath } from "@architecture/mcp-execution-contract";
import { mcpPath, parseMcpConfig } from "@architecture/mcp-resource";
import { z } from "zod";

export const metadataPath = "/.well-known/oauth-protected-resource/mcp";
const wildcardAddresses = new BlockList();
// Node also matches the IPv4 wildcard against its IPv4-mapped IPv6 forms.
wildcardAddresses.addAddress("0.0.0.0", "ipv4");
wildcardAddresses.addAddress("::", "ipv6");

function addressFamily(address: string) {
  return isIP(address) === 4 ? "ipv4" : "ipv6";
}

const address = z
  .string()
  .refine((value) => !value.includes("%") && isIP(value) !== 0)
  .transform(
    (address) =>
      new SocketAddress({
        address,
        family: addressFamily(address),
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
  const { publicListen, privateListen } = settings;
  if (
    publicListen.port === privateListen.port ||
    [publicListen, privateListen].some(({ address }) =>
      wildcardAddresses.check(address, addressFamily(address)),
    )
  ) {
    throw new Error("Invalid MCP listener configuration");
  }
  const proxy = new BlockList();
  proxy.addAddress(
    settings.trustedProxyAddress,
    addressFamily(settings.trustedProxyAddress),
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
      proxy.check(address, addressFamily(address)),
  };
}

export type GatewayConfig = NonNullable<ReturnType<typeof loadGatewayConfig>>;
