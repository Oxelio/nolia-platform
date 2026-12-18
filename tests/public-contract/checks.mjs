import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { changed, matches, raw, wireBody } from "./wire.mjs";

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
    typeof JSON.parse(raw(changed(get, "string-flag").body)).data[0].enabled,
    "string",
  );
  const empty = changed(get, "empty-get");
  assert.equal(empty.status, 204);
  assert.equal(empty.media, null);
  assert.equal(raw(empty.body).length, 0);
  assert.equal(signup.body === before && get.body === getBefore, true);
});
