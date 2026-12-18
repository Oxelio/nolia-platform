import { describe, expect, it } from "vitest";

import { AggregateRoot } from "./aggregate-root.js";
import { DomainEvent } from "./domain-event.js";
import { Entity } from "./entity.js";
import { Identifier } from "./identifier.js";
import { Result } from "./result.js";
import { ValueObject } from "./value-object.js";

class TestValueObject extends ValueObject<{ value: string }> {
  static create(properties: { value: string }): TestValueObject {
    return new TestValueObject(properties);
  }
}

class TestEntity extends Entity<{ identifier: Identifier }> {
  static create(properties: { identifier: Identifier }): TestEntity {
    return new TestEntity(properties);
  }
}

class TestAggregateRoot extends AggregateRoot<{ identifier: Identifier }> {
  static create(identifier: Identifier): TestAggregateRoot {
    return new TestAggregateRoot({ identifier });
  }

  change(
    details?: Pick<DomainEvent, "eventId" | "occurredAt" | "payload">,
  ): void {
    this.recordDomainEvent(
      new DomainEvent({
        type: "test.changed",
        aggregateId: this.identifier.value,
        payload: {},
        ...details,
      }),
    );
  }
}

class TestIdentifier extends Identifier {
  constructor(value: string) {
    super({ value });
  }
}

describe("foundation domain primitives", () => {
  it("compares value objects and entities by their values and type", () => {
    expect(
      TestValueObject.create({ value: "a" }).equals(
        TestValueObject.create({ value: "a" }),
      ),
    ).toBe(true);

    const identifier = new TestIdentifier("user-1");
    expect(
      TestEntity.create({ identifier }).equals(
        TestEntity.create({ identifier }),
      ),
    ).toBe(true);
    expect(TestEntity.create({ identifier }).equals({} as TestEntity)).toBe(
      false,
    );
  });

  it("creates discriminated success and failure results", () => {
    expect(Result.success("value")).toEqual({ success: true, value: "value" });
    expect(Result.failure("error")).toEqual({ success: false, error: "error" });
  });

  it("models an aggregate root as an entity with identity semantics", () => {
    const root = TestAggregateRoot.create(new TestIdentifier("aggregate-1"));

    expect(root).toBeInstanceOf(Entity);
    expect(root.identifier.value).toBe("aggregate-1");
  });

  it("records and releases domain events", () => {
    const root = TestAggregateRoot.create(new TestIdentifier("aggregate-1"));

    root.change();

    expect(root.pendingDomainEvents).toHaveLength(1);
    expect(root.pullDomainEvents()).toHaveLength(1);
    expect(root.pendingDomainEvents).toHaveLength(0);
  });

  it("releases both events with the same tag on the first pull", () => {
    const root = TestAggregateRoot.create(new TestIdentifier("aggregate-1"));
    const occurredAt = new Date("2020-01-01T00:00:00.000Z");

    for (const eventId of ["evt-b", "evt-a"]) {
      root.change({ eventId, occurredAt, payload: { tag: "shared" } });
    }

    const eventPairs = (events: readonly DomainEvent[]) =>
      events
        .map(({ eventId, payload }) => ({ eventId, tag: payload["tag"] }))
        .sort((left, right) => left.eventId.localeCompare(right.eventId));
    const expected = [
      { eventId: "evt-a", tag: "shared" },
      { eventId: "evt-b", tag: "shared" },
    ];

    expect(eventPairs(root.pendingDomainEvents)).toEqual(expected);
    expect(eventPairs(root.pullDomainEvents())).toEqual(expected);
    expect(root.pendingDomainEvents).toEqual([]);
    expect(root.pullDomainEvents()).toEqual([]);
  });
});
