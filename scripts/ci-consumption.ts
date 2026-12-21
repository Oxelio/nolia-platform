import assert from "node:assert/strict";

import { artifactRef, natural, record } from "./ci-run-stamp.ts";

export function readConsumption(
  value: unknown,
  stamp: unknown,
  identities: unknown,
) {
  const receipt = record(value);
  assert.equal(receipt.version, 2);
  assert.deepEqual(
    receipt.stamp,
    stamp,
    "Different source, tree, parents, workflow or attempt",
  );
  assert.deepEqual(
    receipt.identities,
    identities,
    "Consumption does not match the pre-install artifacts",
  );
  const producers = record(receipt.identities),
    bulk = record(receipt.consumed);
  assert.deepEqual(
    new Set(Object.keys(bulk)),
    new Set(["workspace", "native", "type", "lcov"]),
  );
  const ids = new Set<number>();
  for (const raw of [...Object.values(producers), ...Object.values(bulk)]) {
    const r = record(raw);
    assert(natural(r.id));
    artifactRef(String(r.id), r.digest);
    assert(!ids.has(r.id), "Duplicate consumed artifact ID");
    ids.add(r.id);
  }
  assert.equal(ids.size, 7, "Missing consumed artifact");
  for (const field of ["inventory", "lcov", "type"]) {
    assert(
      typeof receipt[field] === "string" &&
        /^[a-f0-9]{64}$/u.test(receipt[field]),
      "Missing verified content digest",
    );
  }
}
