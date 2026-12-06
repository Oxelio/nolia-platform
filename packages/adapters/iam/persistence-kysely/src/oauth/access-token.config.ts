export function parseOAuthIssuer(raw: string | undefined) {
  if (raw === undefined) {
    return;
  }
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && raw === url.origin) {
      return raw;
    }
  } catch {
    // Report only the invalid setting, never its input.
  }
  throw new Error("Invalid delegated OAuth issuer");
}

export function parseAccessTokenKeys(
  raw: string | undefined,
): [Buffer, ...Buffer[]] {
  try {
    const values: unknown = JSON.parse(raw ?? "");
    if (!Array.isArray(values) || values.length < 1 || values.length > 2) {
      throw new Error("Unexpected OAuth access-token key count");
    }
    const keys = values.map((value: unknown) => {
      if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(value)) {
        throw new Error("Unexpected OAuth access-token key");
      }
      const key = Buffer.from(value, "base64url");
      if (key.toString("base64url") !== value) {
        throw new Error("Noncanonical OAuth access-token key");
      }
      return key;
    });
    const [active, previous] = keys;
    if (!active || previous?.equals(active)) {
      throw new Error("Unexpected OAuth access-token key rotation");
    }
    return previous ? [active, previous] : [active];
  } catch {
    throw new Error("Invalid delegated OAuth access-token keys");
  }
}
