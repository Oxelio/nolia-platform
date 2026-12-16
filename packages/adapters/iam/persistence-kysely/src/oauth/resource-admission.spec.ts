import type {
  DelegatedAuthorization,
  DelegatedAuthorizationReader,
  SecurityEventRecorder,
} from "@architecture/iam/application";
import { expect, it, vi } from "vitest";

import type { ResolveAccessToken } from "./access-token.contracts.js";
import { createOAuthResourceAdmission } from "./resource-admission.js";

const input = {
  resourceId: "resource",
  permission: "write",
  deadline: 123,
};

function fixture() {
  const reader: DelegatedAuthorizationReader = {
    eligibleAccount: vi.fn(),
    client: vi.fn(),
    grant: vi.fn(),
    activeGrant: vi.fn(),
    currentGrants: vi.fn(),
    freshness: vi.fn(),
  };
  const accessTokenAuthority = vi.fn<ResolveAccessToken>();
  const run = vi.fn<Parameters<typeof createOAuthResourceAdmission>[0]>(
    (_deadline, evaluate) =>
      evaluate({ reader, resolveAccessToken: accessTokenAuthority }),
  );
  const evaluateAdmission =
    vi.fn<DelegatedAuthorization["evaluateAdmission"]>();
  const record = vi.fn<SecurityEventRecorder["record"]>();
  const admit = createOAuthResourceAdmission(
    run,
    { evaluateAdmission },
    { record },
  );
  return {
    admit,
    reader,
    run,
    record,
    evaluateAdmission,
    accessTokenAuthority,
  };
}

it.each([
  { token: undefined, code: "delegated_authorization.missing_credential" },
  { token: "", code: "delegated_authorization.unusable_credential" },
  { token: "synthetic", code: "delegated_authorization.unusable_credential" },
])("records one anonymous denial for $code", async ({ token, code }) => {
  const f = fixture();
  f.accessTokenAuthority.mockResolvedValue(undefined);
  expect(await f.admit({ ...input, token })).toEqual({
    success: false,
    error: { code },
  });
  expect(f.run).toHaveBeenCalledExactlyOnceWith(
    input.deadline,
    expect.any(Function),
  );
  expect(f.accessTokenAuthority).toHaveBeenCalledTimes(
    token === undefined ? 0 : 1,
  );
  expect(f.evaluateAdmission).not.toHaveBeenCalled();
  expect(f.record).toHaveBeenCalledExactlyOnceWith(
    "iam.delegated-authorization-denied",
    "denied",
    { actorType: "anonymous" },
    { reason: "resource_admission_denied" },
  );
});

it("evaluates verified authority once and keeps attribution out of the denial result", async () => {
  const f = fixture();
  const credential = {
    accountId: "subject",
    clientId: "client",
    resourceId: input.resourceId,
    grantId: "grant",
    entitlements: [{ code: "read", generation: "generation" }],
  };
  f.accessTokenAuthority.mockResolvedValue({ credential, scope: ["read"] });
  const decision = {
    success: false,
    error: {
      code: "delegated_authorization.insufficient_permission",
      recoveryPermission: "write",
    },
  } as const;
  f.evaluateAdmission.mockResolvedValue({
    decision,
    subjectId: credential.accountId,
  });

  expect(
    await f.admit({ ...input, token: "synthetic", advisoryPermission: "read" }),
  ).toEqual(decision);
  expect(f.evaluateAdmission).toHaveBeenCalledExactlyOnceWith(f.reader, {
    credential,
    intendedResourceId: input.resourceId,
    permission: input.permission,
    scope: ["read"],
    advisoryPermission: "read",
  });
  expect(f.record).toHaveBeenCalledExactlyOnceWith(
    "iam.delegated-authorization-denied",
    "denied",
    {
      actorType: "user",
      subjectId: credential.accountId,
      actorId: credential.accountId,
    },
    { reason: "resource_admission_denied" },
  );
});

it("propagates a transaction failure without recording a denial", async () => {
  const f = fixture();
  const failure = new Error("test transaction failure");
  f.run.mockImplementationOnce(async (_deadline, evaluate) => {
    await evaluate({
      reader: f.reader,
      resolveAccessToken: f.accessTokenAuthority,
    });
    throw failure;
  });
  await expect(f.admit({ ...input, token: undefined })).rejects.toBe(failure);
  expect(f.record).not.toHaveBeenCalled();
});

it("preserves access-token storage failures as technical failures", async () => {
  const f = fixture();
  const failure = new Error("test access-token lookup failure");
  f.accessTokenAuthority.mockRejectedValueOnce(failure);
  await expect(f.admit({ ...input, token: "synthetic" })).rejects.toBe(failure);
  expect(f.evaluateAdmission).not.toHaveBeenCalled();
  expect(f.record).not.toHaveBeenCalled();
});

it("preserves the denial recorder's rejection", async () => {
  const f = fixture();
  const failure = new Error("test Audit rejection");
  f.record.mockRejectedValueOnce(failure);
  await expect(f.admit({ ...input, token: undefined })).rejects.toBe(failure);
  expect(f.record).toHaveBeenCalledTimes(1);
});
