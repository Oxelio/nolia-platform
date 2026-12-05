import type { IntegrationEvent } from "@architecture/messaging/domain";

import { OutboxRepository } from "#repositories/outbox.repository";

export interface OutboxWorkerLogger {
  error(details: { readonly settled?: boolean }, message: string): void;
}

export interface IntegrationEventDispatcher {
  dispatch(event: IntegrationEvent): Promise<void>;
}

export class OutboxWorker {
  constructor(
    private readonly repository: OutboxRepository,
    private readonly router: IntegrationEventDispatcher,
    private readonly logger: OutboxWorkerLogger = console,
  ) {}

  async drain(batchSize = 50, signal?: AbortSignal): Promise<number> {
    if (signal?.aborted) {
      return 0;
    }
    await this.repository.recoverStale();
    let processed = 0;
    // Settle the current claim before acquiring the next one or stopping.
    while (processed < batchSize && !signal?.aborted) {
      const claim = await this.repository.claim();
      if (!claim) {
        break;
      }
      const { message } = claim;
      try {
        await this.router.dispatch(message.event);
        message.markPublished();
      } catch {
        message.markFailed("dispatch_failed");
      }
      const settled = await this.repository.finalize(claim);
      if (message.status !== "published") {
        this.logger.error({ settled }, "Outbox dispatch failed");
      }
      if (!settled) {
        this.logger.error({}, "Outbox claim expired or replaced");
      }
      processed += 1;
    }
    return processed;
  }
}
