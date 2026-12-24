/** Offline provisioning utility; never run by Nolia or a request handler. */
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { pathToFileURL } from "node:url";

import {
  descriptor,
  envelope,
  excerpt,
  fields,
  isReceipt,
  LIMITS,
  type Receipt,
} from "../packages/shared/managed-analysis/dist/index.js";
// A leading U+FEFF is part of the selected excerpt, not a file signature to consume.
const exactExcerpt = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function input(
  path: string,
  max: number,
  decoder = new TextDecoder("utf-8", { fatal: true }),
): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > max) {
      throw new Error("INVALID_OFFLINE_INPUT");
    }
    const buffer = Buffer.alloc(stat.size + 1),
      count = readSync(fd, buffer);
    if (count !== stat.size) {
      throw new Error("OFFLINE_INPUT_CHANGED");
    }
    return decoder.decode(buffer.subarray(0, count));
  } finally {
    closeSync(fd);
  }
}
/** The operator has independently identified the owner. This function attests; it cannot establish ownership. */
export function issueOffline(args: readonly string[], now: number): void {
  const [descriptorPath, grantPath, textPath, privatePath, out] = args;
  if (
    args.length !== 5 ||
    !descriptorPath ||
    !grantPath ||
    !textPath ||
    !privatePath ||
    !out
  ) {
    throw new Error("USAGE_DESCRIPTOR_GRANT_EXCERPT_KEY_OUTPUT");
  }
  const d: unknown = JSON.parse(input(descriptorPath, 4096)),
    r: unknown = JSON.parse(input(grantPath, 4096)),
    text = input(textPath, LIMITS.excerpt, exactExcerpt);
  if (
    !fields(d, [
      "origin",
      "installation",
      "model",
      "generation",
      "issuer",
      "publicKey",
      "qualifiedUntil",
    ]) ||
    typeof d["origin"] !== "string" ||
    !descriptor(d, d["origin"]) ||
    !excerpt(text) ||
    d.qualifiedUntil <= now
  ) {
    throw new Error("INVALID_OFFLINE_DESCRIPTOR");
  }
  if (
    !fields(r, ["ref", "subject", "scope", "issuer", "issuedAt", "expiresAt"])
  ) {
    throw new Error("INVALID_OWNER_RECORD");
  }
  const key = createPrivateKey(input(privatePath, 4096));
  if (
    key.asymmetricKeyType !== "ed25519" ||
    createPublicKey(key).export({ format: "jwk" }).x !== d.publicKey
  ) {
    throw new Error("ISSUER_KEY_MISMATCH");
  }
  const unsigned = r as unknown as Omit<Receipt, "signature">;
  const receipt = {
    ...unsigned,
    signature: sign(null, envelope(d, unsigned, text), key).toString(
      "base64url",
    ),
  };
  if (
    !isReceipt(receipt) ||
    receipt.issuer !== d.issuer ||
    receipt.issuedAt > now ||
    receipt.expiresAt <= now ||
    receipt.expiresAt > d.qualifiedUntil
  ) {
    throw new Error("INVALID_OR_EXPIRED_OWNER_RECORD");
  }
  writeFileSync(out, JSON.stringify(receipt) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    issueOffline(process.argv.slice(2), Date.now());
  } catch {
    console.error(
      "Receipt not issued. Check the five offline files, key, time window and unused output path.",
    );
    process.exitCode = 1;
  }
}
