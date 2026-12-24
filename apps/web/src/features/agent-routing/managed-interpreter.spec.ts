import { Buffer } from "node:buffer";

import { path, providerBody } from "@nolia/managed-analysis";
import { afterEach, expect, it, vi } from "vitest";

import {
  cases,
  fixture,
} from "../../../../../tests/managed-analysis/fixtures.js";
import { initialFacts, Interaction } from "./interaction";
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

it.each([
  { grantMs: 60_000, confirmMs: 29_000, replyMs: 29_999, hint: "plan" },
  { grantMs: 60_000, confirmMs: 29_000, replyMs: 30_000, hint: "expired" },
  { grantMs: 60_000, confirmMs: 29_000, replyMs: 31_000, hint: "expired" },
  { grantMs: 10_000, confirmMs: 9_000, replyMs: 10_001, hint: "expired" },
])(
  "keeps the original deadline for a $grantMs ms grant confirmed at $confirmMs ms with reply at $replyMs ms",
  async ({ grantMs, confirmMs, replyMs, hint }) => {
    const f = fixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(f.at);
    const port = new ManagedInterpreter(f.d, "fictional-owner");
    const interaction = new Interaction();
    const inputs = { ...routingInputs, interpreter: port };
    const text = cases[0][0];
    const proof = f.receipt(text, "fictional-owner", {
      expiresAt: f.at + grantMs,
    });
    const fetch = vi.fn(async () => Response.json({ intent: "planifier" }));
    vi.stubGlobal("fetch", fetch);
    expect(await port.prepare(text, JSON.stringify(proof))).toBe(true);
    const until = f.at + Math.min(grantMs, 30_000);
    expect(port.preview?.until).toBe(until);
    vi.setSystemTime(f.at + confirmMs);
    const reply = interaction.interpret(
      text,
      "private original",
      initialFacts(),
      inputs,
    );
    const scheduledUntil = interaction.recheckAt;
    expect(port.preview).toBeNull();
    vi.setSystemTime(f.at + replyMs);
    expect(await reply).toBe(hint);
    expect(interaction.current(inputs)).toBe(hint === "plan");
    expect(scheduledUntil).toBe(until);
    if (hint === "plan") {
      // A timely result is usable only for what remains of the original window.
      vi.setSystemTime(until);
      expect(interaction.current(inputs)).toBe(false);
    }
    expect(interaction.result).toBeNull();
    interaction.assess("private original", initialFacts(), inputs);
    expect(interaction.current(inputs)).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
it.each(["expiry", "cancellation", "invalidation"] as const)(
  "discards a response whose body is still being decoded at %s",
  async (change) => {
    const f = fixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(f.at);
    const port = new ManagedInterpreter(f.d, "fictional-owner");
    const controller = new AbortController();
    const text = cases[0][0];
    const response = Response.json({ intent: "planifier" });
    vi.spyOn(response, "json").mockImplementation(async () => {
      if (change === "expiry") {
        vi.setSystemTime(f.at + 30_000);
      }
      if (change === "cancellation") {
        controller.abort();
      }
      if (change === "invalidation") {
        port.invalidate();
      }
      return { intent: "planifier" };
    });
    const fetch = vi.fn(async () => response);
    vi.stubGlobal("fetch", fetch);
    expect(await port.prepare(text, JSON.stringify(f.receipt(text)))).toBe(
      true,
    );
    expect(await port.interpret(text, controller.signal)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
