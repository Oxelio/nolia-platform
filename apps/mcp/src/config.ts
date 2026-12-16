import { isIP } from "node:net";

import { consumePath } from "@architecture/mcp-execution-contract";
import { z } from "zod";

const dnsLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const dnsIdentity = z
  .string()
  .max(253)
  .regex(new RegExp(String.raw`^${dnsLabel}(?:\.${dnsLabel})*$`, "u"))
  .refine((value) => isIP(value) === 0);

function isCanonicalHttpsUrl(value: string, path: string) {
  const url = URL.parse(value);
  return url?.protocol === "https:" && value === url.origin + path;
}

const privateFiles = z
  .string()
  .min(1)
  .refine((path) => !path.includes("\0"));
const httpsEndpoint = z
  .string()
  .refine((value) => isCanonicalHttpsUrl(value, consumePath))
  .transform((value) => new URL(value));
const configSchema = z.strictObject({
  issuer: z.string().refine((value) => isCanonicalHttpsUrl(value, "")),
  listen: z.strictObject({
    address: z
      .string()
      .refine((value) => isIP(value) !== 0 && !value.includes("%")),
    port: z.number().int().min(1).max(65_535),
  }),
  tls: z.strictObject({
    caFile: privateFiles,
    certFile: privateFiles,
    keyFile: privateFiles,
  }),
  origins: z
    .array(z.strictObject({ identity: dnsIdentity, endpoint: httpsEndpoint }))
    .min(1)
    .refine(
      (origins) =>
        new Set(origins.map(({ identity }) => identity)).size ===
          origins.length &&
        new Set(origins.map(({ endpoint }) => endpoint.href)).size ===
          origins.length,
    ),
});

export type ProtocolConfig = z.infer<typeof configSchema>;

export function loadProtocolConfig(
  env: NodeJS.ProcessEnv = process.env,
): ProtocolConfig | undefined {
  const raw = env["MCP_PROTOCOL_CONFIG"];
  if (raw === undefined || raw === "") {
    return undefined;
  }
  try {
    return configSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error("Invalid MCP protocol configuration");
  }
}
