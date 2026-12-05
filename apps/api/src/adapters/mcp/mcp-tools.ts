import type { GetCurrentAccount } from "@architecture/iam/application";
import type { InteractiveNotificationsApplication } from "@architecture/notifications/application";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";

import type { McpTool } from "./mcp.routes.js";
import {
  type AccountSummary,
  notificationChannels,
  type PreferenceSnapshot,
  preferenceState,
} from "./mcp-tool-contract.js";

const noArguments = z.strictObject({});
const deliveryNotice =
  "Delivery depends on configured destinations, providers and eligibility. Mandatory security notifications remain governed by their existing policy.";

function toolResult(
  structuredContent: Record<string, unknown>,
  text: string,
): CallToolResult {
  return { structuredContent, content: [{ type: "text", text }] };
}

export function buildMcpTools(
  getCurrentAccount: GetCurrentAccount,
  notifications: Pick<
    InteractiveNotificationsApplication,
    "getPreferences" | "updatePreference"
  >,
): readonly McpTool[] {
  return [
    {
      name: "get_my_account",
      description: "Read a minimal summary of your own account.",
      annotations: { readOnlyHint: true },
      inputSchema: noArguments,
      async execute({ accountId }) {
        const result = await getCurrentAccount.execute({
          actorUserId: accountId,
        });
        if (!result.success) {
          return {
            isError: true,
            content: [{ type: "text", text: "Account summary unavailable." }],
          };
        }
        const { loginIdentifiers, email, isEmailVerified, createdAt } =
          result.value;
        const username = loginIdentifiers.find(
          ({ kind }) => kind === "username",
        )?.value;
        const identifier = username ?? "••••@••••";
        const creationDate = createdAt.slice(0, 10);
        const verification = isEmailVerified ? "verified" : "unverified";
        const emailState =
          email === null ? "" : ` Email verification: ${verification}.`;
        return toolResult(
          {
            identifier,
            ...(email !== null && { emailVerified: isEmailVerified }),
            creationDate,
          } satisfies AccountSummary,
          `Account: ${identifier}. Created: ${creationDate}.${emailState}`,
        );
      },
    },
    {
      name: "get_notification_preferences",
      description: "Read your optional email, Slack and SMS preferences.",
      annotations: { readOnlyHint: true },
      inputSchema: noArguments,
      async execute({ accountId, advisoryPermissionGranted }) {
        const result = await notifications.getPreferences.execute({
          actorUserId: accountId,
        });
        if (!result.success) {
          throw new Error("Notification preference read failed");
        }
        const preferences = notificationChannels.map((channel) => ({
          channel,
          enabled:
            result.value.find((preference) => preference.channel === channel)
              ?.enabled ?? true,
        }));
        const canChange = advisoryPermissionGranted === true;
        const summary = preferences
          .map(
            ({ channel, enabled }) =>
              `${channel}: ${enabled ? "enabled" : "disabled"}`,
          )
          .join(", ");
        return toolResult(
          { preferences, canChange } satisfies PreferenceSnapshot,
          `Optional preferences: ${summary}. Preference changes are ${canChange ? "authorized" : "unavailable"} with the current connection. ${deliveryNotice}`,
        );
      },
    },
    {
      name: "set_notification_preference",
      description:
        "Only when the user explicitly requests a change, set one optional notification channel to the requested enabled state.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      inputSchema: preferenceState,
      async execute({ accountId }, args) {
        const desired = preferenceState.parse(args);
        const result = await notifications.updatePreference.execute({
          actorUserId: accountId,
          ...desired,
        });
        if (!result.success) {
          throw new Error("Notification preference update failed");
        }
        return toolResult(
          desired,
          `Optional ${desired.channel} preference: ${desired.enabled ? "enabled" : "disabled"}. ${deliveryNotice}`,
        );
      },
    },
  ];
}
