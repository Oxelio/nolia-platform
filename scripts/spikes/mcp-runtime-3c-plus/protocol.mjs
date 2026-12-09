import { createRequire } from "node:module";
import {
  appMimeType,
  appUri,
  bootstrap,
  channels,
  exact,
  limit,
  metadataPath,
  operations,
  record,
  resource,
  responseLimit,
  routing,
  validOutcome,
  validReference,
} from "./contract.mjs";
import { listenTls, postTls, readBounded } from "./tls-fixture.mjs";

const requireApi = createRequire(
  new URL("../../../apps/api/package.json", import.meta.url),
);
const { createMcpHandler, McpServer } = requireApi(
  "@modelcontextprotocol/server",
);
const { z } = requireApi("zod");
const empty = z.strictObject({});
const preference = z.strictObject({
  channel: z.enum(channels),
  enabled: z.boolean(),
});
const description = {
  get_my_account: "Read a minimal summary of your own account.",
  get_notification_preferences:
    "Read your optional email, Slack and SMS preferences.",
  set_notification_preference:
    "Only when the user explicitly requests a change, set one optional notification channel to the requested enabled state.",
};
const identity = { name: "Architecture Web", version: "1.0.0" };
const appMeta = {
  ui: {
    csp: {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    },
  },
};
const deliveryNotice =
  "Delivery depends on configured destinations, providers and eligibility. Mandatory security notifications remain governed by their existing policy.";
const protocolVersion = /^\d{4}-\d{2}-\d{2}$/;

function present(name, data) {
  let text;
  switch (name) {
    case "get_my_account": {
      const email =
        data.emailVerified === undefined
          ? ""
          : ` Email verification: ${data.emailVerified ? "verified" : "unverified"}.`;
      text = `Account: ${data.identifier}. Created: ${data.creationDate}.${email}`;
      break;
    }
    case "get_notification_preferences": {
      const summary = data.preferences
        .map(
          ({ channel, enabled }) =>
            `${channel}: ${enabled ? "enabled" : "disabled"}`,
        )
        .join(", ");
      text = `Optional preferences: ${summary}. Preference changes are ${data.canChange ? "authorized" : "unavailable"} with the current connection. ${deliveryNotice}`;
      break;
    }
    case "set_notification_preference":
      text = `Optional ${data.channel} preference: ${data.enabled ? "enabled" : "disabled"}. ${deliveryNotice}`;
      break;
  }
  return { structuredContent: data, content: [{ type: "text", text }] };
}

// Narrow HTTP exception mapping. The SDK owns every successful protocol frame.
function problem(id, status, code, message, challenge, data) {
  return Response.json(
    {
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code, message, ...(data !== undefined && { data }) },
    },
    { status, headers: challenge ? { "www-authenticate": challenge } : {} },
  );
}

function outcomeProblem(id, name, kind) {
  const challenge = `Bearer resource_metadata="${new URL(metadataPath, resource)}"`;
  switch (kind) {
    case "missing":
    case "invalid":
      return problem(
        id,
        401,
        -32000,
        "Authentication required",
        `${challenge}${kind === "invalid" ? ', error="invalid_token"' : ""}, scope="${bootstrap}"`,
      );
    case "insufficient":
      return problem(
        id,
        403,
        -32000,
        "Permission denied",
        `${challenge}, error="insufficient_scope", scope="${operations[name] ?? bootstrap}"`,
      );
    case "denied":
      return problem(id, 403, -32000, "Permission denied");
    case "unavailable":
    case "operationUnavailable":
      return problem(id, 503, -32603, "Service temporarily unavailable");
    default:
      return problem(id, 500, -32603, "Internal server error");
  }
}

async function normalizeSdkFailure(response, id) {
  if (
    response.status === 400 &&
    response.headers.get("content-type")?.startsWith("application/json")
  ) {
    const { error } = await response.json().catch(() => ({}));
    if (error?.code === -32020)
      return problem(
        id,
        400,
        error.code,
        "MCP request metadata does not match",
      );
    if (
      error?.code === -32022 &&
      record(error.data) &&
      Array.isArray(error.data.supported) &&
      error.data.supported.length > 0 &&
      error.data.supported.length <= 16 &&
      error.data.supported.every(
        (value) => typeof value === "string" && protocolVersion.test(value),
      )
    ) {
      return problem(
        id,
        400,
        error.code,
        "Unsupported protocol version",
        undefined,
        {
          supported: error.data.supported,
          ...(typeof error.data.requested === "string" &&
            protocolVersion.test(error.data.requested) && {
              requested: error.data.requested,
            }),
        },
      );
    }
  } else {
    await response.body?.cancel();
  }
  return problem(
    id,
    response.status,
    response.status >= 500 ? -32603 : -32600,
    response.status >= 500 ? "Internal server error" : "Invalid MCP request",
  );
}

