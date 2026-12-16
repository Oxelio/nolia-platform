// @file infrastructure/iam/persitence/kysely/src/persistence/schema.ts

import type {
  DelegatedCredentialAuthority,
  PreparedConsent,
} from "@architecture/iam/application";
import type {
  ClientResourcePolicy,
  PermissionGeneration,
} from "@architecture/iam/domain";
import type { ColumnType, Generated, Insertable, Selectable } from "kysely";

export interface IamDatabase {
  iam_users: IamUserTable;
  iam_login_identities: IamLoginIdentityTable;
  iam_password_authenticators: IamPasswordAuthenticatorTable;
  iam_email_verifications: IamEmailVerificationTable;
  iam_password_recoveries: IamPasswordRecoveryTable;
  iam_mfa_settings: IamMfaSettingTable;
  iam_mfa_backup_codes: IamMfaBackupCodeTable;
  iam_mfa_challenges: IamMfaChallengeTable;
  iam_security_config_revisions: IamSecurityConfigRevisionTable;
  iam_critical_configuration_attempts: { user_id: string; timestamps: Date[] };
  iam_critical_client_attempts: { user_id: string; timestamps: Date[] };
  iam_account_exports: IamAccountExportTable;
  iam_account_deletions: IamAccountDeletionTable;
  iam_account_erasure_evidence: { subject_key: Buffer };
  iam_delegated_clients: IamDelegatedClientTable;
  iam_delegated_grants: IamDelegatedGrantTable;
  iam_oauth_families: {
    id: string;
    account_id: string;
    client_id: string;
    grant_id: string;
    authority: ColumnType<DelegatedCredentialAuthority, string, never>;
    expires_at: Date;
    revoked: Generated<boolean>;
  };
  iam_oauth_artifacts: {
    model: string;
    id: string;
    uid: string | null;
    account_id: string | null;
    family_id: string | null;
    payload: Buffer;
    consumed: number | null;
    expires_at: Date;
  };
  iam_oauth_access_tokens: {
    id: string;
    account_id: string;
    family_id: string;
    payload: Buffer;
    expires_at: Date;
  };
  iam_oauth_pending: {
    id: string;
    client_id: string;
    client_revision: number;
    account_id: string | null;
    binding: string | null;
    consent: ColumnType<PreparedConsent | null, string | null, string | null>;
    expires_at: Date;
    decided: Generated<boolean>;
  };
  iam_delegated_account_epochs: {
    account_id: string;
    epoch: Generated<string>;
  };
  iam_delegated_tuple_epochs: {
    account_id: string;
    client_id: string;
    resource_id: string;
    epoch: Generated<string>;
  };
}

export interface IamDelegatedClientTable {
  id: string;
  public_id: string;
  display_name: string;
  redirect_uris: readonly string[];
  enabled: boolean;
  revision: number;
  policies: ColumnType<readonly ClientResourcePolicy[], string, string>;
}

export interface IamDelegatedGrantTable {
  id: string;
  account_id: string;
  client_id: string;
  resource_id: string;
  authorized_at: Date;
  revoked_at: Date | null;
  permissions: ColumnType<readonly PermissionGeneration[], string, string>;
}

export interface IamUserTable {
  id: string;
  role: string;
  status: string;
  session_version: number;
  created_at: Date;
  updated_at: Date;
}

export type IamUserRow = Selectable<IamUserTable>;
export type NewIamUserRow = Insertable<IamUserTable>;

export interface IamLoginIdentityTable {
  generation: Generated<number>;
  id: string;
  user_id: string;
  kind: string;
  normalized_value: string;
  verification_status: string;
  verified_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export type IamLoginIdentityRow = Selectable<IamLoginIdentityTable>;

export interface IamPasswordAuthenticatorTable {
  id: string;
  user_id: string;
  password_hash: string;
  created_at: Date;
  updated_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

export type IamPasswordAuthenticatorRow =
  Selectable<IamPasswordAuthenticatorTable>;

export interface IamEmailVerificationTable {
  token_hash: string;
  user_id: string;
  login_identity_id: string;
  expires_at: Date;
  used: boolean;
  invalidated: boolean;
  created_at: Date;
}

export type IamEmailVerificationRow = Selectable<IamEmailVerificationTable>;
export type NewIamEmailVerificationRow = Insertable<IamEmailVerificationTable>;

export interface IamPasswordRecoveryTable {
  login_identity_id: Generated<string | null>;
  identity_generation: Generated<number | null>;
  id: string;
  user_id: string;
  token_hash: string;
  email_fingerprint: string;
  expires_at: Date;
  consumed_at: Date | null;
  invalidated_at: Date | null;
  created_at: Date;
}

export interface IamMfaSettingTable {
  user_id: string;
  encrypted_secret: string;
  enrollment_expires_at: Date | null;
  enabled_at: Date | null;
  last_totp_counter: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface IamMfaBackupCodeTable {
  id: string;
  user_id: string;
  code_hash: string;
  consumed_at: Date | null;
  created_at: Date;
}

export interface IamMfaChallengeTable {
  user_session_version: Generated<number | null>;
  id: string;
  user_id: string;
  purpose: string;
  attempts: number;
  max_attempts: number;
  expires_at: Date;
  consumed_at: Date | null;
  created_at: Date;
}

export interface IamSecurityConfigRevisionTable {
  representation_version: Generated<number>;
  comparison_data: Generated<
    { key: string; before: unknown; after: unknown }[] | null
  >;
  justification: Generated<string | null>;
  origin: Generated<string | null>;
  restored_from_revision_id: Generated<string | null>;
  id: string;
  version: number;
  status: string;
  values: string;
  created_by: string;
  created_at: Date;
  published_at: Date | null;
  previous_revision_id: string | null;
}

export interface IamAccountExportTable {
  id: string;
  user_id: string;
  status: string;
  archive: Buffer | null;
  failure_code: string | null;
  expires_at: Date | null;
  downloaded_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface IamAccountDeletionTable {
  id: string;
  user_id: string;
  previous_status: string;
  cancellation_token_hash: string;
  requested_at: Date;
  scheduled_for: Date;
  cancelled_at: Date | null;
  executed_at: Date | null;
  legal_hold_reason: string | null;
}
