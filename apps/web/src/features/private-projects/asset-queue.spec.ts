import type { ReadQuery, RepositoryRead } from "@nolia/project-workspaces";
import { expect, it, vi } from "vitest";

import { DocumentAssetQueue } from "./asset-queue";
const query = (path: string): ReadQuery => ({
  kind: "file",
  repository: "12",
  commit: "1".repeat(40),
  path,
});
function harness() {
  const pending: {
    query: ReadQuery;
    signal: AbortSignal;
    respond: (value: RepositoryRead) => void;
    fail: (reason: Error) => void;
  }[] = [];
  const call = vi.fn(
    (q: ReadQuery, signal: AbortSignal) =>
      new Promise<RepositoryRead>((respond, fail) =>
        pending.push({ query: q, signal, respond, fail }),
      ),
  );
  const queue = new DocumentAssetQueue(call),
    result: RepositoryRead = {
      kind: "missing",
      reference: {
        project: "p",
        repository: "12",
        commit: "1".repeat(40),
        path: "asset",
      },
    };
  return { pending, call, queue, result };
}
it("uses at most two operations, shares duplicates, and isolates one failed image", async () => {
  const { pending, call, queue, result } = harness();
  const signal = new AbortController().signal;
  const first = queue.read(query("a.png"), signal),
    duplicate = queue.read(query("a.png"), signal);
  const second = queue.read(query("b.png"), signal),
    third = queue.read(query("c.png"), signal);
  const secondRejected = expect(second).rejects.toThrow("transient");
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  pending[1]?.fail(Error("transient"));
  await secondRejected;
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(3));
  pending[0]?.respond(result);
  pending[2]?.respond(result);
  expect(await Promise.all([first, duplicate, third])).toEqual([
    result,
    result,
    result,
  ]);
});
it("cancels old selections, does not let a queued retired image run, and does not cache delivered bytes", async () => {
  const { pending, call, queue, result } = harness();
  const a = new AbortController(),
    b = new AbortController(),
    c = new AbortController();
  const one = queue.read(query("a.png"), a.signal),
    shared = queue.read(query("a.png"), b.signal);
  const two = queue.read(query("b.png"), b.signal),
    queued = queue.read(query("c.png"), c.signal);
  const firstDenied = expect(one).rejects.toThrow();
  const queuedDenied = expect(queued).rejects.toThrow();
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  a.abort();
  c.abort();
  await firstDenied;
  await queuedDenied;
  expect(pending[0]?.signal.aborted).toBe(false);
  pending[0]?.respond(result);
  pending[1]?.respond(result);
  await Promise.all([shared, two]);
  expect(call).toHaveBeenCalledTimes(2);
  const again = queue.read(query("a.png"), b.signal);
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(3));
  pending[2]?.respond(result);
  await again;
});
