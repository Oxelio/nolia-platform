import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { matrix } from "./matrix.mjs";
import {
  changed,
  controls,
  expectedStatus,
  matches,
  operations,
  preferenceFor,
  raw,
  wireBody,
} from "./wire.mjs";

const packet = (json) => ({
  op: "put",
  method: "PUT",
  path: "/test?view=one",
  media: "application/json",
  body: wireBody(JSON.stringify(json)),
});

test("match every request dimension; ignore only JSON object key order", () => {
  const a = packet({ enabled: false, nest: [1, { a: true, b: null }] });
  const reordered = packet({ nest: [1, { b: null, a: true }], enabled: false });
  assert.equal(matches(a, reordered), true);
  for (const other of [
    { ...a, op: "get" },
    { ...a, method: "POST" },
    { ...a, path: "/test?view=two" },
    { ...a, media: null },
    { ...a, body: null },
    packet({ enabled: "false", nest: [1, { a: true, b: null }] }),
    packet({ enabled: false, nest: [1, { a: true }] }),
    packet({ enabled: false, nest: [{ a: true, b: null }, 1] }),
    packet({ enabled: false, nest: [1, { a: true, b: null }], extra: true }),
  ])
    assert.equal(matches(a, other), false);
  assert.equal(matches(packet(null), { ...packet(null), body: null }), false);
  assert.equal(
    matches(
      { ...a, media: "text/plain" },
      { ...reordered, media: "text/plain" },
    ),
    false,
  );
});
test("ordinary bytes are never normalized; the four controls do not modify their source", () => {
  const signup = {
    status: 201,
    media: "application/json; charset=utf-8",
    body: wireBody(
      ' { "data" : { "userId" : ' + JSON.stringify(randomUUID()) + " } }\n",
    ),
  };
  const get = {
    status: 200,
    media: "application/json",
    body: wireBody(
      JSON.stringify({ data: [{ channel: "email", enabled: false }] }),
    ),
  };
  const before = signup.body,
    getBefore = get.body;
  assert.equal(changed(signup, "original").body, before);
  const added = JSON.parse(raw(changed(signup, "add-field").body)).data;
  assert.equal(
    typeof added.userId === "string" && added.extraPilotField === true,
    true,
  );
  assert.equal(
    Object.hasOwn(
      JSON.parse(raw(changed(signup, "rename-field").body)).data,
      "userId",
    ),
    false,
  );
  assert.equal(
    typeof JSON.parse(raw(changed(get, "string-flag", "email").body)).data[0]
      .enabled,
    "string",
  );
  const empty = changed(get, "empty-get");
  assert.equal(empty.status, 204);
  assert.equal(empty.media, null);
  assert.equal(raw(empty.body).length, 0);
  assert.equal(signup.body === before && get.body === getBefore, true);
});

test("select the configured channel with multiple disabled channels, in either order", () => {
  const rows = [
    { channel: "sms", enabled: false },
    { channel: "email", enabled: false },
    { channel: "slack", enabled: true },
  ];
  for (const list of [rows, [...rows].reverse()]) {
    const original = {
      status: 200,
      media: "application/json",
      body: wireBody(JSON.stringify({ data: list })),
    };
    const values = JSON.parse(
      raw(changed(original, "string-flag", "email").body),
    ).data;
    assert.equal(preferenceFor(values, "email").enabled, "false");
    assert.equal(preferenceFor(values, "sms").enabled, false);
    assert.equal(preferenceFor(values, "slack").enabled, true);
    const shuffled = JSON.parse(
      raw(changed(original, "shuffled", "email").body),
    ).data;
    assert.equal(preferenceFor(shuffled, "email").enabled, false);
    for (const [control, observed] of [
      ["missing-target", "missing"],
      ["duplicate-target", "duplicate"],
    ]) {
      const bad = JSON.parse(
        raw(changed(original, control, "email").body),
      ).data;
      assert.throws(() => preferenceFor(bad, "email"), {
        field: "preferences.channel-count",
        observed,
      });
    }
    assert.equal(
      preferenceFor(JSON.parse(raw(original.body)).data, "email").enabled,
      false,
    );
  }
  for (const [list, observed] of [
    [[{ channel: "sms", enabled: false }], "missing"],
    [[rows[1], rows[1]], "duplicate"],
  ]) {
    const absent = {
      status: 200,
      media: "application/json",
      body: wireBody(JSON.stringify({ data: list })),
    };
    assert.throws(() => changed(absent, "string-flag", "email"), {
      field: "preferences.channel-count",
      observed,
    });
  }
});

