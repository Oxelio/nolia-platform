import { expect, it, vi } from "vitest";

import {
  ManagedDecision,
  type Ports,
} from "#features/managed-analysis/decision";

import { cases, fixture } from "../../../../tests/managed-analysis/fixtures.js";
function ready() {
  const f = fixture();
  const p: Ports = {
    describe: () => f.d,
    now: () => f.at,
    claim: vi.fn(async () => "ok" as const),
    grant: vi.fn(async () => true),
    release: vi.fn(async () => undefined),
    provider: vi.fn(async () => ({ intent: "planifier" as const })),
  };
  const actor = { subject: "fictional-owner", session: "fresh-session" };
  const body = f.body(cases[0][0]);
  return {
    f,
    p,
    actor,
    body,
    live: vi.fn(async () => true),
    signal: new AbortController().signal,
  };
}
it("sends only after both independent checks, returns one hint, and releases its lease", async () => {
  const { p, f, actor, body, live, signal } = ready();
  const actual = await new ManagedDecision(p).run(body, actor, live, signal);
  expect(actual).toEqual({ ok: true, intent: "planifier" });
  expect(p.provider).toHaveBeenCalledExactlyOnceWith(f.d, body.text, signal);
  expect(p.release).toHaveBeenCalledExactlyOnceWith(
    body.attemptId,
    actor.session,
  );
});
it("denies wrong owner, crossed bytes, stale/replaced config or invalid fields before reserving", async () => {
  const { p, f, actor, body, live, signal } = ready(),
    service = new ManagedDecision(p);
  for (const raw of [
    { ...body, extra: true },
    { ...body, text: "different" },
    { ...body, expiresAt: f.at },
    { ...body, expiresAt: f.at + 30001 },
    { ...body, configVersion: "other" },
    { ...body, authority: f.receipt(body.text, "other") },
  ]) {
    expect((await service.run(raw, actor, live, signal)).ok).toBe(false);
  }
  expect(p.claim).not.toHaveBeenCalled();
  expect(p.provider).not.toHaveBeenCalled();
});
it("rechecks live grant/session/config before forwarding, drops invalid outputs, does not retry", async () => {
  const { f, p, actor, body, live, signal } = ready();
  for (const [ports, session] of [
    [{ ...p, grant: async () => false }, live],
    [p, async () => false],
    [
      {
        ...p,
        describe: vi
          .fn()
          .mockReturnValueOnce(f.d)
          .mockReturnValue({ ...f.d, model: "changed" }),
      },
      live,
    ],
  ] as const) {
    expect(
      (await new ManagedDecision(ports).run(body, actor, session, signal)).ok,
    ).toBe(false);
  }
  expect(p.provider).not.toHaveBeenCalled();
  for (const [kind, status] of [
    ["duplicate", 409],
    ["capacity", 429],
    ["unavailable", 503],
  ] as const) {
    expect(
      await new ManagedDecision({ ...p, claim: async () => kind }).run(
        body,
        actor,
        live,
        signal,
      ),
    ).toEqual({ ok: false, status });
  }
  expect(p.provider).not.toHaveBeenCalled();
  const invalid = vi.fn(async () => null);
  expect(
    await new ManagedDecision({ ...p, provider: invalid }).run(
      body,
      actor,
      live,
      signal,
    ),
  ).toEqual({ ok: false, status: 503 });
  expect(invalid).toHaveBeenCalledOnce();
});
