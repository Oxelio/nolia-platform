import { createHmac } from "node:crypto";

import { check } from "./isolation.ts";

// RFC 6238, using only the ephemeral manual key displayed during this enrollment.
// The product advertises a 20-byte Base32 key, SHA1, six digits and a 30s step.
export function authenticator(secret: string, step: number) {
  check(/^[A-Z2-7]{32}$/u.test(secret));
  const bits = Array.from(secret, (character) =>
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
      .indexOf(character)
      .toString(2)
      .padStart(5, "0"),
  ).join("");
  const key = Buffer.from(
    Array.from({ length: 20 }, (_, i) =>
      Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2),
    ),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = (mac.at(-1) ?? 0) & 15;
  return String((mac.readUInt32BE(offset) & 0x7fff_ffff) % 1_000_000).padStart(
    6,
    "0",
  );
}
