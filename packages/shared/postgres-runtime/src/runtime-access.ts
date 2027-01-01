import type { RuntimeDatabase } from "./database.js";

export const runtimeKinds = ["api", "worker", "oauth", "mcpGateway"] as const;
export type RuntimeKind = (typeof runtimeKinds)[number];

export const tablePrivileges = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
  "REFERENCES",
  "TRIGGER",
  "MAINTAIN",
] as const;
export const columnPrivileges = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "REFERENCES",
] as const;

type TablePrivilege = (typeof tablePrivileges)[number];
export type TableAccess = Partial<
  Record<TablePrivilege, true | readonly string[]>
>;
export type AccessInventory = Readonly<Record<string, TableAccess>>;

const select: TableAccess = { SELECT: true };
const writes: TableAccess = { SELECT: true, INSERT: true, UPDATE: true };
const lifecycle: TableAccess = { ...writes, DELETE: true };

export const migrationTable = "kysely_migration";

const outboxColumns = [
  "id",
  "topic",
  "version",
  "aggregate_id",
  "occurred_at",
  "payload",
  "context",
  "status",
  "attempts",
  "available_at",
  "claimed_at",
  "claim_token",
  "published_at",
  "last_error",
] as const;

const configurationColumns = [
  "representation_version",
  "comparison_data",
  "justification",
  "origin",
  "restored_from_revision_id",
  "id",
  "version",
  "status",
  "values",
  "created_by",
  "created_at",
  "published_at",
  "previous_revision_id",
] as const;

const clientColumns = [
  "id",
  "public_id",
  "display_name",
  "redirect_uris",
  "enabled",
  "revision",
  "policies",
] as const;

const grantCreationColumns = [
  "id",
  "account_id",
  "client_id",
  "resource_id",
  "authorized_at",
  "permissions",
] as const;

const familyCreationColumns = [
  "id",
  "account_id",
  "client_id",
  "grant_id",
  "authority",
  "expires_at",
] as const;
const familyColumns = [...familyCreationColumns, "revoked"] as const;

const pendingCreationColumns = [
  "id",
  "client_id",
  "client_revision",
  "account_id",
  "binding",
  "consent",
  "expires_at",
] as const;

const artifactColumns = [
  "model",
  "id",
  "uid",
  "account_id",
  "family_id",
  "payload",
  "consumed",
  "expires_at",
] as const;

const accessTokenColumns = [
  "id",
  "account_id",
  "family_id",
  "payload",
  "expires_at",
] as const;

const api: AccessInventory = {
  nw_installation: select,
  nw_mirrors: {
    SELECT: true,
    INSERT: ["subject"],
    UPDATE: ["needs_check", "next_run"],
  },
  nw_projects: {
    SELECT: true,
    INSERT: ["created_by", "request_key", "owner_id", "name", "purpose"],
    UPDATE: ["owner_id", "offered_to", "state", "next_run"],
  },
  nw_members: {
    SELECT: true,
    INSERT: ["project_id", "subject"],
    UPDATE: ["desired", "epoch", "next_run"],
  },
  nw_cleanup: lifecycle,
  ai_agent_profiles: writes,
  iam_users: lifecycle,
  iam_login_identities: writes,
  iam_password_authenticators: writes,
  iam_email_verifications: writes,
  iam_password_recoveries: writes,
  iam_mfa_settings: lifecycle,
  iam_mfa_backup_codes: lifecycle,
  iam_mfa_challenges: lifecycle,
  iam_security_config_revisions: writes,
  iam_critical_configuration_attempts: writes,
  iam_critical_client_attempts: writes,
  iam_account_exports: writes,
  iam_account_deletions: writes,
  iam_account_erasure_evidence: {
    SELECT: ["subject_key"],
    INSERT: ["subject_key"],
  },
  iam_delegated_clients: writes,
  iam_delegated_grants: writes,
  iam_delegated_account_epochs: writes,
  iam_delegated_tuple_epochs: writes,
  messaging_outbox: {
    SELECT: ["id"],
    INSERT: outboxColumns,
  },
  audit_events: { SELECT: true, DELETE: true },
  audit_deleted_subjects: { SELECT: ["expires_at"], DELETE: true },
  notifications: { SELECT: true, UPDATE: ["read_at"] },
  notification_preferences: writes,
  [migrationTable]: { SELECT: ["name"] },
};

