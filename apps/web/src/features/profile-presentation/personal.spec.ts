import { blankDefinition } from "@nolia/agent-profiles";
import { expect, it } from "vitest";

import {
  beginLoad,
  CatalogueHandoff,
  CatalogueLease,
  snapshotLifetime,
} from "./personal";
const id = "00000000-0000-4000-8000-000000000001";
const { instructions: _, ...definition } = {
  ...blankDefinition(),
  name: "Architect",
  activity: "design",
  persona: "Review",
  harness: "Cloud",
  destination: "Host",
  location: "remote",
  model: "1.2",
  reasoning: { kind: "not-configurable" },
  capabilities: ["text"],
};
const profile = { id, writeVersion: 2, materialRevision: 1, definition };
function clock() {
  let wall = 10000,
    mono = 0;
  return {
    wall: () => wall,
    mono: () => mono,
    move: (w: number, m: number) => {
      wall += w;
      mono += m;
    },
  };
}
it("rejects partial, duplicate, foreign, broken or overdisclosing reads atomically; accepts genuinely empty", () => {
  const now = clock(),
    start = beginLoad(now),
    make = (v: unknown) => new CatalogueLease(v, "A", "view-1", start, now);
  for (const wrong of [
    { owner: "A", count: 2, profiles: [profile] },
    { owner: "B", count: 0, profiles: [] },
    { owner: "A", count: 2, profiles: [profile, profile] },
    { owner: "A", count: 1, profiles: [{ ...profile, materialRevision: 3 }] },
    {
      owner: "A",
      count: 1,
      profiles: [
        {
          ...profile,
          definition: { ...definition, instructions: "forbidden" },
        },
      ],
    },
  ]) {
    expect(() => make(wrong)).toThrow();
  }
  expect(make({ owner: "A", count: 0, profiles: [] }).profiles).toEqual([]);
  expect(
    make({ owner: "A", count: 1, profiles: [profile] }).profiles[0],
  ).toMatchObject({ id, checkable: false, configurable: false });
});
it("anchors expiry at request start and never renews after rollback, stale route, session change or history reuse", () => {
  const now = clock(),
    start = beginLoad(now);
  now.move(8 * 60000, 8 * 60000);
  const lease = new CatalogueLease(
    { owner: "A", count: 1, profiles: [profile] },
    "A",
    "view-3",
    start,
    now,
  );
  const box = new CatalogueHandoff();
  box.stage(lease);
  expect(box.forRouter("x", "A", "view-3", true)).toBe(lease);
  expect(box.forRouter("x", "A", "view-3", true)).toBe(lease);
  now.move(-3600000, 7 * 60000);
  expect(lease.valid()).toBe(false);
  expect(box.forRouter("y", "A", "view-3", false)).toBeNull();
  expect(box.forRouter("x", "A", "view-3", false)).toBeNull();
  box.stage(lease);
  expect(box.forRouter("new", "B", "view-3", true)).toBeNull();
  box.stage(lease);
  expect(box.forRouter("next", "A", "view-4", true)).toBeNull();
  expect(snapshotLifetime).toBe(900000);
});

it("only retires reads of the notified owner, including while loading; old attempts cannot cancel a later one", () => {
  const box = new CatalogueHandoff();
  const old = box.beginRead("A", "view-1");
  box.notify("A", id);
  const retry = box.beginRead("A", "view-1");
  old.cancel();
  box.notify("B", id);
  const data = { owner: "A", count: 1, profiles: [profile] };
  expect(() => old.finish(data)).toThrow("changed_catalogue");
  const valid = retry.finish(data);
  box.stage(valid);
  expect(valid.valid()).toBe(true);
  box.notify("B", id);
  expect(valid.valid()).toBe(true);
  box.notify("A", id);
  expect(valid.valid()).toBe(false);
  const discarded = box.beginRead("A", "view-2");
  box.clear();
  expect(() => discarded.finish(data)).toThrow("changed_catalogue");
});
