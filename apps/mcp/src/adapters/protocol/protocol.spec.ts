import {
  finiteResponseLimit,
  notificationChannels,
  type Outcome,
  type ProtocolRequest,
  protocolRequest,
  requestBudgetMs,
} from "@architecture/mcp-execution-contract";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";

import type { Consume } from "#app/adapters/gateway/gateway-client";

import { collectFiniteResponse } from "./finite-response.js";
import { loadMcpApp, mcpAppUri } from "./mcp-app-resource.js";
import { serveProtocol } from "./protocol.js";

const issuer = "https://synthetic-mcp.invalid";
const identity = { name: "Synthetic client", version: "1.0.0" };
const reference = "1".repeat(64);
const modern = "2026-07-28";
const baselineHeaders = {
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
};
const account = {
  identifier: "fixture-alpha",
  emailVerified: true,
  creationDate: "2026-11-28",
};

function buildMessage(
  method: ProtocolRequest["message"]["method"],
  params: ProtocolRequest["message"]["params"],
  headers: Partial<ProtocolRequest["headers"]> = {},
): ProtocolRequest {
  return {
    message: { jsonrpc: "2.0", id: 1, method, ...(params && { params }) },
    headers: { ...baselineHeaders, ...headers },
    reference,
    remainingMs: requestBudgetMs,
  };
}

function modernMetadata(version = modern) {
  return {
    [PROTOCOL_VERSION_META_KEY]: version,
    [CLIENT_INFO_META_KEY]: identity,
    [CLIENT_CAPABILITIES_META_KEY]: {},
  };
}

function exchange(input: ProtocolRequest, consume: Consume) {
  return serveProtocol(
    input,
    { issuer, html: "<!doctype html>", consume },
    AbortSignal.timeout(requestBudgetMs),
  );
}

