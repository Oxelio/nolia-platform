import { once } from "node:events";
import { type IncomingHttpHeaders, request as httpRequest } from "node:http";
import { Writable } from "node:stream";

import { DelegatedAdmissionErrors } from "@architecture/iam/application";
import { createMcpResource, mcpPath } from "@architecture/mcp-resource";
import cors from "@fastify/cors";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import Fastify, { type InjectOptions } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  httpLoggingOptions,
  registerHttpRequestLogging,
} from "#app/http-logging";
import { mcpMetadataPath, type McpOptions } from "#config/mcp.config";

import { buildMcpRoutes, type McpTool } from "./mcp.routes.js";
import type { McpAdmit } from "./mcp-authorization.js";
import { type McpToolName, mcpToolPolicy } from "./mcp-tool-policy.js";

const host = "issuer.example.test";
const issuer = `https://${host}`;
const options: McpOptions = {
  issuer,
  resourceUri: issuer + mcpPath,
  host,
  isTrustedProxy: (address) => address === "127.0.0.1",
};
const preferenceRead = "notifications.preferences.read";
const preferenceWrite = "notifications.preferences.write";
const credential = "synthetic-credential";
const transportHeaders = {
  host,
  "x-forwarded-proto": "https",
  "content-type": "application/json; charset=utf-8",
  accept: "application/json, text/event-stream",
};
const bearer = { authorization: `Bearer ${credential}` };
const metadataChallenge = `Bearer resource_metadata="${issuer}${mcpMetadataPath}"`;
const initialized = {
  protocolVersion: "2025-11-25",
  capabilities: {},
  clientInfo: { name: "test client", version: "1.0.0" },
};
const success = {
  success: true,
  value: { accountId: "synthetic-account", advisoryPermissionGranted: false },
} as const;

const servers: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function fixture(budget = 2_000, includeTools = true) {
  const logs: string[] = [];
  const app = Fastify({
    ...httpLoggingOptions(
      new Writable({
        write(chunk: Buffer, _encoding, callback) {
          logs.push(chunk.toString());
          callback();
        },
      }),
    ),
    trustProxy: true,
  });
  servers.push(app);
  registerHttpRequestLogging(app);
  await app.register(cors, { origin: true, credentials: true });
  const admit = vi.fn<McpAdmit>().mockResolvedValue(success);
  const execute = vi.fn<McpTool["execute"]>().mockResolvedValue({
    content: [{ type: "text", text: "Synthetic result" }],
  });
  const names = Object.keys(mcpToolPolicy) as McpToolName[];
  await app.register(
    buildMcpRoutes(
      options,
      admit,
      budget,
      includeTools
        ? names.map((name) => ({
            name,
            description: "Synthetic test tool",
            inputSchema: z.strictObject({}),
            execute,
          }))
        : [],
    ),
  );
  return {
    app,
    admit,
    execute,
    logs,
    post: (
      method: string,
      params?: unknown,
      headers: InjectOptions["headers"] = bearer,
    ) =>
      app.inject({
        method: "POST",
        url: mcpPath,
        remoteAddress: "127.0.0.1",
        headers: { ...transportHeaders, ...headers },
        payload: { jsonrpc: "2.0", id: 1, method, params },
      }),
  };
}

function rpcBody(response: { body: string }) {
  return JSON.parse(
    /^data: (\{.*\})$/mu.exec(response.body)?.[1] ?? response.body,
  ) as unknown;
}