const sides = { B: "B", C: "C" };
const directions = ["B->B", "C->C", "B->C", "C->B"];
const operationRequests = (consumer) =>
  operations.map((op) => ({
    ...packet(op === "signup" ? { sample: consumer } : { same: true }),
    op,
  }));
const comparisons = (entries) =>
  controls
    .filter(([op]) => entries.some((e) => e.request.op === op))
    .map(([op, control, witness, observed]) => ({
      op,
      control,
      witness,
      observed,
    }));

function carrier(refusingProducer, rejectConsumer) {
  return async (side, app, job) => {
    if (app === "web") {
      if (!job.captures) return operationRequests(side);
      assert.equal(
        job.captures.every((c) => c.kind === "captured"),
        true,
      );
      return comparisons(job.captures);
    }
    return job.requests.map((request) => {
      if (
        side === refusingProducer &&
        request.op === "signup" &&
        matches(request, operationRequests(rejectConsumer)[0])
      ) {
        return { kind: "rejected", request, status: 400 };
      }
      return {
        kind: "captured",
        request,
        wire: { status: expectedStatus[request.op], body: "", media: null },
      };
    });
  };
}

test("a mixed refusal keeps all pairs, recovers unaffected operations, and remains invalid", async () => {
  // Put the failure before the last pair to prove later pairs actually run.
  for (const [producer, consumer] of [
    ["B", "C"],
    ["C", "B"],
    ["B", "B"],
  ]) {
    const rows = [];
    const result = await matrix(
      sides,
      {},
      (row) => rows.push(row),
      carrier(producer, consumer),
    );
    assert.equal(result.valid, false);
    assert.equal(result.requests.length, 5); // preferences and disabled deduplicate with both consumers
    const replays = rows.filter((row) => row.stage === "replay");
    assert.deepEqual(
      replays.map((pair) => pair.direction),
      directions,
    );
    const affected = producer + "->" + consumer;
    for (const pair of replays) {
      assert.equal(pair.valid, pair.direction !== affected);
      if (pair.direction === affected) {
        assert.deepEqual(pair.refusals, [
          {
            op: "signup",
            outcome: "rejected",
            field: "producer.status",
            expectedStatus: 201,
            observedStatus: 400,
          },
        ]);
        assert.equal(pair.notReplayed, 3);
        assert.equal(
          pair.witnesses.some((row) => row.op === "signup"),
          false,
        );
        assert.equal(
          pair.witnesses.some((row) => row.op === "get"),
          true,
        );
      } else {
        assert.equal(pair.refusals.length, 0);
        assert.equal(pair.witnesses.length, controls.length);
      }
    }
    const capture = rows.find(
      (row) => row.stage === "capture" && row.side === producer,
    );
    assert.equal(capture.count, 4);
    assert.deepEqual(
      capture.observations.find((row) => row.outcome === "rejected").consumers,
      [consumer],
    );
    assert.deepEqual(
      capture.observations.find((row) => row.op === "get").consumers,
      ["B", "C"],
    );
  }
});

test("infrastructure failures are neither captured as a refusal nor relabeled compatible", async () => {
  const rows = [];
  const pass = carrier();
  const fail = async (side, app, job) => {
    if (side === "C" && app === "api") throw new Error("runner unavailable");
    return pass(side, app, job);
  };
  await assert.rejects(
    matrix(sides, {}, (row) => rows.push(row), fail),
    { message: "runner unavailable" },
  );
  assert.equal(
    rows.some((row) => row.stage === "replay"),
    false,
  );
  assert.equal(
    rows.some((row) =>
      row.observations?.some((entry) => entry.outcome === "rejected"),
    ),
    false,
  );
});