describe("private MCP protocol adapter", () => {
  it.each(["legacy", "modern"] as const)(
    "runs the pinned %s client with bootstrap, discovery, the App and all three tools",
    async (era) => {
      let emailEnabled = true;
      const consume = vi.fn<Consume>(async (_reference, operation) => {
        switch (operation) {
          case "bootstrap":
            return { kind: "ok" };
          case "get_my_account":
            return { kind: "ok", data: account };
          case "get_notification_preferences":
            return {
              kind: "ok",
              data: {
                preferences: notificationChannels.map((channel) => ({
                  channel,
                  enabled: channel === "email" ? emailEnabled : true,
                })),
                canChange: true,
              },
            };
          case "set_notification_preference":
            emailEnabled = false;
            return { kind: "ok", data: { channel: "email", enabled: false } };
        }
      });
      const html = await loadMcpApp();
      const client = new Client(identity, {
        versionNegotiation: {
          mode: era === "legacy" ? "legacy" : { pin: modern },
        },
      });
      const transport = new StreamableHTTPClientTransport(
        new URL(issuer + "/mcp"),
        {
          fetch: async (target, init) => {
            const request = new Request(target, init);
            if (request.method !== "POST") {
              return new Response(null, { status: 405 });
            }
            const headers = { ...baselineHeaders };
            const routing = Object.fromEntries(
              ["mcp-protocol-version", "mcp-method", "mcp-name"].flatMap(
                (key) => {
                  const value = request.headers.get(key);
                  return value === null ? [] : [[key, value]];
                },
              ),
            );
            const result = await serveProtocol(
              protocolRequest.parse({
                message: await request.json(),
                headers: { ...headers, ...routing },
                reference,
                remainingMs: requestBudgetMs,
              }),
              { issuer, html, consume },
              AbortSignal.timeout(requestBudgetMs),
            );
            return new Response(
              result.body.length ? Uint8Array.from(result.body) : null,
              {
                status: result.status,
                headers: result.contentType
                  ? { "content-type": result.contentType }
                  : {},
              },
            );
          },
        },
      );
      try {
        await client.connect(transport);
        expect(client.getProtocolEra()).toBe(era);
        expect(
          (await client.listTools()).tools.map(({ name }) => name).sort(),
        ).toEqual([
          "get_my_account",
          "get_notification_preferences",
          "set_notification_preference",
        ]);
        expect((await client.listResources()).resources[0]?.uri).toBe(
          mcpAppUri,
        );
        expect(
          (await client.readResource({ uri: mcpAppUri })).contents[0],
        ).toMatchObject({
          mimeType: "text/html;profile=mcp-app",
          text: html,
        });
        expect(consume).toHaveBeenCalledExactlyOnceWith(
          reference,
          "bootstrap",
          expect.any(AbortSignal),
        );
        expect(
          (await client.callTool({ name: "get_my_account" })).structuredContent,
        ).toEqual(account);
        expect(
          (
            await client.callTool({
              name: "set_notification_preference",
              arguments: { channel: "email", enabled: false },
            })
          ).structuredContent,
        ).toEqual({ channel: "email", enabled: false });
        expect(
          (await client.callTool({ name: "get_notification_preferences" }))
            .structuredContent,
        ).toMatchObject({
          preferences: [
            { channel: "email", enabled: false },
            { channel: "slack", enabled: true },
            { channel: "sms", enabled: true },
          ],
          canChange: true,
        });
        expect(consume.mock.calls.map(([, operation]) => operation)).toEqual([
          "bootstrap",
          "get_my_account",
          "set_notification_preference",
          "get_notification_preferences",
        ]);
      } finally {
        await client.close();
      }
    },
  );

  it("uses the SDK's modern envelope validation and accepts encoded tool names", async () => {
    const consume = vi
      .fn<Consume>()
      .mockResolvedValue({ kind: "ok", data: account });
    const encoded = `=?base64?${Buffer.from("get_my_account").toString("base64")}?=`;
    const routing = {
      "mcp-method": "tools/call",
      "mcp-name": encoded,
      "mcp-protocol-version": modern,
    };
    const mismatch = await exchange(
      buildMessage(
        "tools/call",
        { _meta: modernMetadata(), name: "get_my_account" },
        { ...routing, "mcp-method": "resources/read" },
      ),
      consume,
    );
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.toString("utf8")).toContain('"code":-32020');
    expect(consume).not.toHaveBeenCalled();
    const response = await exchange(
      buildMessage(
        "tools/call",
        { _meta: modernMetadata(), name: "get_my_account" },
        routing,
      ),
      consume,
    );
    expect(response.status).toBe(200);
    expect(response.body.toString("utf8")).toContain(account.identifier);
    expect(consume).toHaveBeenCalledOnce();
  });

  it.each([
    ["missing", 401, 'scope="notifications.preferences.read"'],
    ["invalid", 401, 'error="invalid_token"'],
    ["insufficient", 403, 'scope="account.read"'],
    ["denied", 403, undefined],
    ["unavailable", 503, undefined],
    ["technical", 500, undefined],
  ] as const)(
    "waits before returning a legacy response for %s",
    async (kind, status, challenge) => {
      const pending = Promise.withResolvers<Outcome>();
      const invoked = Promise.withResolvers<undefined>();
      const consume = vi.fn<Consume>(() => {
        invoked.resolve(undefined);
        return pending.promise;
      });
      const response = exchange(
        buildMessage("tools/call", { name: "get_my_account" }),
        consume,
      );
      let committed = false;
      void response.then(() => {
        committed = true;
      });
      await invoked.promise;
      expect(committed).toBe(false);
      pending.resolve({ kind });
      const result = await response;
      expect(result.status).toBe(status);
      if (challenge) {
        expect(result.challenge).toContain(challenge);
        expect(result.challenge).toContain(
          `resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp"`,
        );
      } else {
        expect(result.challenge).toBeUndefined();
      }
      expect(consume).toHaveBeenCalledOnce();
    },
  );

  it.each(["operationUnavailable", "operationTechnical"] as const)(
    "maps admitted %s to a legacy tool error and a sanitized modern HTTP failure",
    async (kind) => {
      const consume = vi.fn<Consume>().mockResolvedValue({ kind });
      const result = await exchange(
        buildMessage("tools/call", { name: "get_my_account" }),
        consume,
      );
      expect(result.status).toBe(200);
      expect(result.body.toString("utf8")).toContain('"isError":true');
      const modernResult = await exchange(
        buildMessage(
          "tools/call",
          { name: "get_my_account", _meta: modernMetadata() },
          {
            "mcp-method": "tools/call",
            "mcp-name": "get_my_account",
            "mcp-protocol-version": modern,
          },
        ),
        consume,
      );
      expect(modernResult.status).toBe(
        kind === "operationUnavailable" ? 503 : 500,
      );
      expect(modernResult.challenge).toBeUndefined();
      expect(consume).toHaveBeenCalledTimes(2);
    },
  );
});

it("caps finite SDK bytes and cancels an outstanding read", async () => {
  const signal = AbortSignal.timeout(1000);
  const response = (bytes: number) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    });
  expect(
    (await collectFiniteResponse(response(finiteResponseLimit), signal))
      .byteLength,
  ).toBe(finiteResponseLimit);
  await expect(
    collectFiniteResponse(response(finiteResponseLimit + 1), signal),
  ).rejects.toThrow("byte limit");
  const cancel = vi.fn();
  const pending = new ReadableStream<Uint8Array>({ cancel });
  const aborted = new AbortController();
  const collecting = collectFiniteResponse(pending, aborted.signal);
  aborted.abort();
  await expect(collecting).rejects.toMatchObject({ name: "AbortError" });
  expect(cancel).toHaveBeenCalledOnce();
});
