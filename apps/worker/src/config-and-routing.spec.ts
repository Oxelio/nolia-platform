import {
  AUDIT_ACCEPTANCE_TOPIC,
  IAM_AUDITED_TOPICS,
} from "@architecture/audit/application";
import { NOTIFICATION_TOPICS } from "@architecture/notifications/application";
import { expect, it, vi } from "vitest";

import { loadWorkerConfig } from "./config.js";
import { notificationProviders } from "./notification-providers.js";
import { createWorkerRouter } from "./worker-router.js";

const env = {
  WORKER_DATABASE_HOST: "localhost",
  WORKER_DATABASE_PORT: "5432",
  WORKER_DATABASE_NAME: "fixture",
  WORKER_DATABASE_USER: "fixture_worker",
  WORKER_DATABASE_PASSWORD: "test-password",
  WORKER_SMTP_HOST: "mailpit",
  WORKER_SMTP_PORT: "1025",
  WORKER_SMTP_USERNAME: "fixture",
  WORKER_SMTP_PASSWORD: "smtp-password",
  WORKER_SMTP_FROM_ADDRESS: "notification@example.test",
  WORKER_NOTIFICATION_CHANNELS: "email",
};

it("constructs one provider for every enabled channel", () => {
  expect(
    notificationProviders(loadWorkerConfig(env)).map(
      (provider) => provider.channel,
    ),
  ).toEqual(["email"]);
  const config = loadWorkerConfig({
    ...env,
    WORKER_NOTIFICATION_CHANNELS: "email,slack,sms",
    WORKER_SLACK_WEBHOOK_URL: "https://example.test/slack",
    WORKER_SMS_WEBHOOK_URL: "https://example.test/sms",
  });
  expect(
    notificationProviders(config).map((provider) => provider.channel),
  ).toEqual(["email", "slack", "sms"]);
});

it.each([
  {
    WORKER_NOTIFICATION_CHANNELS: "slack",
    WORKER_SLACK_WEBHOOK_URL: "https://example.test/slack",
  },
  { WORKER_NOTIFICATION_CHANNELS: "email,email" },
  { WORKER_NOTIFICATION_CHANNELS: "email,slack" },
  { WORKER_SLACK_WEBHOOK_URL: "https://example.test/slack" },
  { WORKER_SMS_WEBHOOK_URL: "file:///synthetic-sentinel" },
  { WORKER_SMTP_PASSWORD: "" },
  {
    WORKER_SMTP_FROM_ADDRESS:
      "other@example.test, Nolia <notification@example.test>",
  },
  { WORKER_SMTP_FROM_ADDRESS: "notification@example.test\r\n" },
])("rejects incomplete or inconsistent channel settings", (overrides) => {
  expect(() => loadWorkerConfig({ ...env, ...overrides })).toThrow(
    /^Invalid Worker/,
  );
});

it.each([
  '"Nolia, Account Services" <notification@example.test>',
  '"Nolia, Account Services"<notification@example.test>',
  "Nolia Account Services \t<notification@example.test>",
  "Nolia Account Services<notification@example.test>",
])("keeps the configured SMTP display name and mailbox %s", (address) => {
  expect(
    loadWorkerConfig({ ...env, WORKER_SMTP_FROM_ADDRESS: address }).smtp.from,
  ).toBe(address);
});

function handlers() {
  return {
    acceptance: { topics: [AUDIT_ACCEPTANCE_TOPIC], handle: vi.fn() },
    audit: { topics: IAM_AUDITED_TOPICS, handle: vi.fn() },
    notifications: { topics: NOTIFICATION_TOPICS, handle: vi.fn() },
  };
}

it("dispatches each subscribed topic once to every required consumer", async () => {
  const fixtures = handlers();
  const router = createWorkerRouter(fixtures);
  const known = new Set([
    AUDIT_ACCEPTANCE_TOPIC,
    ...IAM_AUDITED_TOPICS,
    ...NOTIFICATION_TOPICS,
  ]);
  for (const topic of [...known, "fixture.unhandled"]) {
    vi.clearAllMocks();
    const event = {
      eventId: "fixture",
      aggregateId: "fixture",
      topic,
      version: 1,
      occurredAt: new Date(),
      context: {},
      payload: {},
    };
    await router.dispatch(event);
    for (const handler of Object.values(fixtures)) {
      expect(handler.handle).toHaveBeenCalledTimes(
        (handler.topics as readonly string[]).includes(topic) ? 1 : 0,
      );
    }
  }
});

it("rejects partial, missing and duplicate consumer registrations", () => {
  const fixtures = handlers();
  const [firstTopic] = NOTIFICATION_TOPICS;
  if (!firstTopic) {
    throw new Error("Missing notification topic fixture");
  }
  expect(() =>
    createWorkerRouter({ ...fixtures, notifications: undefined as never }),
  ).toThrow("Invalid Worker event routing");
  expect(() =>
    createWorkerRouter({
      ...fixtures,
      notifications: {
        ...fixtures.notifications,
        topics: NOTIFICATION_TOPICS.slice(1),
      },
    }),
  ).toThrow("Invalid Worker event routing");
  expect(() =>
    createWorkerRouter({
      ...fixtures,
      notifications: {
        ...fixtures.notifications,
        topics: [...NOTIFICATION_TOPICS, firstTopic],
      },
    }),
  ).toThrow("Invalid Worker event routing");
});
