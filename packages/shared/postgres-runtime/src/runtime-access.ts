export type RuntimeKind = "api" | "worker";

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

const api: AccessInventory = {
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
  iam_oauth_families: lifecycle,
  iam_oauth_artifacts: lifecycle,
  iam_oauth_pending: lifecycle,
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
  audit_events: auditColumns,
  iam_security_config_revisions: [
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
  ],
  messaging_outbox: outboxColumns,
  notification_preferences: ["user_id", "channel", "enabled", "updated_at"],
  notifications: notificationColumns,
};

const worker: AccessInventory = {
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
};
