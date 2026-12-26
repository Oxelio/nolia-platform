// Public, fixed phase names only. Do not retain step titles, errors or arguments.
export const checkpointType = "nolia-e2e-checkpoint";
export const backupSignOutCheckpoints = {
  unexpectedResponse: "mfa-signout-http-unexpected",
  navigation: "mfa-signout-navigation",
  sessionRead: "mfa-signout-session-read",
  sessionSuccess: "mfa-signout-session-accepted",
  sessionMismatch: "mfa-signout-session-mismatch",
} as const;

export type SignOutPhase = keyof typeof backupSignOutCheckpoints;

const checkpoints = [
  "personal-catalogue-open",
  "personal-catalogue-save",
  "personal-catalogue-load",
  "personal-private-intent",
  "personal-private-observations",
  "personal-catalogue-archive",
  "isolation-accounts",
  "isolation-sessions",
  "preferences-open",
  "preferences-redirect-signin",
  "preferences-data",
  "preferences-control",
  "preferences-update",
  "isolation-signout",
  "mfa-accounts",
  "mfa-enrollment",
  "mfa-confirmation",
  "mfa-activation",
  "mfa-revocation",
  "mfa-challenge",
  "mfa-next-window",
  "mfa-totp",
  "mfa-backup",
  ...Object.values(backupSignOutCheckpoints),
  "mfa-backup-challenge",
  "mfa-backup-fill",
  "mfa-backup-submit",
  "mfa-backup-http-denied",
  "mfa-backup-http-limited",
  "mfa-backup-http-error",
  "mfa-backup-http-unexpected",
  "mfa-backup-profile",
  "mfa-backup-session",
  "mfa-backup-reuse",
] as const;

export type Checkpoint = (typeof checkpoints)[number];

export function isCheckpoint(value: unknown): value is Checkpoint {
  return checkpoints.some((checkpoint) => checkpoint === value);
}
