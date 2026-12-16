import type {
  AuditAcceptance,
  AuditAccountExporter,
} from "@architecture/audit/application";
import type {
  AccountAuditData,
  PublishedConfigurationReader,
  RecoveryOriginLimiter,
  SecurityEventRecorder,
} from "@architecture/iam/application";
import { IamAuditSecurityEventRecorder } from "@architecture/iam-audit-bridge";

export class AuditSecurityEventsAdapter
  implements SecurityEventRecorder, RecoveryOriginLimiter, AccountAuditData
{
  private readonly recorder: IamAuditSecurityEventRecorder;

  constructor(
    private readonly accountExporter: AuditAccountExporter,
    policies: PublishedConfigurationReader,
    acceptance: AuditAcceptance,
    private readonly origins: RecoveryOriginLimiter,
  ) {
    this.recorder = new IamAuditSecurityEventRecorder(policies, acceptance);
  }

  record(...args: Parameters<SecurityEventRecorder["record"]>) {
    return this.recorder.record(...args);
  }

  countRecent(fingerprint: string, since: Date) {
    return this.origins.countRecent(fingerprint, since);
  }

  async exportFor(userId: string) {
    return (await this.accountExporter.exportFor(userId)).map((entry) => ({
      id: entry.id,
      type: entry.type,
      occurred_at: entry.occurredAt,
      result: entry.result,
      actor_type: entry.actorType,
    }));
  }
}
