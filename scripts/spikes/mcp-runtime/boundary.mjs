import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import {
  boundedBody,
  catalog,
  identity,
  limit,
  metadataPath,
  normalizeCall,
  sdk,
  sdkServer,
} from "./profile.mjs";

const receiptLimit = 128;
const peerScript = fileURLToPath(new URL("./peer.mjs", import.meta.url));

export async function sdkExchange(input, signal, mode = "sdk") {
  const child = spawn(process.execPath, [peerScript, mode], {
    stdio: ["pipe", "pipe", "ignore"],
    env: {},
    windowsHide: true,
  });
  const exited = once(child, "close");
  // The process error is observed through this same promise even if stdout ends first.
  void exited.catch(() => {});
  const abort = () => child.kill();
  const timer = setTimeout(abort, 3_000);
  signal.addEventListener("abort", abort, { once: true });
  child.stdin.on("error", abort);
  try {
    if (signal.aborted) abort();
    child.stdin.end(JSON.stringify(input));
    const chunks = [];
    let length = 0;
    for await (const chunk of child.stdout) {
      length += chunk.byteLength;
      if (length > receiptLimit) throw new Error("Overlong receipt");
      chunks.push(chunk);
    }
    const [exit] = await exited;
    if (exit !== 0 || !length || signal.aborted)
      throw new Error("Peer unavailable");
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited.catch(() => {});
  }
}

export function bindingStore(now = () => performance.now()) {
  const pending = new Map();
  return {
    open(call, credential, signal, budget = 5_000) {
      if (pending.size >= 16) throw new Error("Synthetic concurrency cap");
      const exchange = Object.freeze({});
      const reference = randomBytes(32).toString("hex");
      pending.set(exchange, {
        reference,
        call,
        credential,
        expires: now() + budget,
        signal,
      });
      return {
        exchange,
        // Explicit projection. No client ID, bearer, headers, raw params or result.
        input: {
          reference,
          version: call.version,
          name: call.name,
          args: call.args,
        },
      };
    },
    close(exchange) {
      pending.delete(exchange);
    },
    async consume(exchange, receipt, execute) {
      const bound = pending.get(exchange);
      if (
        !bound ||
        bound.signal.aborted ||
        now() >= bound.expires ||
        typeof receipt !== "object" ||
        receipt === null ||
        Array.isArray(receipt) ||
        Object.keys(receipt).length !== 1 ||
        !Object.hasOwn(receipt, "receipt") ||
        receipt.receipt !== bound.reference
      ) {
        throw new Error("Rejected receipt");
      }
      // One synchronous claim before any await. The local exchange identity
      // never crosses the process boundary.
      pending.delete(exchange);
      return execute(bound.call, bound.credential);
    },
  };
}

const noStore = { "cache-control": "no-store" };

function failure(status, id, code, message, challenge) {
  return Response.json(
    { jsonrpc: "2.0", id, error: { code, message } },
    {
      status,
      headers: challenge
        ? { ...noStore, "www-authenticate": challenge }
        : noStore,
    },
  );
}

function frame(call, projection) {
  const packet = {
    jsonrpc: "2.0",
    id: call.id,
    result:
      call.era === "modern"
        ? {
            ...projection,
            resultType: "complete",
            _meta: { [sdk.SERVER_INFO_META_KEY]: identity },
          }
        : projection,
  };
  if (call.era === "modern") return Response.json(packet, { headers: noStore });
  return new Response(
    `event: message\ndata: ${sdk.serializeMessage(packet)}\n\n`,
    {
      headers: { ...noStore, "content-type": "text/event-stream" },
    },
  );
}

const bootstrapScope = catalog.get_notification_preferences.scope;
export const credentials = Object.freeze({
  alice: "synthetic-alice-credential",
  bob: "synthetic-bob-credential",
});

export function gateway({
  exchange = sdkExchange,
  execute,
  html,
  publicReplies,
  store = bindingStore(),
}) {
  // Trusted SDK control for the non-dispatch methods. Reaching a tool here
  // indicates a bug in the spike, not a second application execution path.
  const publicProtocol = publicReplies
    ? undefined
    : sdk.createMcpHandler(
        () =>
          sdkServer(() => {
            throw new Error("No execution on this path");
          }, html),
        { keepAliveMs: 0, maxRequestBodySize: limit },
      );
  return {
    close: () => publicProtocol?.close(),
    async fetch(request) {
      const url = new URL(request.url);
      const base = `Bearer resource_metadata="${url.origin}${metadataPath}"`;
      if (request.method === "GET" && url.pathname === metadataPath) {
        return Response.json(
          {
            resource: url.origin + "/mcp",
            authorization_servers: [url.origin],
            scopes_supported: [bootstrapScope],
            bearer_methods_supported: ["header"],
          },
          { headers: noStore },
        );
      }
      if (url.pathname !== "/mcp" || request.method !== "POST") {
        return new Response(null, {
          status: 405,
          headers: { ...noStore, allow: "POST" },
        });
      }
      const { token, status } = credentialContext(
        request.headers.get("authorization"),
      );
      const body = await boundedBody(request);
      if (body === undefined)
        return failure(413, null, -32600, "Invalid request");
      const trustedRequest = new Request(request.url, {
        method: request.method,
        headers: request.headers,
        signal: request.signal,
        body,
      });
      trustedRequest.headers.delete("authorization");
      const probe = await trustedRequest
        .clone()
        .json()
        .catch(() => undefined);
      if (
        !probe ||
        ![
          "tools/call",
          "initialize",
          "server/discover",
          "notifications/initialized",
          "tools/list",
          "resources/list",
          "resources/read",
          "ping",
        ].includes(probe.method)
      ) {
        return failure(400, null, -32600, "Invalid request");
      }
      if (probe.method !== "tools/call") {
        if (
          ["initialize", "server/discover"].includes(probe.method) &&
          status !== 200
        ) {
          return failure(
            401,
            probe.id,
            -32000,
            "Unauthorized",
            `${base}, scope="${bootstrapScope}"`,
          );
        }
        return publicReplies
          ? publicReplies(trustedRequest)
          : publicProtocol.fetch(trustedRequest);
      }
      const call = await normalizeCall(trustedRequest);
      if (!call) return failure(400, probe.id, -32602, "Invalid MCP request");
      if (status !== 200) {
        const invalid = token ? ', error="invalid_token"' : "";
        return failure(
          401,
          call.id,
          -32000,
          "Unauthorized",
          `${base}${invalid}, scope="${bootstrapScope}"`,
        );
      }
      if (
        token === credentials.bob &&
        call.name === "set_notification_preference"
      ) {
        const scope = catalog[call.name].scope;
        return failure(
          403,
          call.id,
          -32000,
          "Forbidden",
          `${base}, error="insufficient_scope", scope="${scope}"`,
        );
      }
      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(5_000),
      ]);
      let slot;
      try {
        slot = store.open(call, token, signal);
        const receipt = await exchange(slot.input, signal);
        const outcome = await store.consume(slot.exchange, receipt, execute);
        return frame(call, outcome);
      } catch {
        return failure(502, call.id, -32603, "Synthetic boundary failure");
      } finally {
        if (slot) store.close(slot.exchange);
      }
    },
  };
}

function credentialContext(header) {
  const token = /^Bearer (\S+)$/i.exec(header ?? "")?.[1];
  return {
    token,
    status: Object.values(credentials).includes(token) ? 200 : 401,
  };
}
