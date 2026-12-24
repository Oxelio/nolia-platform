import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Redis } from "ioredis";
import { expect, it, vi } from "vitest";

import { Replay } from "#adapters/managed-analysis/replay";
import {
  bindManagedDecision,
  readActive,
} from "#composition-root/managed-analysis.module";

import { fixture } from "../../../../tests/managed-analysis/fixtures.js";
it("admits a fresh sole grant for this exact installation, never an old/replaced symlink or duplicate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nolia-owner-grant-"));
  const file = join(dir, "records.json");
  const f = fixture(),
    b = f.body("fictional"),
    a = b.authority,
    sig = new AbortController().signal;
  const g = {
    ref: a.ref,
    subject: a.subject,
    scope: a.scope,
    expiresAt: a.expiresAt,
  };
  const entry = {
    installation: f.d.installation,
    generation: f.d.generation,
    qualifiedUntil: f.d.qualifiedUntil,
    grants: [g],
  };
  try {
    for (const [doc, ok] of [
      [entry, true],
      [{ ...entry, grants: [g, g] }, false],
      [{ ...entry, grants: [] }, false],
      [{ ...entry, grants: [{ ...g, scope: "elsewhere" }] }, false],
      [{ ...entry, installation: "another" }, false],
      [{ ...entry, qualifiedUntil: 1 }, false],
      [{ ...entry, extra: 1 }, false],
    ] as const) {
      await writeFile(file, JSON.stringify(doc));
      expect(await readActive(b, f.d, sig, file)).toBe(ok);
    }
    await writeFile(file, "x".repeat(65537));
    expect(await readActive(b, f.d, sig, file)).toBe(false);
    await writeFile(file, JSON.stringify(entry));
    expect(await readActive(b, f.d, AbortSignal.abort(), file)).toBe(false);
    const link = join(dir, "alias");
    await symlink(file, link);
    await expect(readActive(b, f.d, sig, link)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("does not construct a sender from an empty, malformed or wrong-origin descriptor", () => {
  const redis = {
    eval: vi.fn(async () => 1),
    status: "ready",
  } as unknown as Redis;
  const f = fixture(),
    encode = (v: unknown) =>
      Buffer.from(JSON.stringify(v)).toString("base64url");
  for (const bad of [
    undefined,
    "<",
    encode({ bad: 1 }),
    encode({ ...f.d, origin: "https://other.invalid" }),
  ]) {
    expect(
      bindManagedDecision(redis, f.d.origin, "fictional", bad),
    ).toBeUndefined();
  }
  expect(
    bindManagedDecision(redis, f.d.origin, "fictional", encode(f.d)),
  ).toBeDefined();
});
it("maps exact Redis replay/lease replies, ignores unavailable stores and never stores a raw session", async () => {
  const evaluate = vi.fn(async () => 1);
  const redis = { status: "ready", eval: evaluate };
  const guard = new Replay(redis as unknown as Redis, "test-secret", "fixture");
  await guard.prime();
  expect(evaluate.mock.calls.flat().join(" ")).not.toContain("private-session");
  const sig = new AbortController().signal;
  for (const [code, outcome] of [
    [1, "ok"],
    [0, "duplicate"],
    [2, "capacity"],
    [-1, "unavailable"],
  ] as const) {
    evaluate.mockResolvedValueOnce(code);
    expect(await guard.claim("attempt", "private-session", sig)).toBe(outcome);
  }
  await guard.release("attempt", "private-session");
  expect(evaluate.mock.calls.flat().join(" ")).not.toContain("private-session");
  redis.status = "end";
  const count = evaluate.mock.calls.length;
  expect(await guard.claim("x", "session", sig)).toBe("unavailable");
  await guard.release("x", "session");
  expect(evaluate).toHaveBeenCalledTimes(count);
});
