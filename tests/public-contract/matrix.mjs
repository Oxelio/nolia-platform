import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execute, focus, git, timed, vitest } from "./checkout.mjs";
import {
  check,
  controls,
  expectedStatus,
  matches,
  operations,
  safeObserved,
  safeReplayField,
  Witness,
} from "./wire.mjs";

async function driver(dir, app, job) {
  const home = path.join(dir, "apps", app),
    suffix = app === "web" ? "tsx" : "ts";
  const { code, reply } = await execute(
    home,
    process.execPath,
    [
      vitest(home),
      "run",
      "--pool=threads",
      "--maxWorkers=1",
      "--silent=true",
      "nolia-public-contract-opt-in.spec." + suffix,
    ],
    { packet: job, timeout: 120000 },
  );
  check(code === 0, "driver." + app + ".not-evaluated");
  if (reply?.ok === false) throw new Witness(reply.field, reply.observed);
  check(reply?.ok === true, "driver." + app + ".not-evaluated");
  return reply.result;
}

function distinct(discovered) {
  const unique = [];
  for (const [consumer, list] of Object.entries(discovered)) {
    check(
      list.length === operations.length &&
        operations.every((op) => list.filter((r) => r.op === op).length === 1),
      "request.discovery",
    );
    for (const request of list) {
      const known = unique.find((item) => matches(item.request, request));
      if (known) known.consumers.push(consumer);
      else unique.push({ request, consumers: [consumer] });
    }
  }
  return unique;
}

function associate(result, unique) {
  check(result.length === unique.length, "capture.count");
  return unique.map(({ request, consumers }) => {
    const matchesRequest = result.filter((capture) =>
      matches(capture.request, request),
    );
    check(matchesRequest.length === 1, "capture.count");
    const [capture] = matchesRequest;
    if (capture.kind === "captured") {
      check(
        capture.wire.status === expectedStatus[request.op],
        "producer.status",
        safeObserved(capture.wire.status),
      );
    } else {
      check(
        capture.kind === "rejected" &&
          Number.isInteger(capture.status) &&
          capture.status >= 400 &&
          capture.status <= 499 &&
          capture.status !== expectedStatus[request.op],
        "capture.outcome",
      );
    }
    return { capture, consumers };
  });
}

function rejected(capture) {
  return {
    op: capture.request.op,
    outcome: "rejected",
    field: "producer.status",
    expectedStatus: expectedStatus[capture.request.op],
    observedStatus: capture.status,
  };
}

function compare(rows, cases) {
  check(rows.length === cases.length, "control.count");
  return cases.map(([op, control, expected, expectedObserved]) => {
    const found = rows.filter(
      (row) => row.op === op && row.control === control,
    );
    check(found.length === 1, "control.count");
    const [row] = found;
    if (row.witness === expected && row.observed === expectedObserved) {
      return { op, control, witness: expected, observed: expectedObserved };
    }
    const field =
      row.witness === expected
        ? "control.observation"
        : row.witness === "pass"
          ? "control.undetected"
          : safeReplayField(row.witness);
    return {
      op,
      control,
      witness: safeReplayField(row.witness),
      observed: safeObserved(row.observed),
      mismatch: { field, expectedWitness: expected, expectedObserved },
    };
  });
}

export async function matrix(checkouts, fixture, report, drive = driver) {
  const discovered = {};
  for (const [side, dir] of Object.entries(checkouts)) {
    const { result, ms } = await timed(() => drive(dir, "web", { fixture }));
    discovered[side] = result;
    report({ stage: "discover", side, count: result.length, ms });
  }
  const unique = distinct(discovered);
  const requests = unique.map((entry) => entry.request);
  const sets = {};
  for (const [side, dir] of Object.entries(checkouts)) {
    const { result, ms } = await timed(() =>
      drive(dir, "api", { fixture, requests, fault: false }),
    );
    const recorded = associate(result, unique);
    sets[side] = recorded;
    const observations = recorded.map(({ capture, consumers }) => {
      if (capture.kind === "rejected")
        return { ...rejected(capture), consumers };
      const { request, wire } = capture;
      return {
        op: request.op,
        outcome: "captured",
        status: wire.status,
        consumers,
        media:
          wire.media === null
            ? "absent"
            : wire.media.split(";")[0] === "application/json"
              ? "json"
              : "other",
        ...(request.op === "put" ? { bytes: 0 } : {}),
      };
    });
    report({
      stage: "capture",
      side,
      attempted: result.length,
      count: observations.filter((o) => o.outcome === "captured").length,
      observations,
      ms,
    });
  }
  let valid = true;
  for (const [p, c] of [
    ["B", "B"],
    ["C", "C"],
    ["B", "C"],
    ["C", "B"],
  ]) {
    const pair = sets[p]
      .filter((item) => item.consumers.includes(c))
      .map((item) => item.capture);
    check(
      pair.length === operations.length &&
        operations.every(
          (op) => pair.filter((entry) => entry.request.op === op).length === 1,
        ),
      "capture.count",
    );
    const refusals = pair
      .filter((item) => item.kind === "rejected")
      .map(rejected);
    const captures = pair.filter((item) => item.kind === "captured");
    const cases = controls.filter(([op]) =>
      captures.some((item) => item.request.op === op),
    );
    const { result, ms } = captures.length
      ? await timed(() => drive(checkouts[c], "web", { fixture, captures }))
      : { result: [], ms: 0 };
    const witnesses = compare(result, cases);
    const pairValid =
      refusals.length === 0 && witnesses.every((row) => !row.mismatch);
    valid = valid && pairValid;
    report({
      stage: "replay",
      direction: p + "->" + c,
      valid: pairValid,
      refusals,
      notReplayed: controls.length - cases.length,
      witnesses,
      ms,
    });
  }
  return { requests, valid };
}

export async function sameFault(dir, fixture, requests) {
  // A serializing schema fault in a disposable producer, never a change to the checked-in product or its reader.
  const rel = "apps/api/src/notifications/notification.routes.ts",
    source = path.join(dir, rel);
  const bytes = readFileSync(source),
    text = bytes.toString("utf8");
  const needle = "Type.Object({ channel: Channel, enabled: Type.Boolean() })";
  check(text.split(needle).length === 2, "comparison.anchor");
  try {
    writeFileSync(
      source,
      text.replace(needle, needle.replace("Type.Boolean()", "Type.String()")),
    );
    const existing = await focus(dir);
    const measured = await timed(async () => {
      const captures = await driver(dir, "api", {
        fixture,
        requests: requests.filter((r) => r.op === "get"),
        fault: true,
      });
      check(
        captures.length > 0 && captures.every((c) => c.kind === "captured"),
        "comparison.observed",
      );
      const rows = await driver(dir, "web", { fixture, captures, fault: true });
      const witnesses = compare(rows, [
        ["get", "original", "preferences.enabled", "string"],
      ]);
      check(
        witnesses.every((row) => !row.mismatch),
        "comparison.observed",
      );
      return witnesses;
    });
    return {
      stage: "same-fault",
      existing,
      witnesses: measured.result,
      pilotMs: measured.ms,
      existingMissed: Object.values(existing).every((group) => group.passed),
    };
  } finally {
    writeFileSync(source, bytes);
    check(
      git(dir, "diff", "--name-only", "HEAD", "--", rel).length === 0,
      "cleanup.fault",
    );
  }
}
