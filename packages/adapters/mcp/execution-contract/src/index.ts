import { z } from "zod";

export const notificationChannels = ["email", "slack", "sms"] as const;
export const emptyArguments = z.strictObject({});
export const preferenceState = z.strictObject({
  channel: z.enum(notificationChannels),
  enabled: z.boolean(),
});
export const preferenceSnapshot = z.strictObject({
  preferences: z
    .array(preferenceState)
    .length(notificationChannels.length)
    .refine(
      (items) =>
        new Set(items.map(({ channel }) => channel)).size === items.length,
    ),
  canChange: z.boolean(),
});
export const accountSummary = z.strictObject({
  identifier: z.string(),
  emailVerified: z.boolean().optional(),
  creationDate: z.iso.date(),
});

export const toolNames = [
  "get_my_account",
  "get_notification_preferences",
  "set_notification_preference",
] as const;
export const toolName = z.enum(toolNames);
export type ToolName = z.infer<typeof toolName>;
export type Operation = ToolName | "bootstrap";

export const invocationReference = z.string().regex(/^[0-9a-f]{64}$/);
export const consumeRequest = z.strictObject({
  reference: invocationReference,
});

const refused = z.strictObject({
  kind: z.enum([
    "missing",
    "invalid",
    "insufficient",
    "denied",
    "unavailable",
    "technical",
    "operationUnavailable",
    "operationTechnical",
  ]),
});
export const operationOutcomes = {
  bootstrap: z.union([z.strictObject({ kind: z.literal("ok") }), refused]),
  get_my_account: z.union([
    z.strictObject({ kind: z.literal("ok"), data: accountSummary }),
    z.strictObject({ kind: z.literal("accountUnavailable") }),
    refused,
  ]),
  get_notification_preferences: z.union([
    z.strictObject({ kind: z.literal("ok"), data: preferenceSnapshot }),
    refused,
  ]),
  set_notification_preference: z.union([
    z.strictObject({ kind: z.literal("ok"), data: preferenceState }),
    refused,
  ]),
} as const;

export type Outcome<T extends Operation = Operation> = z.infer<
  (typeof operationOutcomes)[T]
>;
export type AccountSummary = z.infer<typeof accountSummary>;
export type Preference = z.infer<typeof preferenceState>;
export type PreferenceSnapshot = z.infer<typeof preferenceSnapshot>;

export const projectedRequestLimit = 64 * 1024;
export const consumeRequestLimit = 256;
export const outcomeLimit = 16 * 1024;
export const finiteResponseLimit = 1024 * 1024;
export const requestBudgetMs = 6000;
export const maximumExchanges = 8;
export const protocolPath = "/protocol";
export const consumePath = "/consume";

const headerValue = z
  .string()
  .max(8192)
  .regex(/^[^\r\n\0]*$/);
export const protocolRequest = z.strictObject({
  message: z.strictObject({
    jsonrpc: z.literal("2.0"),
    id: z.union([z.string(), z.number()]).optional(),
    method: z.enum([
      "initialize",
      "server/discover",
      "tools/call",
      "tools/list",
      "resources/list",
      "resources/read",
      "ping",
      "notifications/initialized",
    ]),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
  headers: z.strictObject({
    accept: headerValue,
    "content-type": headerValue,
    "mcp-protocol-version": headerValue.optional(),
    "mcp-method": headerValue.optional(),
    "mcp-name": headerValue.optional(),
  }),
  reference: invocationReference.optional(),
  remainingMs: z.number().int().min(1).max(requestBudgetMs),
});

export type ProtocolRequest = z.infer<typeof protocolRequest>;
