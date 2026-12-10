import { expect, it } from "vitest";

import { consumeRequest, operationOutcomes, protocolRequest } from "./index.js";

it("accepts only the opaque invocation reference on the consume path", () => {
  const reference = "a".repeat(64);
  expect(consumeRequest.safeParse({ reference }).success).toBe(true);
  expect(consumeRequest.safeParse({ reference, arguments: {} }).success).toBe(
    false,
  );
  expect(
    consumeRequest.safeParse({ reference: "opaque-but-invalid" }).success,
  ).toBe(false);
});

it("checks operation-specific successes and forbids extra output fields", () => {
  expect(operationOutcomes.bootstrap.safeParse({ kind: "ok" }).success).toBe(
    true,
  );
  expect(
    operationOutcomes.get_my_account.safeParse({ kind: "ok" }).success,
  ).toBe(false);
  expect(
    operationOutcomes.get_my_account.safeParse({
      kind: "ok",
      data: {
        identifier: "fixture",
        creationDate: "2020-02-29",
        id: "internal",
      },
    }).success,
  ).toBe(false);
  expect(
    operationOutcomes.set_notification_preference.safeParse({
      kind: "ok",
      data: { channel: "sms", enabled: true },
    }).success,
  ).toBe(true);
});

it("permits only the private exchange header allowlist and finite budget", () => {
  const envelope = {
    message: { jsonrpc: "2.0", id: "fixture", method: "ping" },
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    remainingMs: 6000,
  };
  expect(protocolRequest.safeParse(envelope).success).toBe(true);
  expect(
    protocolRequest.safeParse({ ...envelope, remainingMs: 6001 }).success,
  ).toBe(false);
  expect(
    protocolRequest.safeParse({
      ...envelope,
      headers: { ...envelope.headers, authorization: "synthetic" },
    }).success,
  ).toBe(false);
});

it("keeps every channel distinct in the combined preference outcome", () => {
  const result = {
    kind: "ok",
    data: {
      preferences: [
        { channel: "email", enabled: true },
        { channel: "slack", enabled: false },
        { channel: "sms", enabled: true },
      ],
      canChange: false,
    },
  };
  const snapshot = operationOutcomes.get_notification_preferences;
  expect(snapshot.safeParse(result).success).toBe(true);
  const duplicate = {
    ...result,
    data: {
      ...result.data,
      preferences: result.data.preferences.map((preference) => ({
        ...preference,
        channel: "email",
      })),
    },
  };
  expect(snapshot.safeParse(duplicate).success).toBe(false);
});
