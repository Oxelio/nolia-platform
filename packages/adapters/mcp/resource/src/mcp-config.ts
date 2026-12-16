import { z } from "zod";

const settings = z.discriminatedUnion("enabled", [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({
    enabled: z.literal(true),
    resource: z.string(),
  }),
]);

export function parseMcpConfig(raw: string | undefined) {
  if (raw === undefined) {
    return;
  }
  try {
    const config = settings.parse(JSON.parse(raw));
    return config.enabled ? config : undefined;
  } catch {
    throw new Error("Invalid MCP configuration");
  }
}
