import assert from "node:assert/strict";
import { test } from "node:test";

import { FetchEvidence, type FetchTerminal } from "./fetch-evidence.ts";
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
  assert.ok(finish);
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
  assert.ok(finish);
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
    "pageshow:persisted=true:old=false",
    "sink:console",
    "marked:cache",
    "sink:synthetic-private-data",
  ]) {
    run.observe(s, e);
  }
  run.shellResponse(s, "unread", 200, false);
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

const ordinaryResponse = {
  kind: "response",
  status: 200,
  refused: false,
} as const;
const refusalResponse = {
  kind: "response",
  status: 401,
  refused: true,
} as const;
const ordinaryWitness = "shell-response:/v1/notifications/unread-count";
const fixtureOrigin = () => ({
  ...active(1),
  remaining: phaseBudget("A", "entry", "startup", ["unread=1"]),
});

test("closes only after both sender terminal and started network receipts; the next zero-credit phase sees neither response", async () => {
  const phase = fixtureOrigin(),
    gate = new ShellGate(),
    run = new RunEvidence(),
    frame = {};
  const fetches = new FetchEvidence(run, gate),
    reservation = fetches.begin(phase, frame);
  assert.ok(reservation);
  assert.equal(
    fetches.authorize(phase, frame, source, reservation, sample),
    true,
  );
  assert.equal(
    gate.deliver(phase, source, new URL(count, origin), origin, "GET"),
    true,
  );
  const wire = run.beginCheck(phase),
    asset = run.beginCheck(phase);
  assert.ok(wire && asset);
  const closing = run.close(phase, noop);
  assert.equal(phase.draining, true);
  wire();
  asset();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(
    phase.armed,
    true,
    "receipt is still pending after the wire drained",
  );
  fetches.finish(phase, frame, reservation, ordinaryResponse);
  await closing;
  assert.equal(phase.armed, false);
  assert.deepEqual(phase.events, [ordinaryWitness + ":200:false"]);
  const quiet = active(2);
  await run.close(quiet, noop);
  assert.deepEqual(quiet.events, []);
  assert.deepEqual(run.failures, []);
});

test("drain rejects a new attempt at both layers before waiting for a prior asset", async () => {
  const phase = fixtureOrigin(),
    run = new RunEvidence(),
    gate = new ShellGate(),
    frame = {};
  const fetches = new FetchEvidence(run, gate),
    started = fetches.begin(phase, frame);
  const asset = run.beginCheck(phase);
  assert.ok(started && asset);
  const closing = run.close(phase, noop);
  assert.equal(fetches.begin(phase, frame), null);
  assert.equal(run.beginCheck(phase), null);
  assert.equal(fetches.authorize(phase, frame, source, started, sample), false);
  assert.equal(phase.remaining.get(count), 1);
  fetches.finish(phase, frame, started, { kind: "denied" });
  asset();
  await closing;
  assert.deepEqual(
    run.failures.map((f) => [f.phase, f.reason]),
    [
      [1, "request-during-drain:fetch"],
      [1, "request-during-drain:wire"],
      [1, "fetch:authorization-during-drain"],
      [1, "budget:" + count],
    ],
  );
});
for (const terminal of [
  refusalResponse,
  { kind: "network-error" },
] satisfies FetchTerminal[]) {
  test(
    "timeout fails closed and keeps a late " +
      terminal.kind +
      " with its originating phase",
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const phase = fixtureOrigin(),
        run = new RunEvidence(),
        gate = new ShellGate(),
        frame = {};
      const fetches = new FetchEvidence(run, gate);
      const started = fetches.begin(phase, frame);
      assert.ok(started);
      assert.equal(
        fetches.authorize(phase, frame, source, started, sample),
        true,
      );
      assert.equal(
        gate.deliver(phase, source, new URL(count, origin), origin, "GET"),
        true,
      );
      const wire = run.beginCheck(phase);
      assert.ok(wire);
      const closing = run.close(phase, noop, 10);
      t.mock.timers.tick(10);
      await closing;
      assert.equal(phase.armed, false);
      // In the real operator the timeout prevents arming again. Exercise a later phase anyway.
      const quiet = active(2);
      fetches.finish(quiet, frame, started, terminal);
      wire("wire-request-failed");
      await run.close(quiet, noop);
      assert.deepEqual(phase.events, []);
      assert.deepEqual(quiet.events, []);
      assert.deepEqual(
        run.failures.map((f) => [f.phase, f.when, f.reason]),
        [
          [1, "in-phase", "observer-not-settled"],
          [1, "outside-phase", "late-fetch:" + terminal.kind],
          [1, "outside-phase", "wire-request-failed"],
        ],
      );
    },
  );
}

test("unbound shell receipts and completions in another frame never enter an active phase", async () => {
  const phase = fixtureOrigin(),
    run = new RunEvidence(),
    gate = new ShellGate(),
    frame = {};
  const fetches = new FetchEvidence(run, gate);
  const started = fetches.begin(phase, frame);
  assert.ok(started);
  assert.equal(fetches.authorize(phase, frame, source, started, sample), true);
  assert.equal(
    gate.deliver(phase, source, new URL(count, origin), origin, "GET"),
    true,
  );
  const quiet = active(2);
  fetches.finish(quiet, {}, started, refusalResponse);
  run.observe(quiet, ordinaryWitness + ":401:true");
  fetches.finish(phase, frame, started, ordinaryResponse);
  fetches.finish(quiet, frame, started, refusalResponse);
  await run.close(phase, noop);
  await run.close(quiet, noop);
  assert.deepEqual(phase.events, [ordinaryWitness + ":200:false"]);
  assert.deepEqual(quiet.events, []);
  assert.deepEqual(
    run.failures.map((f) => [f.phase, f.reason]),
    [
      [1, "fetch-unmatched-ticket"],
      [2, "unrecognized-observation"],
      [1, "fetch-duplicate-terminal"],
    ],
  );
});

test("bad terminal labels yield a fixed failure without copying input into the ledger", async () => {
  const phase = fixtureOrigin(),
    run = new RunEvidence(),
    frame = {};
  const fetches = new FetchEvidence(run, new ShellGate());
  const started = fetches.begin(phase, frame);
  assert.ok(started);
  fetches.finish(phase, frame, started, {
    kind: "unrecognized-synthetic-text",
  } as unknown as FetchTerminal);
  await run.close(phase, noop);
  assert.deepEqual(
    run.failures.map((f) => f.reason),
    ["invalid-fetch-terminal", "budget:" + count],
  );
});
