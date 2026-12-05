import { expect, it, vi } from "vitest";

import type { NotificationRepository } from "#repositories/notification.repository";
import type { NotificationPreferenceRepository } from "#repositories/notification-preference.repository";

import {
  createAsynchronousNotifications,
  createInteractiveNotifications,
} from "./create-notifications.js";

function stores() {
  const repository = {
    unreadCount: vi.fn().mockResolvedValue(2),
    claimDelivery: vi.fn().mockResolvedValue(null),
    recoverStaleDeliveries: vi.fn(),
  };
  const preference = { listForRecipient: vi.fn().mockResolvedValue([]) };
  return {
    repository,
    preference,
    notificationRepository: repository as unknown as NotificationRepository,
    preferenceRepository:
      preference as unknown as NotificationPreferenceRepository,
  };
}

const recipientDirectory = {
  findUser: vi.fn(),
  listAdministratorIds: vi.fn(),
  isActiveAdministrator: vi.fn(),
  readAffectedUserDeliveryEligibility: vi.fn(),
};

it("composes inbox and preferences with only their persistence capabilities", async () => {
  const ports = stores();
  const app = createInteractiveNotifications(ports);
  await expect(
    app.unreadCount.execute({ actorUserId: "fixture" }),
  ).resolves.toEqual({ success: true, value: 2 });
  await expect(
    app.getPreferences.execute({ actorUserId: "fixture" }),
  ).resolves.toEqual({ success: true, value: [] });
  expect(ports.repository.unreadCount).toHaveBeenCalledExactlyOnceWith(
    "fixture",
  );
  expect(ports.preference.listForRecipient).toHaveBeenCalledExactlyOnceWith(
    "fixture",
  );
  expect(app).not.toHaveProperty("deliverPending");
});

it("composes async intake and delivery and rejects duplicate providers", async () => {
  const ports = stores();
  const provider = { channel: "email" as const, send: vi.fn() };
  const app = createAsynchronousNotifications({
    ...ports,
    recipientDirectory,
    deliveries: [provider],
  });
  expect(app.integrationEventHandler.topics).toContain("iam.session-started");
  await expect(app.deliverPending.execute()).resolves.toEqual({
    success: true,
    value: 0,
  });
  expect(ports.repository.recoverStaleDeliveries).toHaveBeenCalledOnce();
  expect(provider.send).not.toHaveBeenCalled();
  expect(app).not.toHaveProperty("listNotifications");
  expect(() =>
    createAsynchronousNotifications({
      ...ports,
      recipientDirectory,
      deliveries: [provider, provider],
    }),
  ).toThrow("Duplicate notification delivery channel");
});
