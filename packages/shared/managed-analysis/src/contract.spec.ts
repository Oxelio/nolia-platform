import { describe as suite, expect, it } from "vitest";

import { cases, fixture } from "../../../../tests/managed-analysis/fixtures.js";
import {
  allowed,
  choice,
  describe,
  descriptor,
  excerpt,
  isReceipt,
  isRequest,
  LIMITS,
  type ManagedSettings,
  providerBody,
  response,
  validSetup,
} from "./index.js";
suite("exact qualified local descriptor", () => {
  const { d } = fixture(),
    imageDigest = "sha256:" + "a".repeat(64),
    modelDigest = "sha256:" + "b".repeat(64);
  const setup: ManagedSettings = {
    imageDigest,
    modelDigest,
    backend: "cpu",
    generation: d.generation,
    publicKey: d.publicKey,
    issuer: d.issuer,
    qualification: {
      installation: d.installation,
      origin: d.origin,
      imageDigest,
      model: d.model,
      modelDigest,
      backend: "cpu",
      generation: d.generation,
      issuer: d.issuer,
      publicKey: d.publicKey,
      until: d.qualifiedUntil,
    },
  };
  it("prefers no sender to incomplete, mixed or missing evidence", () => {
    expect(validSetup(setup)).toBe(true);
    expect(describe(setup, d.installation, d.origin, d.model)).toEqual(d);
    for (const key of [
      "imageDigest",
      "modelDigest",
      "backend",
      "issuer",
      "generation",
      "publicKey",
    ]) {
      expect(
        describe(
          { ...setup, [key]: "changed" },
          d.installation,
          d.origin,
          d.model,
        ),
      ).toBeNull();
    }
    for (const first of [
      undefined,
      { ...setup, qualification: undefined } as unknown as ManagedSettings,
    ]) {
      expect(describe(first, d.installation, d.origin, d.model)).toBeNull();
    }
    expect(describe(setup, "other", d.origin, d.model)).toBeNull();
    expect(describe(setup, d.installation, d.origin, "other")).toBeNull();
    for (const value of [
      null,
      [],
      { ...setup, url: "http://elsewhere" },
      { ...setup, qualification: null },
      { ...setup, imageDigest: "tag" },
      { ...setup, backend: "cloud" },
    ]) {
      expect(validSetup(value)).toBe(false);
    }
    for (const origin of [
      "http://localhost",
      "not a URL",
      d.origin + "/",
      d.origin + "/next",
      "https://other.example",
    ]) {
      expect(descriptor(d, origin)).toBe(false);
    }
    expect(descriptor(d, d.origin)).toBe(true);
  });
});
suite("bounded exact messages", () => {
  it("binds bytes, owner, scope, issuer, recipients, installation, generation and expiry", async () => {
    const { d, receipt, at } = fixture(),
      text = "É🪐\n \t",
      r = receipt(text);
    expect(await allowed(d, r, text, r.subject, at)).toBe(true);
    for (const v of [text.trim(), text.normalize("NFD"), text + "\n"]) {
      expect(await allowed(d, r, v, r.subject, at)).toBe(false);
    }
    for (const k of [
      "origin",
      "installation",
      "model",
      "generation",
      "publicKey",
      "issuer",
    ] as const) {
      expect(
        await allowed({ ...d, [k]: "wrong" }, r, text, r.subject, at),
      ).toBe(false);
    }
    expect(await allowed(d, fixture().receipt(text), text, r.subject, at)).toBe(
      false,
    );
    expect(
      await allowed(d, { ...r, scope: "different" }, text, r.subject, at),
    ).toBe(false);
    expect(await allowed(d, r, text, "other", at)).toBe(false);
    expect(await allowed(d, r, text, r.subject, r.expiresAt)).toBe(false);
    expect(await allowed(d, r, text, r.subject, r.issuedAt - 1)).toBe(false);
    expect(
      await allowed({ ...d, qualifiedUntil: at }, r, text, r.subject, at),
    ).toBe(false);
    expect(isReceipt({ ...r, publicKey: d.publicKey })).toBe(false);
  });
  it("measures UTF-8 bytes and rejects malformed/extra request fields", () => {
    const f = fixture(),
      body = f.body(cases[0][0]);
    expect(isRequest(body)).toBe(true);
    for (const v of [
      null,
      { ...body, raw: 1 },
      { ...body, attemptId: "key" },
      { ...body, revision: -1 },
      { ...body, text: "" },
    ]) {
      expect(isRequest(v)).toBe(false);
    }
    expect(excerpt("é".repeat(LIMITS.excerpt / 2))).toBe(true);
    expect(excerpt("é".repeat(LIMITS.excerpt / 2) + "!")).toBe(false);
    expect(excerpt("\ud800")).toBe(false);
  });
  it.each(cases)("maps %s only to the fixture label", (text, intent) => {
    const { d } = fixture();
    expect(providerBody(d, text)).toEqual({
      model: d.model,
      state: text,
      questions: { intent: choice },
    });
    const answer = {
        type: "choice",
        choice: intent,
        confidence: 0.9,
        probabilities: { [intent]: 1 },
      },
      v = {
        model: d.model,
        answers: { intent: answer },
        usage: { input_tokens: 2, output_tokens: 1 },
      };
    expect(response(d, v)).toEqual({ intent });
    for (const bad of [
      { ...v, model: "other" },
      { ...v, raw: "x" },
      { ...v, usage: { input_tokens: -1, output_tokens: 2 } },
      { ...v, answers: {} },
      { ...v, answers: { intent: { ...answer, permitted: true } } },
      { ...v, answers: { intent: { ...answer, choice: "run" } } },
      { ...v, answers: { intent: { ...answer, probabilities: { leak: 1 } } } },
      { ...v, answers: { intent: { ...answer, confidence: 2 } } },
    ]) {
      expect(response(d, bad)).toBeNull();
    }
  });
});