const oauth: AccessInventory = {
  iam_users: {
    SELECT: ["id", "status", "session_version"],
    // PostgreSQL SELECT FOR UPDATE requires UPDATE on at least one column.
    UPDATE: ["updated_at"],
  },
  // The consent route labels the account after binding the first-party session.
  iam_login_identities: { SELECT: ["user_id", "kind", "normalized_value"] },
  iam_security_config_revisions: { SELECT: configurationColumns },
  iam_delegated_clients: { SELECT: clientColumns },
  iam_delegated_grants: {
    SELECT: [...grantCreationColumns, "revoked_at"],
    INSERT: grantCreationColumns,
    UPDATE: ["permissions"],
  },
  iam_delegated_account_epochs: { SELECT: ["account_id", "epoch"] },
  iam_delegated_tuple_epochs: {
    SELECT: ["account_id", "client_id", "resource_id", "epoch"],
  },
  iam_oauth_families: {
    SELECT: familyColumns,
    INSERT: familyCreationColumns,
    UPDATE: ["revoked"],
    DELETE: true,
  },
  iam_oauth_artifacts: {
    SELECT: artifactColumns,
    INSERT: artifactColumns,
    UPDATE: ["uid", "account_id", "payload", "consumed", "expires_at"],
    DELETE: true,
  },
  iam_oauth_pending: {
    SELECT: [...pendingCreationColumns, "decided"],
    INSERT: pendingCreationColumns,
    UPDATE: ["account_id", "binding", "consent", "decided"],
    DELETE: true,
  },
  iam_oauth_access_tokens: {
    SELECT: accessTokenColumns,
    INSERT: accessTokenColumns,
    UPDATE: ["payload", "expires_at"],
    DELETE: true,
  },
  messaging_outbox: {
    SELECT: ["id"],
    INSERT: outboxColumns,
  },
  [migrationTable]: { SELECT: ["name"] },
};

const preferenceColumns = [
  "user_id",
  "channel",
  "enabled",
  "updated_at",
] as const;

const mcpGateway: AccessInventory = {
  iam_users: { SELECT: ["id", "status", "created_at"] },
  iam_login_identities: {
    SELECT: ["user_id", "kind", "normalized_value", "verification_status"],
  },
  iam_delegated_clients: { SELECT: clientColumns },
  iam_delegated_grants: { SELECT: [...grantCreationColumns, "revoked_at"] },
  iam_delegated_account_epochs: { SELECT: ["account_id", "epoch"] },
  iam_delegated_tuple_epochs: {
    SELECT: ["account_id", "client_id", "resource_id", "epoch"],
  },
  iam_oauth_families: { SELECT: familyColumns },
  iam_oauth_access_tokens: { SELECT: accessTokenColumns },
  iam_security_config_revisions: { SELECT: configurationColumns },
  notification_preferences: {
    SELECT: preferenceColumns,
    INSERT: preferenceColumns,
    UPDATE: ["enabled", "updated_at"],
  },
  messaging_outbox: { SELECT: ["id"], INSERT: outboxColumns },
  [migrationTable]: { SELECT: ["name"] },
};

const notificationColumns = [
  "id",
  "recipient_id",
  "source_event_id",
  "type",
  "severity",
  "title",
  "message",
  "action",
  "created_at",
  "read_at",
  "archived_at",
] as const;
const deliveryColumns = [
  "id",
  "notification_id",
  "channel",
  "destination",
  "audience",
  "suppression_reason",
  "status",
  "attempts",
  "available_at",
  "claimed_at",
  "claim_token",
  "sent_at",
] as const;
const auditColumns = [
  "id",
  "type",
  "actor_type",
  "actor_id",
  "subject_id",
  "result",
  "occurred_at",
  "expires_at",
  "metadata",
  "correlation_id",
  "client",
  "legal_hold",
  "actor_reference",
  "subject_reference",
  "network_fingerprint",
] as const;

export const requiredRuntimeColumns: Readonly<
  Record<string, readonly string[]>
