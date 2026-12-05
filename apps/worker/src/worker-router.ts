import {
  AUDIT_ACCEPTANCE_TOPIC,
  IAM_AUDITED_TOPICS,
} from "@architecture/audit/application";
import {
  type IntegrationEventHandler,
  IntegrationEventRouter,
} from "@architecture/messaging/application";
import { NOTIFICATION_TOPICS } from "@architecture/notifications/application";

const subscriptions = {
  acceptance: [AUDIT_ACCEPTANCE_TOPIC],
  audit: IAM_AUDITED_TOPICS,
  notifications: NOTIFICATION_TOPICS,
} satisfies Record<string, readonly string[]>;

type WorkerHandlers = Record<
  keyof typeof subscriptions,
  IntegrationEventHandler
>;

export function createWorkerRouter(
  handlers: WorkerHandlers,
): IntegrationEventRouter {
  const keys = Object.keys(subscriptions) as (keyof WorkerHandlers)[];
  const required = keys.map((key) => {
    const handler = handlers[key];
    const expected = new Set<string>(subscriptions[key]);
    if (
      handler?.topics.length !== expected.size ||
      new Set(handler.topics).size !== expected.size ||
      handler.topics.some((topic) => !expected.has(topic))
    ) {
      throw new Error("Invalid Worker event routing");
    }
    return handler;
  });
  if (new Set(required).size !== required.length) {
    throw new Error("Duplicate Worker event handler");
  }
  return new IntegrationEventRouter(required);
}