describe("MCP Streamable HTTP", () => {
  it("publishes path-specific minimal discovery while IAM retains all permissions", async () => {
    const { app, admit } = await fixture();
    const response = await app.inject({
      url: mcpMetadataPath,
      remoteAddress: "127.0.0.1",
      headers: transportHeaders,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      resource: options.resourceUri,
      authorization_servers: [issuer],
      scopes_supported: [preferenceRead],
      bearer_methods_supported: ["header"],
    });
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(
      createMcpResource(options.resourceUri).permissions.map(
        ({ code }) => code,
      ),
    ).toEqual([preferenceRead, "account.read", preferenceWrite]);
    expect(admit).not.toHaveBeenCalled();
  });

  it("offers only bootstrap scope and distinguishes missing and malformed credentials", async () => {
    const { admit, post } = await fixture();
    admit.mockResolvedValueOnce({
      success: false,
      error: DelegatedAdmissionErrors.missingCredential,
    });
    admit.mockResolvedValueOnce({
      success: false,
      error: DelegatedAdmissionErrors.unusableCredential,
    });
    const missing = await post("initialize", initialized, {});
    expect(missing.statusCode).toBe(401);
    expect(missing.headers["www-authenticate"]).toBe(
      `${metadataChallenge}, scope="${preferenceRead}"`,
    );
    const invalid = await post(
      "tools/call",
      { name: "get_my_account" },
      { authorization: "Basic synthetic-secret" },
    );
    expect(invalid.statusCode).toBe(401);
    expect(invalid.headers["www-authenticate"]).toBe(
      `${metadataChallenge}, error="invalid_token", scope="${preferenceRead}"`,
    );
    expect(admit.mock.calls.map(([input]) => input.token)).toEqual([
      undefined,
      "",
    ]);
  });

  it("negotiates stateless legacy HTTP on a real socket and refuses standalone streams", async () => {
    const { app, admit } = await fixture();
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const response = await new Promise<{
      body: string;
      status?: number;
      session?: string | string[];
    }>((resolve, reject) => {
      const req = httpRequest(
        `${address}${mcpPath}`,
        {
          method: "POST",
          headers: { ...transportHeaders, ...bearer },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            body += chunk;
          });
          res.once("error", reject);
          res.once("end", () =>
            resolve({
              body,
              ...(res.statusCode && { status: res.statusCode }),
              ...(res.headers["mcp-session-id"] && {
                session: res.headers["mcp-session-id"],
              }),
            }),
          );
        },
      );
      req.once("error", reject);
      req.end(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "initialize",
          id: 1,
          params: initialized,
        }),
      );
    });
    expect(response.status).toBe(200);
    expect(response.session).toBeUndefined();
    expect(rpcBody(response)).toMatchObject({
      id: 1,
      result: { protocolVersion: "2025-11-25" },
    });
    expect(admit).toHaveBeenCalledOnce();
    for (const method of ["GET", "DELETE", "OPTIONS"] as const) {
      const disabled = await app.inject({
        method,
        url: mcpPath,
        headers: transportHeaders,
      });
      expect(disabled.statusCode).toBe(405);
      expect(disabled.headers.allow).toBe("POST");
    }
  });

  it("lists one declared scope per registered operation and no unimplemented tools", async () => {
    const { post } = await fixture();
    const reply = await post("tools/list");
    expect(rpcBody(reply)).toMatchObject({
      result: {
        tools: Object.entries(mcpToolPolicy).map(([name, { permission }]) => ({
          name,
          _meta: {
            securitySchemes: [{ type: "oauth2", scopes: [permission] }],
          },
        })),
      },
    });
    const empty = await fixture(2_000, false);
    const initialize = await empty.post("initialize", initialized);
    expect(rpcBody(initialize)).toMatchObject({
      result: { protocolVersion: "2025-11-25", capabilities: {} },
    });
    const unknown = await empty.post("tools/call", { name: "get_my_account" });
    expect(unknown.statusCode).toBe(400);
  });

  it("serves 2026-07-28 discovery and calls without a legacy session", async () => {
    const { post, admit, execute } = await fixture();
    const version = "2026-07-28";
    const meta = {
      [PROTOCOL_VERSION_META_KEY]: version,
      [CLIENT_INFO_META_KEY]: initialized.clientInfo,
      [CLIENT_CAPABILITIES_META_KEY]: {},
    };
    const discover = await post(
      "server/discover",
      { _meta: meta },
      {
        ...bearer,
        "mcp-method": "server/discover",
        "mcp-protocol-version": version,
      },
    );
    expect(discover.statusCode).toBe(200);
    expect(discover.headers["mcp-session-id"]).toBeUndefined();
    expect(rpcBody(discover)).toMatchObject({
      id: 1,
      result: { capabilities: { tools: {} } },
    });
    const result = await post(
      "tools/call",
      { _meta: meta, name: "get_my_account" },
      {
        ...bearer,
        "mcp-method": "tools/call",
        "mcp-name": "get_my_account",
        "mcp-protocol-version": version,
      },
    );
    expect(result.statusCode).toBe(200);
    expect(rpcBody(result)).toMatchObject({
      result: { content: [{ text: "Synthetic result" }] },
    });
    expect(admit.mock.calls.map(([call]) => call.permission)).toEqual([
      preferenceRead,
      "account.read",
    ]);
    expect(execute).toHaveBeenCalledOnce();
  });

  it("normalizes explicit Accept types and rejects unacceptable formats", async () => {
    const { post, admit, execute } = await fixture();
    const accepted = await post("tools/list", undefined, {
      accept: "Application/JSON; q=1, Text/Event-Stream; Q=0.1",
    });
    expect(accepted.statusCode).toBe(200);
    for (const accept of [
      "application/json;q=0, text/event-stream",
      "application/json, text/event-stream; q=0.000",
      "*/*",
    ]) {
      const rejected = await post("tools/list", undefined, { accept });
      expect(rejected.statusCode).toBe(406);
    }
    expect(admit).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("retains safe protocol negotiation errors without dispatch", async () => {
    const { post, admit, execute } = await fixture();
    const unsupported = "2099-01-01";
    const version = "2026-07-28";
    const meta = {
      [PROTOCOL_VERSION_META_KEY]: unsupported,
      [CLIENT_INFO_META_KEY]: initialized.clientInfo,
      [CLIENT_CAPABILITIES_META_KEY]: {},
    };
    const refusal = await post(
      "server/discover",
      { _meta: meta },
      {
        "mcp-method": "server/discover",
        "mcp-protocol-version": unsupported,
      },
    );
    expect(refusal.statusCode).toBe(400);
    expect(rpcBody(refusal)).toMatchObject({
      id: 1,
      error: {
        code: -32022,
        data: {
          supported: expect.arrayContaining([version]),
          requested: unsupported,
        },
      },
    });

    const unknown = await post(
      "unknown/method",
      {
        _meta: { ...meta, [PROTOCOL_VERSION_META_KEY]: version },
      },
      {
        "mcp-method": "unknown/method",
        "mcp-protocol-version": version,
      },
    );
    expect(unknown.statusCode).toBe(404);
    expect(rpcBody(unknown)).toMatchObject({ id: 1, error: { code: -32601 } });
    expect(admit).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("re-admits each valid call and forwards only the actor, advisory result, and one deadline", async () => {
    const { admit, execute, post } = await fixture();
    const trustedValue = {
      ...success.value,
      internalAttribution: "synthetic-internal-value",
    };
    admit.mockResolvedValueOnce({ success: true, value: trustedValue });
    const params = { name: "get_notification_preferences", arguments: {} };
    const read = await post("tools/call", params);
    expect(read.statusCode).toBe(200);
    expect(rpcBody(read)).toMatchObject({
      result: { content: [{ type: "text", text: "Synthetic result" }] },
    });
    const admitted = admit.mock.calls[0]?.[0];
    expect(admitted).toEqual({
      token: credential,
      resourceId: "mcp",
      permission: preferenceRead,
      advisoryPermission: preferenceWrite,
      deadline: expect.any(Number),
    });
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      success.value,
      {},
      { deadline: admitted?.deadline, signal: expect.any(AbortSignal) },
    );
    admit.mockResolvedValueOnce({
      success: false,
      error: DelegatedAdmissionErrors.unusableCredential,
    });
    const revoked = await post("tools/call", params);
    expect(revoked.statusCode).toBe(401);
    expect(admit).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledOnce();
  });

  it("maps IAM recovery to the one target scope and otherwise refuses without upgrade", async () => {
    const { admit, execute, post } = await fixture();
    const params = { name: "set_notification_preference" };
    const error = DelegatedAdmissionErrors.insufficientPermission;
    admit.mockResolvedValueOnce({
      success: false,
      error: { ...error, recoveryPermission: preferenceWrite },
    });
    const recovery = await post("tools/call", params);
    expect(recovery.statusCode).toBe(403);
    expect(recovery.headers["www-authenticate"]).toBe(
      `${metadataChallenge}, error="insufficient_scope", scope="${preferenceWrite}"`,
    );
    admit.mockResolvedValueOnce({ success: false, error });
    const noRecovery = await post("tools/call", params);
    expect(noRecovery.statusCode).toBe(403);
    expect(noRecovery.headers["www-authenticate"]).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects noncanonical ingress independently of forwarded identity", async () => {
    const { admit, app, post } = await fixture();
    for (const headers of [
      { host: "other.example.test", "x-forwarded-host": host },
      { origin: "https://other.example.test" },
      { origin: "null" },
      { "x-forwarded-proto": "http, https" },
    ]) {
      const result = await post("initialize", initialized, headers);
      expect(result.statusCode).toBe(403);
      expect(result.headers["access-control-allow-origin"]).toBeUndefined();
      expect(result.headers["www-authenticate"]).toBeUndefined();
    }
    const direct = await app.inject({
      url: mcpMetadataPath,
      remoteAddress: "192.0.2.1",
      headers: {
        ...transportHeaders,
        "x-forwarded-for": "127.0.0.1",
      },
    });
    expect(direct.statusCode).toBe(403);
    expect(admit).not.toHaveBeenCalled();
  });

  it("refuses invalid content, batches and arguments without calling IAM or the tool", async () => {
    const { app, admit, execute, post } = await fixture();
    expect(
      (await post("initialize", initialized, { "content-type": "text/plain" }))
        .statusCode,
    ).toBe(415);
    expect(
      (await post("initialize", initialized, { accept: "application/json" }))
        .statusCode,
    ).toBe(406);
    const malformed = await app.inject({
      method: "POST",
      url: mcpPath,
      headers: transportHeaders,
      payload: '{"private-canary"',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.body).not.toContain("private-canary");
    for (const [payload, status] of [
      [[{ jsonrpc: "2.0", id: 1, method: "tools/list" }], 400],
      [{ extra: "a".repeat(33 * 1024) }, 413],
    ] as const) {
      const result = await app.inject({
        method: "POST",
        url: mcpPath,
        headers: transportHeaders,
        payload: JSON.stringify(payload),
      });
      expect(result.statusCode).toBe(status);
    }
    const invalid = await post("tools/call", {
      name: "get_my_account",
      arguments: { accountId: "private-canary" },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).not.toContain("private-canary");
    expect(admit).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("sanitizes dependency and unexpected failures without issuing consent challenges", async () => {
    const { admit, logs, execute, post } = await fixture();
    const canary = "private-canary";
    admit.mockRejectedValueOnce(
      Object.assign(new Error(canary), { code: "55P03" }),
    );
    admit.mockRejectedValueOnce(new Error(canary));
    for (const status of [503, 500]) {
      const result = await post("tools/call", { name: "get_my_account" });
      expect(result.statusCode).toBe(status);
      expect(result.body).not.toContain(canary);
      expect(result.headers["www-authenticate"]).toBeUndefined();
    }
    expect(logs.join("")).not.toContain(canary);
    expect(logs.join("")).not.toContain(credential);
    expect(execute).not.toHaveBeenCalled();
  });

  it("returns a sanitized 503 when an admitted operation fails before committing a modern response", async () => {
    const { post, execute } = await fixture();
    const version = "2026-07-28";
    const name = "get_my_account";
    execute.mockRejectedValueOnce(
      Object.assign(new Error("private-canary"), { code: "ECONNREFUSED" }),
    );
    const result = await post(
      "tools/call",
      {
        name,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: version,
          [CLIENT_INFO_META_KEY]: initialized.clientInfo,
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
      {
        ...bearer,
        "mcp-method": "tools/call",
        "mcp-name": name,
        "mcp-protocol-version": version,
      },
    );
    expect(result.statusCode).toBe(503);
    expect(execute).toHaveBeenCalledOnce();
    expect(result.body).not.toContain("private-canary");
    expect(result.headers["www-authenticate"]).toBeUndefined();
  });

  it("expires a delayed IAM result without dispatch or a consent challenge", async () => {
    const { admit, execute, post } = await fixture(50);
    const delayed = Promise.withResolvers<Awaited<ReturnType<McpAdmit>>>();
    admit.mockReturnValueOnce(delayed.promise);
    const result = await post("tools/call", { name: "get_my_account" });
    expect(result.statusCode).toBe(503);
    expect(result.headers["www-authenticate"]).toBeUndefined();
    delayed.resolve(success);
    await delayed.promise;
    expect(admit).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects modern and legacy routing mismatches before admission or dispatch", async () => {
    const { app, post, admit, execute, logs } = await fixture();
    const version = "2026-07-28";
    const name = "get_my_account";
    const headers = {
      ...bearer,
      "mcp-method": "tools/call",
      "mcp-name": name,
      "mcp-protocol-version": version,
    };
    const _meta = {
      [PROTOCOL_VERSION_META_KEY]: version,
      [CLIENT_INFO_META_KEY]: initialized.clientInfo,
      [CLIENT_CAPABILITIES_META_KEY]: {},
    };
    for (const invalid of [
      { "mcp-method": "private-canary" },
      { "mcp-name": "private-canary" },
      { "mcp-protocol-version": "2025-11-25" },
    ]) {
      const result = await post(
        "tools/call",
        { name, _meta },
        { ...headers, ...invalid },
      );
      expect(result.statusCode).toBe(400);
      expect(result.headers["www-authenticate"]).toBeUndefined();
      expect(result.body).not.toContain("private-canary");
      if ("mcp-method" in invalid || "mcp-name" in invalid) {
        expect(rpcBody(result)).toMatchObject({ error: { code: -32020 } });
      }
    }
    const missingName = await post(
      "tools/call",
      { name, _meta },
      {
        ...bearer,
        "mcp-protocol-version": version,
        "mcp-method": "tools/call",
      },
    );
    expect(missingName.statusCode).toBe(400);
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const duplicates = await new Promise<{
      status: number | undefined;
      headers: IncomingHttpHeaders;
    }>((resolve, reject) => {
      const req = httpRequest(
        address + mcpPath,
        {
          method: "POST",
          headers: {
            ...transportHeaders,
            ...headers,
            "mcp-name": [name, name],
          },
        },
        (response) => {
          response.resume();
          resolve({ status: response.statusCode, headers: response.headers });
        },
      );
      req.once("error", reject);
      req.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, _meta },
        }),
      );
    });
    expect(duplicates.status).toBe(400);
    expect(duplicates.headers["www-authenticate"]).toBeUndefined();
    expect(
      (
        await post(
          "tools/call",
          { name },
          { ...bearer, "mcp-name": "set_notification_preference" },
        )
      ).statusCode,
    ).toBe(400);
    expect(admit).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(logs.join("")).not.toContain("private-canary");
  });

  it("refuses a result that finishes after the request deadline", async () => {
    const { post, execute, admit, logs } = await fixture(150);
    const delayed =
      Promise.withResolvers<Awaited<ReturnType<McpTool["execute"]>>>();
    let signal: AbortSignal | undefined;
    execute.mockImplementationOnce((_actor, _args, context) => {
      signal = context.signal;
      return delayed.promise;
    });
    const version = "2026-07-28";
    const name = "set_notification_preference";
    const result = await post(
      "tools/call",
      {
        name,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: version,
          [CLIENT_INFO_META_KEY]: initialized.clientInfo,
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
      {
        ...bearer,
        "mcp-method": "tools/call",
        "mcp-name": name,
        "mcp-protocol-version": version,
      },
    );
    expect(result.statusCode).toBe(503);
    expect(result.json()).toMatchObject({ id: 1, error: { code: -32603 } });
    expect(result.headers["www-authenticate"]).toBeUndefined();
    expect(signal?.aborted).toBe(true);
    delayed.resolve({
      content: [{ type: "text", text: "late-result-canary" }],
    });
    await delayed.promise;
    expect(result.body + logs.join("")).not.toContain("late-result-canary");
    expect(admit).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
  });

  it.each(["admission", "application"] as const)(
    "does not write a late result after a real socket disconnect during %s",
    async (phase) => {
      const { app, admit, execute, logs } = await fixture();
      const started = Promise.withResolvers<undefined>();
      const pendingAdmission =
        Promise.withResolvers<Awaited<ReturnType<McpAdmit>>>();
      const pendingOperation =
        Promise.withResolvers<Awaited<ReturnType<McpTool["execute"]>>>();
      let signal: AbortSignal | undefined;
      if (phase === "admission") {
        admit.mockImplementationOnce(() => {
          started.resolve(undefined);
          return pendingAdmission.promise;
        });
      } else {
        execute.mockImplementationOnce((_actor, _args, context) => {
          signal = context.signal;
          started.resolve(undefined);
          return pendingOperation.promise;
        });
      }
      const closed = Promise.withResolvers<undefined>();
      app.server.once("connection", (socket) =>
        socket.once("close", () => closed.resolve(undefined)),
      );
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      const req = httpRequest(address + mcpPath, {
        method: "POST",
        headers: { ...transportHeaders, ...bearer },
      });
      let body = "";
      req.on("response", (res) => {
        res.setEncoding("utf8").on("data", (text: string) => {
          body += text;
        });
        res.on("error", () => undefined);
      });
      req.on("error", () => undefined);
      const disconnected = once(req, "close").catch(() => undefined);
      req.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "set_notification_preference" },
        }),
      );
      try {
        await started.promise;
        req.destroy();
        await Promise.all([closed.promise, disconnected]);
        expect(signal?.aborted).toBe(phase === "admission" ? undefined : true);
      } finally {
        req.destroy();
        pendingAdmission.resolve(success);
        pendingOperation.resolve({
          content: [{ type: "text", text: "late-result-canary" }],
        });
      }
      await Promise.all([pendingAdmission.promise, pendingOperation.promise]);
      expect(admit).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledTimes(phase === "admission" ? 0 : 1);
      expect(body + logs.join("")).not.toContain("late-result-canary");
      expect(logs.join("")).not.toContain("Reply was already sent");
    },
  );
});
