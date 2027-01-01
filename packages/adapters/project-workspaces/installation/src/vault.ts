import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
/** Worker-only installation key. Bind authenticated ciphertext to its exact authority tuple. */
export class CredentialVault {
  private readonly key: Buffer;
  constructor(key: string) {
    this.key = Buffer.from(key, "base64");
    if (this.key.length !== 32 || this.key.toString("base64") !== key) {
      throw new Error("Invalid private project credential configuration");
    }
  }
  seal(binding: string, secret: string) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(binding));
    const payload = Buffer.concat([
      cipher.update(secret, "utf8"),
      cipher.final(),
    ]);
    return [iv, cipher.getAuthTag(), payload]
      .map((x) => x.toString("base64url"))
      .join(".");
  }
  open(binding: string, sealed: string) {
    const [iv, tag, payload, ...rest] = sealed.split(".");
    if (!iv || !tag || !payload || rest.length) {
      throw new Error("Invalid managed credential");
    }
    const cipher = createDecipheriv(
      "aes-256-gcm",
      this.key,
      Buffer.from(iv, "base64url"),
    );
    cipher.setAAD(Buffer.from(binding));
    cipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      cipher.update(Buffer.from(payload, "base64url")),
      cipher.final(),
    ]).toString("utf8");
  }
}
