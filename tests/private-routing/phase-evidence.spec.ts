import assert from "node:assert/strict";
import { test } from "node:test";

import { newPhase, RunEvidence } from "./phase-evidence.ts";
import { type Sender, ShellGate } from "./sender-gate.ts";
import { phaseBudget, unfilled } from "./shell-policy.ts";

const origin = "https://localhost:5173";
const count = "/v1/notifications/unread-count";
const source = { tab: "A", main: true, profile: false };
const sample: Sender = {
  slot: count,
  shape: true,
  marked: false,
  stack: "assets/ordinary.js:1:2",
};
const noop = () => Promise.resolve();
const active = (serial: number) => ({ ...newPhase("A", serial), armed: true });

test("one legitimate round-trip; the next identical sender cannot reach the synthetic receiver", () => {
  const gate = new ShellGate();
  const learn = {
    ...active(1),
    mode: "learn" as const,
    name: "window",
    remaining: phaseBudget("A", "learn", "window", ["unread=1"]),
  };
  const replay = {
    ...active(2),
    mode: "compare" as const,
    name: "window",
    remaining: phaseBudget("A", "compare", "window", ["unread=1"]),
  };
  const target = new URL(count, origin);
  for (const s of [learn, replay]) {
    assert.equal(gate.deliver(s, source, target, origin, "GET"), false);
    assert.equal(gate.authorize(s, source, sample), null);
    assert.equal(gate.deliver(s, source, target, origin, "GET"), true);
    assert.equal(gate.authorize(s, source, sample), "excess");
    assert.equal(gate.deliver(s, source, target, origin, "GET"), false);
    assert.deepEqual(unfilled(s), []);
  }
});

test("altered shapes, markers, inactive/wrong tab, different initiator, and unscheduled reads are distinct denials", () => {
  const gate = new ShellGate();
  const learn = {
    ...active(1),
    name: "base",
    mode: "learn" as const,
    remaining: new Map([[count, 1]]),
  };
  assert.equal(gate.authorize(learn, source, sample), null);
  const s = {
    ...active(2),
    name: "base",
    mode: "compare" as const,
    remaining: new Map([[count, 1]]),
  };
  assert.equal(
    gate.authorize(s, { ...source, tab: "B" }, sample),
    "inactive-or-wrong-tab",
  );
  assert.equal(
    gate.authorize(s, { ...source, main: false }, sample),
    "inactive-or-wrong-tab",
  );
  assert.equal(
    gate.authorize({ ...s, armed: false }, source, sample),
    "inactive-or-wrong-tab",
  );
  assert.equal(
    gate.authorize(s, source, { ...sample, slot: "/v1/iam/me/exports" }),
    "outside-phase",
  );
  assert.equal(gate.authorize(s, source, { ...sample, shape: false }), "shape");
  assert.equal(
    gate.authorize(s, source, { ...sample, marked: true }),
    "marker",
  );
  assert.equal(
    gate.authorize(s, source, { ...sample, stack: "assets/other.js:1:7" }),
    "initiator",
  );
  assert.equal(
    gate.authorize({ ...s, remaining: new Map() }, source, sample),
    "excess",
  );
  assert.equal(gate.authorize(s, source, sample), null);
  assert.equal(
    gate.deliver(
      s,
      { ...source, tab: "B" },
      new URL(count, origin),
      origin,
      "GET",
    ),
    false,
  );
  assert.equal(
    gate.deliver(s, source, new URL(count + "?extra=1", origin), origin, "GET"),
    false,
  );
  assert.equal(
    gate.deliver(s, source, new URL(count, origin), origin, "GET"),
    true,
  );
});

test("a gap after a clean report stays in the final ledger across unrelated phases", async () => {
  const run = new RunEvidence(),
    first = active(1),
    second = active(2);
  await run.close(first, noop);
  assert.equal(run.failures.length, 0);
  run.observe(first, "sink:console");
  run.observe(undefined, "marked:console");
  await run.close(second, noop);
  assert.deepEqual(
    run.failures.map((f) => [f.phase, f.when, f.reason]),
    [
      [1, "outside-phase", "outside-phase:sink:console"],
      [0, "outside-phase", "outside-phase:marked:console"],
    ],
  );
});

test("a report waits for the page flush and for asset bodies reserved before their response; the failure is attributed to the originating phase", async () => {
  const run = new RunEvidence(),
    s = active(1),
    next = active(2),
    finish = run.beginCheck(s);
  let pageFlushed = false;
  const closing = run.close(s, async () => {
    await Promise.resolve();
    pageFlushed = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(pageFlushed, true);
  assert.equal(s.armed, true);
  finish("asset-digest");
  await closing;
  assert.equal(s.armed, false);
  await run.close(next, noop);
  assert.deepEqual(run.failures, [
    { tab: "A", phase: 1, when: "in-phase", reason: "asset-digest" },
  ]);
});

test("a failed flush or deadline is not a pass, and a late asset failure remains visible", async () => {
  const run = new RunEvidence(),
    s = active(1);
  await run.settle(s, () =>
    Promise.reject(new Error("synthetic private data")),
  );
  const finish = run.beginCheck(s);
  await run.settle(s, noop, 5);
  s.armed = false;
  finish("asset-unreadable");
  assert.deepEqual(
    run.failures.map((f) => [f.when, f.reason]),
    [
      ["in-phase", "observer-not-settled"],
      ["in-phase", "observer-not-settled"],
      ["outside-phase", "asset-unreadable"],
    ],
  );
  assert.ok(!JSON.stringify(run.failures).includes("synthetic private data"));
});

test("unfilled budgets, comparison sinks and marked events survive closing; private values cannot enter report labels", async () => {
  const run = new RunEvidence(),
    s = {
      ...active(3),
      mode: "compare" as const,
      remaining: new Map([[count, 1]]),
    };
  for (const e of [
    "shell-response:/v1/notifications/unread-count:200:false",
    "pageshow:persisted=true:old=false",
    "sink:console",
    "marked:cache",
    "sink:synthetic-private-data",
  ]) {
    run.observe(s, e);
  }
  await run.close(s, noop);
  await run.close(s, noop);
  assert.deepEqual(
    run.failures.map((f) => f.reason),
    [
      "sink:console",
      "marked:cache",
      "unrecognized-observation",
      "budget:" + count,
      "unarmed-report",
    ],
  );
  assert.ok(
    !JSON.stringify([run.failures, s.events]).includes(
      "synthetic-private-data",
    ),
  );
});
