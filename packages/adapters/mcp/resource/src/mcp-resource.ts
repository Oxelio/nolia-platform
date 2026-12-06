import type { ProtectedResource } from "@architecture/iam/domain";

export const mcpPath = "/mcp";
export const mcpResourceId = "mcp";
export const mcpPermissions = {
  accountRead: "account.read",
  notificationPreferencesRead: "notifications.preferences.read",
  notificationPreferencesWrite: "notifications.preferences.write",
} as const;
export const mcpBootstrapPermission =
  mcpPermissions.notificationPreferencesRead;

export function createMcpResource(uri: string): ProtectedResource {
  return {
    id: mcpResourceId,
    uri,
    requiredClientPermissions: [mcpBootstrapPermission],
    permissions: [
      {
        code: mcpBootstrapPermission,
        description: "Read notification preferences",
      },
      { code: mcpPermissions.accountRead, description: "Read account summary" },
      {
        code: mcpPermissions.notificationPreferencesWrite,
        description: "Change notification preferences",
      },
    ],
  };
}
