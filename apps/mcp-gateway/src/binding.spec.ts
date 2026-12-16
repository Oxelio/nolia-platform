import { describe, expect, it } from "vitest";

import {
  acceptsStreamableHttp,
  bindRequest,
  externalBodyLimit,
  unambiguousJson,
} from "./binding.js";

const decode = (value: string) =>
  unambiguousJson(Buffer.from(value), externalBodyLimit);

describe("original MCP request binding", () => {
  it("uses decoded key identity and independent object scopes", () => {
    expect(() => decode(String.raw`{"name":"one","\u006eame":"two"}`)).toThrow(
      SyntaxError,
    );
    expect(() =>
      decode(String.raw`{"outer":[{"enabled":true,"\u0065nabled":false}]}`),
    ).toThrow(SyntaxError);
    expect(
      decode(
        String.raw`{"a":[{"key":"x"},{"key":"y"}],"message":"\"name\": 1"}`,
      ),
    ).toEqual({
      a: [{ key: "x" }, { key: "y" }],
      message: '"name": 1',
    });
  });

  it("rejects malformed, oversized and excessive nesting before binding", () => {
    expect(() =>
      unambiguousJson(Uint8Array.from([0xc3, 0x28]), externalBodyLimit),
    ).toThrow();
    expect(() => decode(" ".repeat(externalBodyLimit + 1))).toThrow(RangeError);
    expect(() => decode("[".repeat(130) + "null" + "]".repeat(130))).toThrow(
      SyntaxError,
    );
  });

  it("freezes the validated desired state and removes unrelated envelope data", () => {
    const argumentsValue = { channel: "email", enabled: true };
    const result = bindRequest({
      jsonrpc: "2.0",
      id: 254,
      method: "tools/call",
      anonymousMarker: "outside projection",
      params: {
        name: "set_notification_preference",
        arguments: argumentsValue,
        _meta: { progressToken: "test", unrelated: "outside projection" },
      },
    });
    expect(result).toMatchObject({
      intent: {
        operation: "set_notification_preference",
        arguments: { channel: "email", enabled: true },
      },
      message: { id: 254, params: { _meta: { progressToken: "test" } } },
    });
    argumentsValue.enabled = false;
    expect(JSON.stringify(result)).not.toContain("outside projection");
    if (
      !("intent" in result) ||
      result.intent?.operation !== "set_notification_preference"
    ) {
      throw new Error("Missing bound operation");
    }
    expect(Object.isFrozen(result.intent)).toBe(true);
    expect(Object.isFrozen(result.intent.arguments)).toBe(true);
    expect(result.intent.arguments.enabled).toBe(true);
  });

  it("preserves invalid recognized capability shape without copying unrelated keys", () => {
    const result = bindRequest({
      jsonrpc: "2.0",
      id: "bootstrap",
      method: "initialize",
      params: {
        clientInfo: { name: "fixture", version: "1", arbitrary: "omit" },
        capabilities: {
          experimental: { "test.experimental": false },
          extensions: { "test.extension": {} },
          sampling: { context: { arbitrary: "omit" }, tools: false },
          tasks: { requests: { elicitation: { create: false } } },
        },
      },
    });
    expect(result).toEqual({
      intent: { operation: "bootstrap" },
      message: {
        jsonrpc: "2.0",
        id: "bootstrap",
        method: "initialize",
        params: {
          clientInfo: { name: "fixture", version: "1" },
          capabilities: {
            experimental: null,
            extensions: {},
            sampling: { context: {}, tools: null },
            tasks: { requests: { elicitation: { create: null } } },
          },
        },
      },
    });
  });

  it("keeps public requests separate from unknown tools and bootstrap", () => {
    const request = { jsonrpc: "2.0", id: 1 };
    expect(
      bindRequest({ ...request, method: "tools/list" }),
    ).not.toHaveProperty("intent");
    expect(
      bindRequest({
        ...request,
        method: "tools/call",
        params: { name: "other" },
      }),
    ).toMatchObject({ status: 400 });
    expect(
      bindRequest({
        ...request,
        method: "tools/call",
        params: {
          name: "get_my_account",
          arguments: { unexpected: true },
        },
      }),
    ).toMatchObject({ status: 400 });
    expect(
      acceptsStreamableHttp("Application/JSON;q=0.5,text/event-stream"),
    ).toBe(true);
    expect(
      acceptsStreamableHttp("application/json,text/event-stream;q=0"),
    ).toBe(false);
  });

  it("keeps resource routing arguments and public notifications outside admission", () => {
    const resource = "ui://architecture-web/account-preferences.html";
    expect(
      bindRequest({
        jsonrpc: "2.0",
        id: 2,
        method: "resources/read",
        params: { uri: resource, ignored: "discarded" },
      }),
    ).toEqual({
      message: {
        jsonrpc: "2.0",
        id: 2,
        method: "resources/read",
        params: { uri: resource },
      },
    });
    expect(
      bindRequest({
        jsonrpc: "2.0",
        id: 3,
        method: "resources/list",
        params: { cursor: "fixture-page" },
      }),
    ).toHaveProperty("message.params.cursor", "fixture-page");
    const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
    expect(bindRequest(initialized)).toEqual({ message: initialized });
    expect(bindRequest({ ...initialized, id: 4 })).toMatchObject({
      status: 404,
    });
    expect(bindRequest({ ...initialized, method: "ping" })).toMatchObject({
      status: 400,
    });
  });

  it("returns the supported channel error without creating an invocation", () => {
    const reply = bindRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "set_notification_preference",
        arguments: { channel: "other", enabled: true },
      },
    });
    expect(reply).toMatchObject({
      status: 400,
      code: -32602,
      reason: "Unsupported notification channel",
    });
    expect(reply).not.toHaveProperty("intent");
  });

  it.each([
    [
      "initialize",
      { extensions: { "test.extension": false } },
      { extensions: null },
    ],
    [
      "initialize",
      { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: false } } },
      { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: null } } },
    ],
    [
      "initialize",
      { roots: { listChanged: true }, experimental: { "test.extension": {} } },
      { roots: { listChanged: true } },
    ],
    ["server/discover", { tasks: { list: false }, experimental: {} }, {}],
    [
      "server/discover",
      {
        extensions: {
          "io.modelcontextprotocol/ui": {
            mimeTypes: ["text/html"],
            secret: "omit",
          },
        },
      },
      {
        extensions: {
          "io.modelcontextprotocol/ui": { mimeTypes: ["text/html"] },
        },
      },
    ],
  ])(
    "keeps qualified capability structure for %s",
    (method, capabilities, expected) => {
      const result = bindRequest({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: { capabilities },
      });
      expect(result).toHaveProperty("message.params.capabilities", expected);
    },
  );
});
