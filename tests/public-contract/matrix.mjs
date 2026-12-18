import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execute, focus, git, timed, vitest } from "./checkout.mjs";
import { check, controls, matches, operations, Witness } from "./wire.mjs";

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
  if (reply?.ok === false) throw new Witness(reply.field, reply.observed);
  check(code === 0 && reply?.ok === true, "driver." + app + ".not-evaluated");
  return reply.result;
}
function distinct(discovered) {
  const unique = [];
  for (const list of discovered) {
    check(
      list.length === operations.length &&
        operations.every((op) => list.filter((r) => r.op === op).length === 1),
      "request.discovery",
    );
    for (const request of list)
      if (!unique.some((item) => matches(item, request))) unique.push(request);
  }
  return unique;
}
function compare(rows, cases) {
  check(rows.length === cases.length, "control.count");
  const result = [];
  for (const [op, control, expected] of cases) {
    const found = rows.filter(
      (row) => row.op === op && row.control === control,
    );
    check(found.length === 1, "control.count");
    const row = found[0];
    check(
      row.witness === expected,
      row.witness === "pass" ? "control.undetected" : row.witness,
      row.observed,
    );
    const expectedShape =
      {
        "rename-field": "undefined",
        "string-flag": "string",
        "empty-get": "null",
      }[control] ?? (expected === "preferences.enabled" ? "string" : "match");
    check(row.observed === expectedShape, "control.observation");
    result.push({ op, control, witness: expected, observed: expectedShape });
  }
  return result;
}
export async function matrix(checkouts, fixture, report) {
  const requests = [];
  for (const [side, dir] of Object.entries(checkouts)) {
    const { result, ms } = await timed(() => driver(dir, "web", { fixture }));
    requests.push(result);
    report({ stage: "discover", side, count: result.length, ms });
  }
  const unique = distinct(requests),
    sets = {};
  for (const [side, dir] of Object.entries(checkouts)) {
    const { result, ms } = await timed(() =>
      driver(dir, "api", { fixture, requests: unique, fault: false }),
    );
    check(
      result.length === unique.length &&
        unique.every(
          (r) => result.filter((c) => matches(c.request, r)).length === 1,
        ),
      "capture.count",
    );
    sets[side] = result;
    const observations = result.map(({ request, wire }) => ({
      op: request.op,
      status: wire.status,
      media:
        wire.media === null
          ? "absent"
          : wire.media.split(";")[0] === "application/json"
            ? "json"
            : "other",
      ...(request.op === "put" ? { bytes: 0 } : {}),
    }));
    report({ stage: "capture", side, count: result.length, observations, ms });
  }
  for (const [p, c] of [
    ["B", "B"],
    ["C", "C"],
    ["B", "C"],
    ["C", "B"],
  ]) {
    const { result, ms } = await timed(() =>
      driver(checkouts[c], "web", { fixture, captures: sets[p] }),
    );
    try {
      report({
        stage: "replay",
        direction: p + "->" + c,
        witnesses: compare(result, controls),
        ms,
      });
    } catch (error) {
      report({ stage: "mismatch", direction: p + "->" + c, ms });
      throw error;
    }
  }
  return unique;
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
      const rows = await driver(dir, "web", {
        fixture,
        captures,
        fault: true,
      });
      const witnesses = compare(rows, [
        ["get", "original", "preferences.enabled"],
      ]);
      check(witnesses[0].observed === "string", "comparison.observed");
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
