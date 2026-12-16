import type { AuditAcceptance } from "@architecture/audit/application";
import type { PublishedConfigurationReader } from "@architecture/iam/application";
import { DEFAULT_SECURITY_POLICY } from "@architecture/iam/domain";
import { describe, expect, it, vi } from "vitest";

import { IamAuditSecurityEventRecorder } from "./iam-audit-security-event.recorder.js";

function fixture() {
  const retentionDays = 30;
  const readPublished = vi
    .fn<PublishedConfigurationReader["readPublished"]>()
    .mockResolvedValue({
      id: "policy",
      version: 1,
      values: {
        ...DEFAULT_SECURITY_POLICY,
        audit: { ...DEFAULT_SECURITY_POLICY.audit, retentionDays },
      },
      createdBy: "system",
      createdAt: new Date(),
      previousRevisionId: null,
    });
  const accept = vi
    .fn<AuditAcceptance["accept"]>()
    .mockResolvedValue(undefined);
  return {
    accept,
    readPublished,
    recorder: new IamAuditSecurityEventRecorder({ readPublished }, { accept }),
    retentionDays,
  };
}

describe("IAM security event acceptance", () => {
  it("uses the current published retention and preserves event attribution", async () => {
    const { accept, readPublished, recorder, retentionDays } = fixture();
    const context = { actorType: "anonymous" } as const;
    await recorder.record(
      "iam.delegated-authorization-denied",
      "denied",
      context,
    );

    expect(readPublished).toHaveBeenCalledOnce();
    expect(accept).toHaveBeenCalledExactlyOnceWith({
      id: expect.any(String),
      occurredAt: expect.any(Date),
      type: "iam.delegated-authorization-denied",
      result: "denied",
      context,
      metadata: {},
      retentionDays,
    });
  });

  it.each(["readPublished", "accept"] as const)(
    "reports loss by event ID when %s fails",
    async (dependency) => {
      const state = fixture();
      const log = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      state[dependency].mockRejectedValueOnce(
        new Error("synthetic private data"),
      );
      try {
        await expect(
          state.recorder.record(
            "iam.delegated-authorization-denied",
            "denied",
            {
              actorType: "anonymous",
            },
          ),
        ).resolves.toBeUndefined();
        expect(log).toHaveBeenCalledExactlyOnceWith(
          "Audit preparation failed; event lost",
          { eventId: expect.any(String) },
        );
      } finally {
        log.mockRestore();
      }
    },
  );
});
