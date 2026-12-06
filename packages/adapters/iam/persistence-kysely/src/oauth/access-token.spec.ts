import { describe, expect, it, vi } from "vitest";

import type {
  AccessTokenClaims,
  AccessTokenFamily,
  AccessTokenReader,
} from "./access-token.contracts.js";
import { createAccessTokenResolver } from "./access-token.js";
import {
  createAccessTokenCodec,
  createOAuthCredentialCodec,
} from "./credential-codec.js";

const accessKey = Buffer.alloc(32, 1);
const previousAccessKey = Buffer.alloc(32, 2);
const privateKey = Buffer.alloc(32, 3);
const token = "synthetic-token";

describe("OAuth credential cryptography", () => {
  it("writes with the active key and opens records indexed with the previous key", () => {
    const old = createAccessTokenCodec([previousAccessKey]);
    const rotating = createAccessTokenCodec([accessKey, previousAccessKey]);
    const active = createAccessTokenCodec([accessKey]);
    const index = old.index(token);
    const oldData = old.seal({ scope: "read" }, index);
    expect(rotating.lookup(token)).toEqual([active.index(token), index]);
    expect(rotating.open(oldData, index)).toEqual({ scope: "read" });
    expect(() => active.open(oldData, index)).toThrow();
    const newData = rotating.seal({ scope: "read" }, index);
    expect(active.open(newData, index)).toEqual({ scope: "read" });
    expect(() => old.open(newData, index)).toThrow();
  });

  it("separates access-token and private-artifact keys and purposes", () => {
    const access = createAccessTokenCodec([accessKey]);
    const artifacts = createOAuthCredentialCodec(
      [privateKey],
      "oauth artifact encryption v1",
    );
    const index = access.index(token);
    const payload = access.seal({ scope: "read" }, index);
    const privateIndex = artifacts.index("RefreshToken", token);
    const privatePayload = artifacts.seal({ scope: "read" }, privateIndex);
    expect(index).not.toEqual(privateIndex);
    expect(() => artifacts.open(payload, index)).toThrow();
    expect(() => access.open(privatePayload, privateIndex)).toThrow();
    const sameRoot = createOAuthCredentialCodec(
      [accessKey],
      "oauth artifact encryption v1",
    );
    expect(() => sameRoot.open(payload, index)).toThrow();
  });

  it("authenticates the record identifier and ciphertext with a fresh nonce", () => {
    const access = createAccessTokenCodec([accessKey]);
    const index = access.index(token);
    const payload = access.seal({ scope: "read" }, index);
    expect(access.seal({ scope: "read" }, index)).not.toEqual(payload);
    expect(() => access.open(payload, "different-record")).toThrow();
    payload[0] = (payload[0] ?? 0) ^ 1;
    expect(() => access.open(payload, index)).toThrow();
  });

  it("rejects malformed, oversized and duplicated key rings", () => {
    expect(() => createAccessTokenCodec([Buffer.alloc(31)])).toThrow();
    expect(() =>
      createAccessTokenCodec([accessKey, previousAccessKey, privateKey]),
    ).toThrow();
    expect(() =>
      createAccessTokenCodec([accessKey, Buffer.from(accessKey)]),
    ).toThrow();
  });
});

function fixture() {
  const uri = "https://issuer.example.test/mcp";
  const codec = createAccessTokenCodec([accessKey]);
  const now = Math.floor(Date.now() / 1000);
  const claims: AccessTokenClaims = {
    accountId: "account",
    familyId: "family",
    publicClientId: "public-client",
    audience: uri,
    scope: "read write",
    issuedAt: now - 60,
    expiresAt: now + 60,
  };
  const family: AccessTokenFamily = {
    accountId: claims.accountId,
    clientId: "client",
    publicClientId: claims.publicClientId,
    grantId: "grant",
    authority: {
      accountId: claims.accountId,
      resourceId: "resource",
      clientId: "client",
      grantId: "grant",
      entitlements: [{ code: "read", generation: "generation" }],
    },
  };
  const index = codec.index(token);
  const record = {
    index,
    familyId: claims.familyId,
    accountId: claims.accountId,
    payload: codec.seal(claims, index),
    expiresAt: new Date(claims.expiresAt * 1000),
  };
  const findAccessToken = vi
    .fn<AccessTokenReader["findAccessToken"]>()
    .mockResolvedValue(record);
  const findActiveFamily = vi
    .fn<AccessTokenReader["findActiveFamily"]>()
    .mockResolvedValue(family);
  const resolve = createAccessTokenResolver(
    { findAccessToken, findActiveFamily },
    codec,
    [{ id: family.authority.resourceId, uri }],
  );
  return {
    claims,
    family,
    codec,
    record,
    findAccessToken,
    findActiveFamily,
    resolve,
  };
}

it("resolves only the stored index, current family and resource-bound claims", async () => {
  const f = fixture();
  await expect(f.resolve(token)).resolves.toEqual({
    credential: f.family.authority,
    scope: ["read", "write"],
  });
  expect(f.findAccessToken).toHaveBeenCalledWith(
    [f.record.index],
    expect.any(Date),
  );
  expect(f.findActiveFamily).toHaveBeenCalledWith(
    f.record.familyId,
    expect.any(Date),
  );
});

it("rejects expired records and missing or inconsistent lineage", async () => {
  const f = fixture();
  f.findAccessToken.mockResolvedValueOnce({
    ...f.record,
    expiresAt: new Date(0),
  });
  await expect(f.resolve(token)).resolves.toBeUndefined();
  expect(f.findActiveFamily).not.toHaveBeenCalled();
  f.findActiveFamily.mockResolvedValueOnce(undefined);
  await expect(f.resolve(token)).resolves.toBeUndefined();
  f.findActiveFamily.mockResolvedValueOnce({
    ...f.family,
    publicClientId: "other",
  });
  await expect(f.resolve(token)).resolves.toBeUndefined();
  f.findActiveFamily.mockResolvedValueOnce({
    ...f.family,
    authority: { ...f.family.authority, resourceId: "other" },
  });
  await expect(f.resolve(token)).resolves.toBeUndefined();
});

it("raises a technical error for an encrypted payload inconsistent with its row", async () => {
  const f = fixture();
  f.findAccessToken.mockResolvedValueOnce({ ...f.record, accountId: "other" });
  await expect(f.resolve(token)).rejects.toThrow("record is inconsistent");
  expect(f.findActiveFamily).not.toHaveBeenCalled();
});

it("does not resolve a sender-constrained credential for Bearer admission", async () => {
  const f = fixture();
  f.findAccessToken.mockResolvedValueOnce({
    ...f.record,
    payload: f.codec.seal(
      { ...f.claims, senderConstrained: true },
      f.record.index,
    ),
  });
  await expect(f.resolve(token)).resolves.toBeUndefined();
  expect(f.findActiveFamily).not.toHaveBeenCalled();
});
