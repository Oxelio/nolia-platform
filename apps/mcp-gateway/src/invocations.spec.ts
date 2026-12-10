import { expect, it, vi } from "vitest";

import { Invocations } from "./invocations.js";

function reserve(store: Invocations, signal = new AbortController().signal) {
  const result = store.reserve({
    intent: Object.freeze({ operation: "bootstrap" }),
    credential: undefined,
    peer: "protocol.internal",
    deadline: performance.now() + 100,
    signal,
  });
  if (!result) {
    throw new Error("Missing reservation");
  }
  return result;
}

it("claims once inside the originating store and preserves the bound peer", async () => {
  const original = new Invocations("first");
  const another = new Invocations("second");
  const slot = reserve(original);
  try {
    expect(another.claim(slot.reference, "protocol.internal").kind).toBe(
      "inactive",
    );
    expect(original.claim(slot.reference, "different.internal").kind).toBe(
      "inactive",
    );
    const results = await Promise.all(
      Array.from({ length: 5 }, async () => {
        await Promise.resolve();
        const claim = original.claim(slot.reference, "protocol.internal");
        if (claim.kind === "claimed") {
          claim.settle();
        }
        return claim.kind;
      }),
    );
    expect(results).toEqual([
      "claimed",
      "inactive",
      "inactive",
      "inactive",
      "inactive",
    ]);
  } finally {
    slot.release();
  }
});

it("rejects cancelled and expired reservations", () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  try {
    const store = new Invocations("gateway");
    const abort = new AbortController();
    const cancelled = reserve(store, abort.signal);
    const expired = reserve(store);
    abort.abort();
    vi.advanceTimersByTime(100);
    expect(store.claim(expired.reference, "protocol.internal").kind).toBe(
      "inactive",
    );
    expect(store.claim(cancelled.reference, "protocol.internal").kind).toBe(
      "inactive",
    );
  } finally {
    vi.useRealTimers();
  }
});

it("retains execution capacity after response release until settlement", () => {
  const store = new Invocations("gateway", 1);
  const first = reserve(store);
  const execution = store.claim(first.reference, "protocol.internal");
  if (execution.kind !== "claimed") {
    throw new Error("Missing execution");
  }
  first.release();
  const second = reserve(store);
  try {
    expect(store.claim(second.reference, "protocol.internal").kind).toBe(
      "overloaded",
    );
    execution.settle();
    expect(store.claim(second.reference, "protocol.internal").kind).toBe(
      "inactive",
    );
  } finally {
    store.clear();
  }
});
