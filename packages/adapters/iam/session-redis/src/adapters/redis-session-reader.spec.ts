import {
  SessionIdentifierValueObject,
  UserIdentifierValueObject,
} from "@architecture/iam/domain";
import { describe, expect, it, vi } from "vitest";

import { RedisSessionReader } from "./redis-session-reader.js";

describe("read-only Redis session access", () => {
  it("reads the existing record and retains its exact expiry and version", async () => {
    const identifier = SessionIdentifierValueObject.generate();
    const userId = UserIdentifierValueObject.generate();
    const expiresAt = new Date(Date.now() + 60_000);
    const createdAt = new Date();
    const get = vi.fn().mockResolvedValue(
      JSON.stringify({
        userId: userId.value,
        userSessionVersion: 3,
        expiresAt: expiresAt.toISOString(),
        createdAt: createdAt.toISOString(),
        lastActivityAt: createdAt.toISOString(),
      }),
    );

    await expect(
      new RedisSessionReader({ get }).findById(identifier),
    ).resolves.toMatchObject({
      identifier,
      userId,
      userSessionVersion: 3,
      expiresAt,
    });
    expect(get).toHaveBeenCalledExactlyOnceWith(`session:${identifier.value}`);
  });

  it("lets a dependency failure propagate beyond the session reader", async () => {
    const failure = new Error("synthetic Redis failure");
    const get = vi.fn().mockRejectedValue(failure);
    await expect(
      new RedisSessionReader({ get }).findById(
        SessionIdentifierValueObject.generate(),
      ),
    ).rejects.toBe(failure);
  });
});
