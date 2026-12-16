import { randomUUID } from "node:crypto";

import type { AuditAcceptance } from "@architecture/audit/application";
import type {
  PublishedConfigurationReader,
  SecurityContext,
  SecurityEventRecorder,
} from "@architecture/iam/application";

export class IamAuditSecurityEventRecorder implements SecurityEventRecorder {
  constructor(
    private readonly policies: PublishedConfigurationReader,
    private readonly acceptance: AuditAcceptance,
  ) {}

  async record(
    type: string,
    result: "success" | "denied" | "technical_failure",
    context: SecurityContext,
    metadata: Record<string, unknown> = {},
  ) {
    const id = randomUUID();
    try {
      const policy = await this.policies.readPublished();
      await this.acceptance.accept({
        id,
        type,
        occurredAt: new Date(),
        result,
        context,
        metadata,
        retentionDays: policy.values.audit.retentionDays,
      });
    } catch {
      console.error("Audit preparation failed; event lost", { eventId: id });
    }
  }
}
