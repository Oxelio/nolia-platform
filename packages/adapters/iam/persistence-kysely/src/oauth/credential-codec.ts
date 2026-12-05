import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";

type KeyRing = readonly [Buffer, ...Buffer[]];
const nonceSize = 12;
const tagSize = 16;
const headerSize = nonceSize + tagSize;

export function digestOAuthValue(key: Buffer, purpose: string, value: string) {
  return createHmac("sha256", key)
    .update(purpose)
    .update("\0")
    .update(value)
    .digest("hex");
}

export function createOAuthCredentialCodec(
  roots: KeyRing,
  encryptionPurpose: string,
) {
  if (
    roots.length < 1 ||
    roots.length > 2 ||
    roots.some((key) => key.length !== 32) ||
    (roots[1] && roots[0].equals(roots[1]))
  ) {
    throw new Error("Invalid OAuth credential key ring");
  }
  const active = Buffer.from(roots[0]);
  const keys = [active, ...roots.slice(1).map((key) => Buffer.from(key))];
  const deriveKey = (root: Buffer) =>
    createHmac("sha256", root).update(encryptionPurpose).digest();
  const activeEncryptionKey = deriveKey(active);
  const encryptionKeys = [activeEncryptionKey, ...keys.slice(1).map(deriveKey)];

  return {
    index: (purpose: string, value: string) =>
      digestOAuthValue(active, purpose, value),
    lookup: (purpose: string, value: string) =>
      keys.map((key) => digestOAuthValue(key, purpose, value)),
    seal(value: unknown, index: string) {
      const nonce = randomBytes(nonceSize);
      const cipher = createCipheriv("aes-256-gcm", activeEncryptionKey, nonce);
      cipher.setAAD(Buffer.from(index));
      const message = Buffer.concat([
        cipher.update(JSON.stringify(value), "utf8"),
        cipher.final(),
      ]);
      return Buffer.concat([nonce, cipher.getAuthTag(), message]);
    },
    open<T>(data: Buffer, index: string): T {
      if (data.length <= headerSize) {
        throw new Error("OAuth credential cannot be restored");
      }
      for (const key of encryptionKeys) {
        const decipher = createDecipheriv(
          "aes-256-gcm",
          key,
          data.subarray(0, nonceSize),
        );
        decipher.setAAD(Buffer.from(index));
        decipher.setAuthTag(data.subarray(nonceSize, headerSize));
        let decoded: string;
        try {
          decoded = Buffer.concat([
            decipher.update(data.subarray(headerSize)),
            decipher.final(),
          ]).toString("utf8");
        } catch {
          continue;
        }
        return JSON.parse(decoded) as T;
      }
      throw new Error("OAuth credential cannot be restored");
    },
  };
}

export function createAccessTokenCodec(keys: KeyRing) {
  const codec = createOAuthCredentialCodec(
    keys,
    "oauth access token encryption v1",
  );
  const purpose = "oauth access token index v1";
  return {
    index: (token: string) => codec.index(purpose, token),
    lookup: (token: string) => codec.lookup(purpose, token),
    seal: codec.seal,
    open: codec.open,
  };
}

export type AccessTokenCodec = ReturnType<typeof createAccessTokenCodec>;
