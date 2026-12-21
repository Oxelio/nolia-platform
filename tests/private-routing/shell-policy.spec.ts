import assert from "node:assert/strict";
import { test } from "node:test";

import {
  type Credits,
  matchSender,
  matchShell,
  permitsSource,
  phaseBudget,
  shellRules,
  takeSenderCredit,
  takeWireCredit,
  unfilled,
} from "./shell-policy.ts";

const origin = "https://localhost:5173";
const eventsPath = "/v1/iam/me/security-events";
const eventsSearch = "?page=1&pageSize=25";
const options: RequestInit = { credentials: "include", mode: "cors" };
const fresh = (): Credits => ({
  remaining: phaseBudget("B", "entry", "profile-entry", []),
  seen: new Map(),
});
const source = (s: Credits, url: string, init?: RequestInit) => {
  const req = new Request(new URL(url, origin), init);
  const { rule, exact } = matchSender(req, origin, "");
  assert.ok(rule && exact);
  assert.ok(permitsSource(rule, "B", "entry", "profile-entry", true));
  assert.ok(takeSenderCredit(s, rule.path));
  const wire = matchShell(new URL(req.url), origin, req.method);
  assert.ok(wire.exact && wire.rule && takeWireCredit(s, wire.rule.path));
  return rule.path;
};

test("the exact five cold Profile calls consume the B-entry contract once each", () => {
  const s = fresh();
  const receipts = [
    "/v1/iam/me/sessions",
    "/v1/iam/password-policy",
    "/v1/iam/me/mfa",
    "/v1/iam/me/exports",
    eventsPath + eventsSearch,
  ].map((path) => source(s, path, options));
  assert.deepEqual(receipts.sort(), [
    "/v1/iam/me/exports",
    "/v1/iam/me/mfa",
    eventsPath,
    "/v1/iam/me/sessions",
    "/v1/iam/password-policy",
  ]);
  assert.deepEqual(unfilled(s), []);
  for (const id of receipts) {
    assert.equal(takeSenderCredit(s, id), false);
    assert.equal(takeWireCredit(s, id), false);
  }
});

test("incomplete sender and wire evidence each leave the expected slot outstanding", () => {
  const s = fresh();
  assert.ok(unfilled(s).includes(eventsPath));
  assert.equal(takeWireCredit(s, eventsPath), false);
  assert.equal(takeSenderCredit(s, eventsPath), true);
  assert.ok(unfilled(s).includes(eventsPath));
  assert.equal(takeWireCredit(s, eventsPath), true);
  assert.ok(!unfilled(s).includes(eventsPath));
});

for (const query of [
  "",
  "?",
  "?page=2&pageSize=25",
  "?page=1&pageSize=50",
  "?pageSize=25&page=1",
  "?page=1&pageSize=25&page=1",
  "?page=1&pageSize=25&extra=synthetic-marker",
  eventsSearch + "#",
]) {
  test(
    "noncanonical security-event address is refused on both sides: " +
      JSON.stringify(query),
    () => {
      const url = new URL(eventsPath + query, origin);
      const sender = matchSender(new Request(url, options), origin, "");
      const wire = matchShell(url, origin, "GET");
      assert.equal(sender.exact, false);
      assert.equal(wire.exact, false);
      // Classification exposes only a known route (not a supplied query or marker).
      assert.equal(sender.rule?.path, eventsPath);
      assert.ok(!JSON.stringify(sender).includes("synthetic-marker"));
    },
  );
}
test("method, body, credentials, headers, origin and other paths remain closed", () => {
  const good = new URL(eventsPath + eventsSearch, origin);
  for (const other of [
    { ...options, method: "HEAD" },
    { ...options, method: "POST", body: "x" },
    { ...options, credentials: "omit" as const },
    { ...options, mode: "same-origin" as const },
    { ...options, headers: { "X-Extra": "x" } },
  ]) {
    assert.equal(
      matchSender(new Request(good, other), origin, "x").exact,
      false,
    );
  }
  assert.equal(matchShell(good, origin, "POST").exact, false);
  for (const url of [
    new URL(good.pathname + good.search, "https://localhost:5174"),
    new URL("/v1/iam/me/exports" + eventsSearch, origin),
    new URL("/v1/notifications/unread-count" + eventsSearch, origin),
    new URL("/v1/iam/me/security-events/extra" + eventsSearch, origin),
  ]) {
    assert.equal(
      matchSender(new Request(url, options), origin, "").exact,
      false,
    );
    assert.equal(matchShell(url, origin, "GET").exact, false);
  }
});

test("Profile is never available to a private phase or another tab, regardless of explicit budget", () => {
  for (const r of shellRules.filter((r) => r.scope === "profile")) {
    assert.equal(permitsSource(r, "A", "entry", "profile-entry", true), false);
    for (const mode of ["learn", "compare"] as const) {
      assert.equal(permitsSource(r, "B", mode, "profile-entry", true), false);
    }
    assert.equal(permitsSource(r, "B", "entry", "signout", true), false);
    assert.equal(permitsSource(r, "B", "entry", "profile-entry", false), false);
    assert.throws(() => phaseBudget("A", "entry", "other", [r.slot + "=1"]));
    assert.throws(() =>
      phaseBudget("B", "entry", "profile-entry", [r.slot + "=1"]),
    );
  }
  assert.throws(() => phaseBudget("A", "entry", "profile-entry", []));
  assert.throws(() => phaseBudget("B", "learn", "profile-entry", []));
  for (const extras of [
    ["signout=1"],
    ["unread=2"],
    ["me=1", "me=1"],
    ["me=1=x"],
    ["unknown=1"],
  ]) {
    assert.throws(() => phaseBudget("B", "entry", "profile-entry", extras));
  }
  assert.deepEqual([...phaseBudget("A", "compare", "quiet", [])], []);
});

for (const [action, path, body] of [
  [
    "signin",
    "/v1/iam/signin",
    { login: { kind: "username", value: "tester" }, password: "synthetic" },
  ],
  [
    "mfa",
    "/v1/iam/mfa/challenge/verify",
    { challengeId: "fixture", code: "000000" },
  ],
] as const) {
  test(
    "preserves the explicit " + action + " shape, not its fields in a receipt",
    () => {
      const req = (data: unknown) =>
        new Request(origin + path, {
          ...options,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
      const accepted = matchSender(req(body), origin, JSON.stringify(body));
      assert.equal(accepted.exact, true);
      assert.ok(!JSON.stringify(accepted).includes("synthetic"));
      const extra = { ...body, extra: "unexpected" };
      assert.equal(
        matchSender(req(extra), origin, JSON.stringify(extra)).exact,
        false,
      );
      assert.throws(() =>
        phaseBudget("A", "compare", "quiet", [action + "=1"]),
      );
    },
  );
}
