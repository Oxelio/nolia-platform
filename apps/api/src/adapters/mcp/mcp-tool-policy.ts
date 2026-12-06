import { mcpPermissions } from "@architecture/mcp-resource";

export const mcpToolPolicy = {
  get_my_account: { permission: mcpPermissions.accountRead },
  get_notification_preferences: {
    permission: mcpPermissions.notificationPreferencesRead,
    advisoryPermission: mcpPermissions.notificationPreferencesWrite,
  },
  set_notification_preference: {
    permission: mcpPermissions.notificationPreferencesWrite,
  },
} as const;

export type McpToolName = keyof typeof mcpToolPolicy;
