import type { IncomingHttpHeaders } from "node:http";
import { createServer, request } from "node:http";
import { gzipSync } from "node:zlib";

import { LIMITS, providerBody } from "@nolia/managed-analysis";
import { expect, it } from "vitest";

import { ollamaTransport } from "#features/managed-analysis/ollama";

import { cases, fixture } from "../../../../tests/managed-analysis/fixtures.js";
it("speaks actual HTTP, projects only a choice, bounds decompression, and never follows/forwards credentials", async () => {
  const f = fixture(),
    text = cases[0][0],
    seen: {
      url: string | undefined;
      headers: IncomingHttpHeaders;
      body: string;
    }[] = [];
  const valid = {
    model: f.d.model,
    answers: { intent: { type: "choice", choice: "planifier" } },
  };
  let status = 200,
    encoding = "identity",
    payload = JSON.stringify(valid);
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const p of req) {
      parts.push(Buffer.from(p));
    }
    seen.push({
      url: req.url,
      headers: req.headers,
      body: Buffer.concat(parts).toString(),
    });
    res.writeHead(status, {
      "content-type": "application/json",
      "content-encoding": encoding,
      location: "/unreachable",
    });
    res.end(encoding === "gzip" ? gzipSync(payload) : payload);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing fixture address");
  }
  const ask = ollamaTransport((url, opt, cb) => {
    expect(url.href).toBe("http://ollama:11434/v1/systemone");
    return request(
      new URL(url.pathname, "http://127.0.0.1:" + address.port),
      opt,
      cb,
    );
  });
  try {
    expect(await ask(f.d, text, AbortSignal.timeout(2000))).toEqual({
      intent: "planifier",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("/v1/systemone");
    expect(JSON.parse(seen[0]?.body ?? "")).toEqual(providerBody(f.d, text));
    expect(seen[0]?.headers.cookie).toBeUndefined();
    expect(seen[0]?.headers.authorization).toBeUndefined();
    for (const s of [302, 429]) {
      status = s;
      expect(await ask(f.d, text, AbortSignal.timeout(2000))).toBeNull();
    }
    status = 200;
    encoding = "gzip";
    payload = " ".repeat(LIMITS.response + 1);
    expect(await ask(f.d, text, AbortSignal.timeout(2000))).toBeNull();
    payload = JSON.stringify(valid);
    expect(await ask(f.d, text, AbortSignal.timeout(2000))).toEqual({
      intent: "planifier",
    });
    payload = JSON.stringify({ ...valid, model: "other" });
    expect(await ask(f.d, text, AbortSignal.timeout(2000))).toBeNull();
    expect(seen.map((s) => s.url)).toEqual(Array(6).fill("/v1/systemone"));
  } finally {
    await new Promise<void>((ok, fail) =>
      server.close((e) => (e ? fail(e) : ok())),
    );
  }
});
