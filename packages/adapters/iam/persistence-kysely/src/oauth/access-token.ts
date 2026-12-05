import type { ProtectedResource } from "@architecture/iam/domain";

import type {
  AccessTokenClaims,
  AccessTokenReader,
  AccessTokenRecord,
  ResolveAccessToken,
} from "./access-token.contracts.js";
import type { AccessTokenCodec } from "./credential-codec.js";

export function openAccessToken(
  codec: AccessTokenCodec,
  record: AccessTokenRecord,
): AccessTokenClaims {
  const claims = codec.open<Partial<AccessTokenClaims> | null>(
    record.payload,
    record.index,
  );
  if (
    !claims ||
    typeof claims.accountId !== "string" ||
    claims.accountId !== record.accountId ||
    typeof claims.familyId !== "string" ||
    claims.familyId !== record.familyId ||
    typeof claims.publicClientId !== "string" ||
    !claims.publicClientId ||
    typeof claims.audience !== "string" ||
    !claims.audience ||
    typeof claims.scope !== "string" ||
    !claims.scope ||
    typeof claims.issuedAt !== "number" ||
    !Number.isSafeInteger(claims.issuedAt) ||
    typeof claims.expiresAt !== "number" ||
    !Number.isSafeInteger(claims.expiresAt) ||
    claims.issuedAt >= claims.expiresAt
  ) {
    throw new Error("OAuth access-token record is inconsistent");
  }
  return {
    accountId: claims.accountId,
    familyId: claims.familyId,
    publicClientId: claims.publicClientId,
    audience: claims.audience,
    scope: claims.scope,
    issuedAt: claims.issuedAt,
    expiresAt: claims.expiresAt,
  };
}

export function createAccessTokenResolver(
  reader: AccessTokenReader,
  codec: AccessTokenCodec,
  resources: readonly Pick<ProtectedResource, "id" | "uri">[],
): ResolveAccessToken {
  const resourceUris = new Map(resources.map(({ id, uri }) => [id, uri]));
  return async (token) => {
    const now = new Date();
    const record = await reader.findAccessToken(codec.lookup(token), now);
    if (!record || record.expiresAt <= now) {
      return;
    }

    const claims = openAccessToken(codec, record);
    if (claims.expiresAt * 1000 <= now.getTime()) {
      return;
    }
    const family = await reader.findActiveFamily(record.familyId, now);
    if (!family) {
      return;
    }
    const { authority } = family;
    if (
      authority.accountId !== claims.accountId ||
      authority.accountId !== family.accountId ||
      authority.clientId !== family.clientId ||
      authority.grantId !== family.grantId ||
      family.publicClientId !== claims.publicClientId ||
      resourceUris.get(authority.resourceId) !== claims.audience
    ) {
      return;
    }
    return {
      credential: authority,
      scope: claims.scope.split(/\s+/u).filter(Boolean),
    };
  };
}
