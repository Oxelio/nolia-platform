import { BlockList, isIP } from "node:net";

import { mcpPath } from "@architecture/mcp-resource";
import { z } from "zod";

import type { OAuthOptions } from "./oauth.config.js";

export const mcpMetadataPath = "/.well-known/oauth-protected-resource/mcp";

const settings = z.discriminatedUnion("enabled", [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({
    enabled: z.literal(true),
    resource: z.string(),
    trustedProxyAddress: z
      .string()
      .refine((value) => !value.includes("%") && isIP(value) !== 0),
  }),
]);

export interface McpOptions {
  readonly issuer: string;
  readonly resourceUri: string;
  readonly host: string;
  readonly isTrustedProxy: (address: string) => boolean;
}

export function loadMcpOptions(
  raw: string | undefined,
  oauth: Pick<OAuthOptions, "issuer" | "trustProxy"> | undefined,
): McpOptions | undefined {
  if (raw === undefined) {
    return;
  }
  try {
    const config = settings.parse(JSON.parse(raw));
    if (!config.enabled) {
      return;
    }
    if (!oauth?.trustProxy || config.resource !== oauth.issuer + mcpPath) {
      throw new Error(
        "MCP requires the canonical OAuth issuer and trusted ingress",
      );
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
  } catch {
    throw new Error("Invalid MCP configuration");
  }
}
