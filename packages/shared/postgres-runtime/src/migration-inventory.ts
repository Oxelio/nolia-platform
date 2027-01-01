import { auditMigrations } from "@architecture/audit-persistence-kysely";
import {
  createIamOAuthAccessTokenMigrations,
  iamAggregateConsistencyMigrations,
  iamAuthenticationMigrations,
  iamAuthenticationProofMigrations,
  iamConfigurationVersionMigrations,
  iamCriticalClientAttemptMigrations,
  iamCriticalConfigurationAttemptMigrations,
  iamDelegatedAuthorizationMigrations,
  iamEmailVerificationMigrations,
  iamErasureEvidenceMigrations,
  iamOAuthProtocolMigrations,
  iamSecurityInvariantMigrations,
  iamSecurityMigrations,
  iamUserMigrations,
} from "@architecture/iam-persistence-kysely";
import { messagingMigrations } from "@architecture/messaging-persistence-kysely";
import { notificationMigrations } from "@architecture/notifications-persistence-kysely";
import { agentProfileMigrations } from "@nolia/agent-profiles-persistence-kysely";
import { projectMigrations } from "@nolia/project-workspaces-installation";
import type { Migration } from "kysely/migration";

export interface DatabaseMigrationOptions {
  readonly allowOAuthProtocolReset?: boolean;
}

export const getAllMigrations = (
  options: DatabaseMigrationOptions = {},
): Record<string, Migration> => {
  return {
    ...iamUserMigrations,
    ...iamEmailVerificationMigrations,
    ...iamSecurityMigrations,
    ...iamAggregateConsistencyMigrations,
    ...iamAuthenticationMigrations,
    ...iamAuthenticationProofMigrations,
    ...iamConfigurationVersionMigrations,
    ...iamSecurityInvariantMigrations,
    ...iamErasureEvidenceMigrations,
    ...iamCriticalConfigurationAttemptMigrations,
    ...iamDelegatedAuthorizationMigrations,
    ...iamOAuthProtocolMigrations,
    ...iamCriticalClientAttemptMigrations,
    ...createIamOAuthAccessTokenMigrations(options),
    ...messagingMigrations,
    ...auditMigrations,
    ...notificationMigrations,
    ...agentProfileMigrations,
    ...projectMigrations,
  };
};
