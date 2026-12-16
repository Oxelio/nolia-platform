import {
  type AccountSummary,
  emptyArguments,
  type Preference,
  type PreferenceSnapshot,
  preferenceState,
} from "@architecture/mcp-execution-contract";
import { mcpPermissions } from "@architecture/mcp-resource";
import type { CallToolResult } from "@modelcontextprotocol/server";

export const tools = {
  get_my_account: {
    description: "Read a minimal summary of your own account.",
    annotations: { readOnlyHint: true },
    inputSchema: emptyArguments,
    scope: mcpPermissions.accountRead,
  },
  get_notification_preferences: {
    description: "Read your optional email, Slack and SMS preferences.",
    annotations: { readOnlyHint: true },
    inputSchema: emptyArguments,
    scope: mcpPermissions.notificationPreferencesRead,
  },
  set_notification_preference: {
    description:
      "Only when the user explicitly requests a change, set one optional notification channel to the requested enabled state.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    inputSchema: preferenceState,
    scope: mcpPermissions.notificationPreferencesWrite,
  },
} as const;

const deliveryNotice =
  "Delivery depends on configured destinations, providers and eligibility. Mandatory security notifications remain governed by their existing policy.";

export function toolError(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

export function toolResult(
  data: AccountSummary | PreferenceSnapshot | Preference,
): CallToolResult {
  let text: string;
  if ("identifier" in data) {
    text = `Account: ${data.identifier}. Created: ${data.creationDate}.`;
    if (data.emailVerified !== undefined) {
      const emailState = data.emailVerified ? "verified" : "unverified";
      text += ` Email verification: ${emailState}.`;
    }
  } else if ("preferences" in data) {
    const summary = data.preferences
      .map(
        ({ channel, enabled }) =>
          `${channel}: ${enabled ? "enabled" : "disabled"}`,
      )
      .join(", ");
    text = `Optional preferences: ${summary}. Preference changes are ${data.canChange ? "authorized" : "unavailable"} with the current connection. ${deliveryNotice}`;
  } else {
    text = `Optional ${data.channel} preference: ${data.enabled ? "enabled" : "disabled"}. ${deliveryNotice}`;
  }
  return { structuredContent: data, content: [{ type: "text", text }] };
}
