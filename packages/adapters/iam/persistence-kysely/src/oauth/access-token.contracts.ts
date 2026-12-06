import type {
  DelegatedAuthorizationReader,
  DelegatedCredentialAuthority,
} from "@architecture/iam/application";

export interface AccessTokenRecord {
  readonly index: string;
  readonly accountId: string;
  readonly familyId: string;
  readonly payload: Buffer;
  readonly expiresAt: Date;
}

export interface AccessTokenClaims {
  readonly accountId: string;
  readonly familyId: string;
  readonly publicClientId: string;
  readonly audience: string;
  readonly scope: string;
  readonly senderConstrained?: true;
  /** Epoch seconds, as used in the OAuth provider's opaque-token profile. */
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface AccessTokenFamily {
  readonly accountId: string;
  readonly clientId: string;
  readonly publicClientId: string;
  readonly grantId: string;
  readonly authority: DelegatedCredentialAuthority;
}

export interface AccessTokenReader {
  findAccessToken(
    indices: readonly string[],
    now: Date,
  ): Promise<AccessTokenRecord | undefined>;
  findActiveFamily(
    familyId: string,
    now: Date,
  ): Promise<AccessTokenFamily | undefined>;
}

export type ResolveAccessToken = (token: string) => Promise<
  | {
      readonly credential: DelegatedCredentialAuthority;
      readonly scope: readonly string[];
    }
  | undefined
>;

export interface AccessTokenAdmissionTransaction {
  readonly reader: DelegatedAuthorizationReader;
  readonly resolveAccessToken: ResolveAccessToken;
}