> = {
  ai_agent_profiles: [
    "id",
    "owner_id",
    "state",
    "write_version",
    "material_revision",
    "definition",
    "created_at",
    "updated_at",
  ],
  audit_events: auditColumns,
  iam_users: [
    "id",
    "role",
    "status",
    "session_version",
    "created_at",
    "updated_at",
  ],
  iam_login_identities: [
    "generation",
    "id",
    "user_id",
    "kind",
    "normalized_value",
    "verification_status",
    "verified_at",
    "created_at",
    "updated_at",
  ],
  iam_password_authenticators: [
    "id",
    "user_id",
    "password_hash",
    "created_at",
    "updated_at",
    "last_used_at",
    "revoked_at",
  ],
  iam_email_verifications: [
    "token_hash",
    "user_id",
    "login_identity_id",
    "expires_at",
    "used",
    "invalidated",
    "created_at",
  ],
  iam_password_recoveries: [
    "login_identity_id",
    "identity_generation",
    "id",
    "user_id",
    "token_hash",
    "email_fingerprint",
    "expires_at",
    "consumed_at",
    "invalidated_at",
    "created_at",
  ],
  iam_mfa_settings: [
    "user_id",
    "encrypted_secret",
    "enrollment_expires_at",
    "enabled_at",
    "last_totp_counter",
    "created_at",
    "updated_at",
  ],
  iam_mfa_backup_codes: [
    "id",
    "user_id",
    "code_hash",
    "consumed_at",
    "created_at",
  ],
  iam_mfa_challenges: [
    "user_session_version",
    "id",
    "user_id",
    "purpose",
    "attempts",
    "max_attempts",
    "expires_at",
    "consumed_at",
    "created_at",
  ],
  iam_security_config_revisions: configurationColumns,
  iam_critical_configuration_attempts: ["user_id", "timestamps"],
  iam_critical_client_attempts: ["user_id", "timestamps"],
  iam_account_exports: [
    "id",
    "user_id",
    "status",
    "archive",
    "failure_code",
    "expires_at",
    "downloaded_at",
    "created_at",
    "updated_at",
  ],
  iam_account_deletions: [
    "id",
    "user_id",
    "previous_status",
    "cancellation_token_hash",
    "requested_at",
    "scheduled_for",
    "cancelled_at",
    "executed_at",
    "legal_hold_reason",
  ],
  iam_delegated_clients: clientColumns,
  iam_delegated_grants: [...grantCreationColumns, "revoked_at"],
  iam_delegated_account_epochs: ["account_id", "epoch"],
  iam_delegated_tuple_epochs: [
    "account_id",
    "client_id",
    "resource_id",
    "epoch",
  ],
  iam_oauth_families: familyColumns,
  iam_oauth_artifacts: artifactColumns,
  iam_oauth_pending: [...pendingCreationColumns, "decided"],
  iam_oauth_access_tokens: accessTokenColumns,
  messaging_outbox: outboxColumns,
  notification_preferences: preferenceColumns,
  notifications: notificationColumns,
} satisfies {
  [Table in keyof RuntimeDatabase]?: readonly (keyof RuntimeDatabase[Table])[];
};

const worker: AccessInventory = {
  nw_installation: { SELECT: true, UPDATE: ["admitted", "verified_until"] },
  nw_mirrors: lifecycle,
  nw_projects: lifecycle,
  nw_members: lifecycle,
  nw_cleanup: {
    SELECT: true,
    UPDATE: [
      "verified_at",
      "proof",
      "provider_id",
      "next_run",
      "failure_count",
    ],
  },
  nw_mirror_secrets: lifecycle,
  nw_read_secrets: lifecycle,
  iam_account_deletions: {
    SELECT: [
      "id",
      "user_id",
      "attempt_id",
      "scheduled_for",
      "cancelled_at",
      "executed_at",
      "legal_hold_reason",
    ],
  },
  iam_users: { SELECT: ["id", "role", "status"] },
  iam_login_identities: {
    SELECT: ["user_id", "kind", "verification_status", "normalized_value"],
  },
  iam_security_config_revisions: select,
  iam_account_erasure_evidence: { SELECT: ["subject_key"] },
  messaging_outbox: {
    SELECT: true,
    UPDATE: [
      "status",
      "attempts",
      "available_at",
      "claimed_at",
      "claim_token",
      "published_at",
      "last_error",
    ],
  },
  audit_events: {
    SELECT: true,
    INSERT: auditColumns,
    UPDATE: ["actor_id", "subject_id", "metadata", "correlation_id", "client"],
    DELETE: true,
  },
  audit_deleted_subjects: {
    SELECT: ["reference", "expires_at"],
    INSERT: ["reference", "expires_at"],
    DELETE: true,
  },
  notification_consumptions: {
    SELECT: ["source_event_id"],
    INSERT: ["source_event_id", "consumed_at"],
  },
  notifications: { SELECT: notificationColumns, INSERT: notificationColumns },
  notification_deliveries: {
    SELECT: [
      ...deliveryColumns,
      "unresolved_eligibility_checks",
      "processing_phase",
      "last_provider_outcome",
    ],
    INSERT: [...deliveryColumns, "last_error"],
    UPDATE: [
      "status",
      "suppression_reason",
      "attempts",
      "available_at",
      "claimed_at",
      "claim_token",
      "sent_at",
      "last_error",
      "destination",
      "unresolved_eligibility_checks",
      "processing_phase",
      "last_provider_outcome",
    ],
  },
  notification_preferences: select,
  [migrationTable]: { SELECT: ["name"] },
};

export const runtimeAccess: Record<RuntimeKind, AccessInventory> = {
  api,
  worker,
  oauth,
  mcpGateway,
};
