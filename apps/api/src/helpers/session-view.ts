import { createHash } from "node:crypto";

import type { AuthenticatedContext } from "#app/auth";

/** Opaque consistency marker, not a credential. Never send or accept the session cookie as a view marker. */
export function sessionView(
  auth: Pick<AuthenticatedContext, "userId" | "sessionId">,
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "nolia-private-session-view:v1",
        auth.userId,
        auth.sessionId,
      ]),
    )
    .digest("base64url");
}