export async function sdkExchange(input, consume, appHtml, signal, observe) {
  const { message, headers, reference } = input;
  let terminal;
  async function invoke(name, era) {
    const outcome = await consume(reference, name, signal);
    if (outcome.kind !== "ok") {
      if (outcome.kind === "operationUnavailable" && era === "legacy") {
        return {
          isError: true,
          content: [
            { type: "text", text: "The operation could not be completed." },
          ],
        };
      }
      terminal = outcomeProblem(message.id, name, outcome.kind);
      throw new Error("Trusted MCP execution did not succeed");
    }
    return outcome.data;
  }
  const handler = createMcpHandler(
    async ({ era }) => {
      signal.throwIfAborted();
      if (
        era === "legacy" &&
        ((headers["mcp-method"] !== undefined &&
          headers["mcp-method"] !== message.method) ||
          (headers["mcp-name"] !== undefined &&
            (message.method !== "tools/call" ||
              headers["mcp-name"] !== message.params?.name)))
      ) {
        terminal = problem(message.id, 400, -32602, "Invalid MCP request");
        throw new Error("Inconsistent legacy routing headers");
      }
      if (
        message.method === "initialize" ||
        message.method === "server/discover"
      )
        await invoke("bootstrap");
      const server = new McpServer(identity);
      const descriptor = { mimeType: appMimeType, _meta: appMeta };
      server.registerResource(
        "account_preferences",
        appUri,
        descriptor,
        () => ({
          contents: [{ uri: appUri, text: appHtml, ...descriptor }],
        }),
      );
      for (const [name, permission] of Object.entries(operations)) {
        const write = name === "set_notification_preference";
        server.registerTool(
          name,
          {
            description: description[name],
            inputSchema: write ? preference : empty,
            annotations: write
              ? {
                  readOnlyHint: false,
                  destructiveHint: false,
                  idempotentHint: true,
                }
              : { readOnlyHint: true },
            _meta: {
              securitySchemes: [{ type: "oauth2", scopes: [permission] }],
              ...(!write && { ui: { resourceUri: appUri } }),
            },
          },
          async () => {
            if (
              message.method !== "tools/call" ||
              message.params?.name !== name
            )
              throw new Error("Unbound tool");
            observe?.("tool");
            const result = await invoke(name, era);
            return result.isError ? result : present(name, result);
          },
        );
      }
      return server;
    },
    { maxRequestBodySize: limit, keepAliveMs: 0, onerror: () => undefined },
  );

  let reader;
  const abort = () => {
    void reader?.cancel().catch(() => undefined);
    void handler.close().catch(() => undefined);
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const req = new Request(resource, { method: "POST", headers, signal });
    let response = await handler.fetch(req, { parsedBody: message });
    if (terminal) {
      await response.body?.cancel();
      response = terminal;
    } else if (response.status >= 400) {
      response = await normalizeSdkFailure(response, message.id);
    }
    const chunks = [];
    let length = 0;
    reader = response.body?.getReader();
    while (reader) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      length += value.byteLength;
      if (length > responseLimit) throw new Error("SDK response exceeds limit");
      chunks.push(value);
    }
    // Legacy fetch can yield SSE headers before the tool callback settles.
    // Keep the frame bounded and resolve admission HTTP status before commit.
    if (terminal && response !== terminal) {
      return {
        status: terminal.status,
        headers: Object.fromEntries(terminal.headers),
        body: Buffer.from(await terminal.arrayBuffer()),
      };
    }
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.concat(chunks, length),
    };
  } finally {
    signal.removeEventListener("abort", abort);
    await reader?.cancel().catch(() => undefined);
    await handler.close();
  }
}

export async function startProtocolHost({
  ca,
  tlsIdentity,
  origins,
  appHtml,
  observe,
}) {
  return listenTls({
    ca,
    identity: tlsIdentity,
    allowedPeers: Object.keys(origins),
    async handler(req, res, peer) {
      if (req.url !== "/protocol" || req.method !== "POST")
        return res.writeHead(404).end();
      const input = JSON.parse(
        (await readBounded(req, limit + 2048)).toString("utf8"),
      );
      if (
        !(
          exact(input, ["message", "headers"]) ||
          exact(input, ["message", "headers", "reference"])
        ) ||
        !record(input.message) ||
        !record(input.headers) ||
        Object.keys(input.headers).some(
          (key) => !["accept", "content-type", ...routing].includes(key),
        ) ||
        (input.reference !== undefined && !validReference(input.reference))
      )
        return res.writeHead(400).end();
      const controller = new AbortController();
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(4900),
      ]);
      res.once("close", () => controller.abort());
      const consume = async (reference, name, signal) => {
        if (!validReference(reference)) return { kind: "unavailable" };
        try {
          observe?.("callback");
          const response = await postTls({
            port: origins[peer],
            ca,
            identity: tlsIdentity,
            peer,
            path: "/consume",
            body: { reference },
            signal,
            maxBytes: 4096,
          });
          if (response.status !== 200) return { kind: "unavailable" };
          const result = JSON.parse(response.body);
          return validOutcome(name, result) ? result : { kind: "technical" };
        } catch {
          return { kind: "unavailable" };
        }
      };
      observe?.(
        JSON.stringify(input).includes("spike-fixture-")
          ? "custody-failed"
          : "sanitized",
      );
      const outgoing = await sdkExchange(
        input,
        consume,
        appHtml,
        signal,
        observe,
      );
      res.writeHead(outgoing.status, outgoing.headers).end(outgoing.body);
    },
  });
}
