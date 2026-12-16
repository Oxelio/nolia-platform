import { timingSafeEqual } from "node:crypto";

import {
  createOAuthCredentialCodec,
  digestOAuthValue,
} from "@architecture/iam-persistence-kysely/oauth-credentials";

export class OAuthSecrets {
  private readonly codec: ReturnType<typeof createOAuthCredentialCodec>;

  constructor(
    artifactKeys: readonly [Buffer, ...Buffer[]],
    private readonly bindingKeys: readonly [Buffer, ...Buffer[]],
  ) {
    this.codec = createOAuthCredentialCodec(
      artifactKeys,
      "oauth artifact encryption v1",
    );
  }

  lookup(purpose: string, value: string) {
    return this.codec.lookup(purpose, value);
  }

  index(purpose: string, value: string) {
    return this.codec.index(purpose, value);
  }

  bind(sessionId: string) {
    return digestOAuthValue(this.bindingKeys[0], "session binding", sessionId);
  }

  matches(binding: string | null, sessionId: string) {
    if (!binding) {
      return false;
    }
    const expected = Buffer.from(binding, "hex");
    return this.bindingKeys.some((key) => {
      const supplied = Buffer.from(
        digestOAuthValue(key, "session binding", sessionId),
        "hex",
      );
      return (
        expected.length === supplied.length &&
        timingSafeEqual(expected, supplied)
      );
    });
  }

  seal(value: unknown, artifactId: string) {
    return this.codec.seal(value, artifactId);
  }

  open<T>(data: Buffer, artifactId: string): T {
    return this.codec.open<T>(data, artifactId);
  }
}
