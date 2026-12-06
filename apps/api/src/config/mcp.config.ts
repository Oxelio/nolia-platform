import { BlockList, isIP } from "node:net";

import { mcpPath, parseMcpConfig } from "@architecture/mcp-resource";

export const mcpMetadataPath = "/.well-known/oauth-protected-resource/mcp";

export interface McpOptions {
  readonly issuer: string;
  readonly resourceUri: string;
  readonly host: string;
  readonly isTrustedProxy: (address: string) => boolean;
}

export function loadMcpOptions(
  raw: string | undefined,
  oauth: { issuer: string; trustProxy: boolean } | undefined,
): McpOptions | undefined {
  const config = parseMcpConfig(raw);
  if (!config) {
    return;
  }
  if (!oauth?.trustProxy || config.resource !== oauth.issuer + mcpPath) {
    throw new Error("Invalid MCP configuration");
  }
  const proxy = new BlockList();
  proxy.addAddress(
    config.trustedProxyAddress,
    isIP(config.trustedProxyAddress) === 4 ? "ipv4" : "ipv6",
  );
  return {
    issuer: oauth.issuer,
    resourceUri: config.resource,
    host: new URL(config.resource).host,
    isTrustedProxy: (address) =>
      proxy.check(address, isIP(address) === 4 ? "ipv4" : "ipv6"),
  };
}
