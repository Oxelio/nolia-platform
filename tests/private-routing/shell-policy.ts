/** Sender-side exact request shapes. Inputs are never retained in an evidence report. */
export type Slot =
  | "me"
  | "unread"
  | "capabilities"
  | "signin"
  | "mfa"
  | "signout"
  | "sessions"
  | "password-policy";
export const paths: Record<Slot, string> = {
  me: "/v1/iam/me",
  unread: "/v1/notifications/unread-count",
  capabilities: "/v1/iam/capabilities",
  signin: "/v1/iam/signin",
  mfa: "/v1/iam/mfa/challenge/verify",
  signout: "/v1/iam/signout",
  sessions: "/v1/iam/me/sessions",
  "password-policy": "/v1/iam/password-policy",
};
