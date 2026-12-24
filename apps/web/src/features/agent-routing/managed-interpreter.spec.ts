import { Buffer } from "node:buffer";

import { path, providerBody } from "@nolia/managed-analysis";
import { afterEach, expect, it, vi } from "vitest";

import {
  cases,
  fixture,
} from "../../../../../tests/managed-analysis/fixtures.js";
import { installedInputs, ManagedInterpreter } from "./managed-interpreter";
import { routingInputs } from "./routing-inputs";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it("never loads a key; an unqualified page and malformed bindings leave ordinary inputs", () => {
  const f = fixture(),
    meta = { content: "" };
  vi.stubGlobal("document", { querySelector: () => meta });
  vi.stubGlobal("location", { origin: f.d.origin });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const d of [
    null,
    { ...f.d, origin: "https://other.invalid" },
    { ...f.d, qualifiedUntil: 1 },
    { ...f.d, extra: 1 },
  ]) {
    meta.content = Buffer.from(JSON.stringify(d)).toString("base64url");
    expect(installedInputs("fictional-owner")).toBe(routingInputs);
  }
  meta.content = Buffer.from(JSON.stringify(f.d)).toString("base64url");
  expect(installedInputs("fictional-owner").interpreter).toBeInstanceOf(
    ManagedInterpreter,
  );
  expect(fetch).not.toHaveBeenCalled();
});
it("keeps all previews local, rejects wrong subject, wrong signer, other install and changed bytes", async () => {
  const f = fixture(),
    port = new ManagedInterpreter(f.d, "fictional-owner"),
    text = cases[0][0];
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const other = fixture();
  other.d.installation = "elsewhere";
  for (const r of [
    "",
    JSON.stringify({ ...f.receipt(text), publicKey: other.d.publicKey }),
    JSON.stringify(f.receipt(text + "!")),
    JSON.stringify(other.receipt(text)),
    JSON.stringify(
      f.receipt(
        text,
        "fictional-owner",
        {},
        { ...f.d, installation: "elsewhere" },
      ),
    ),
    JSON.stringify(f.receipt(text, "other")),
  ]) {
    expect(await port.prepare(text, r)).toBe(false);
    expect(port.preview).toBeNull();
  }
  expect(await port.prepare(text, JSON.stringify(f.receipt(text)))).toBe(true);
  port.invalidate();
  expect(await port.interpret(text, new AbortController().signal)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
it("binds the exact two previews, consumes before await, no retry and no identity in provider payload", async () => {
  const f = fixture(),
    port = new ManagedInterpreter(f.d, "fictional-owner"),
    text = cases[1][0];
  const fetch = vi.fn(async () => Response.json({ intent: "explorer" }));
  vi.stubGlobal("fetch", fetch);
  const proof = JSON.stringify(f.receipt(text));
  expect(await port.prepare(text, proof)).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  const view = port.preview;
  if (!view) {
    throw new Error("Missing verified preview");
  }
  const signal = new AbortController().signal;
  expect(JSON.parse(view.provider)).toEqual(providerBody(f.d, text));
  const results = await Promise.all([
    port.interpret(text, signal),
    port.interpret(text, signal),
  ]);
  expect(results).toEqual([{ intent: "explorer" }, null]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    path,
    expect.objectContaining({
      method: "POST",
      body: view.browser,
      mode: "same-origin",
      redirect: "error",
      credentials: "same-origin",
      signal,
    }),
  );
});
it("never consumes expired consent or canceled work; drops malformed, non-JSON and erroneous replies", async () => {
  const f = fixture(),
    port = new ManagedInterpreter(f.d, "fictional-owner"),
    text = cases[2][0],
    proof = JSON.stringify(f.receipt(text)),
    signal = new AbortController().signal;
  vi.useFakeTimers();
  vi.setSystemTime(f.at);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(await port.prepare(text, proof)).toBe(true);
  vi.setSystemTime(f.at + 30001);
  expect(await port.interpret(text, signal)).toBeNull();
  expect(await port.prepare(text, proof)).toBe(true);
  expect(await port.interpret(text, AbortSignal.abort())).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  for (const reply of [
    new Response("", { status: 429 }),
    new Response("bad"),
    Response.json({ intent: "autre", extra: true }),
    Response.json({ intent: "EXECUTE" }),
  ]) {
    fetch.mockResolvedValueOnce(reply);
    await port.prepare(text, proof);
    expect(await port.interpret(text, signal)).toBeNull();
  }
  expect(fetch).toHaveBeenCalledTimes(4);
});
