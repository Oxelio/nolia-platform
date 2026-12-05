import { createHash } from "node:crypto";

export function erasureWitnessKey(userId: string): Buffer {
  // ADR-0010 requires preserving this derivation while v1 records exist.
  return createHash("sha256")
    .update("iam-account-erasure:v1:")
    .update(userId.toLowerCase())
    .digest();
}
