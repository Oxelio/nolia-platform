import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
  accept,
  acceptsBoth,
  bind,
  bootstrap,
  channels,
  exact,
  limit,
  metadataPath,
  resource,
  responseLimit,
  routing,
  unambiguousJson,
  validReference,
  validOutcome,
} from "./contract.mjs";
import { listenTls, postTls, readBounded } from "./tls-fixture.mjs";

export const credentials = Object.freeze({
  full: "Bearer spike-fixture-full",
  read: "Bearer spike-fixture-read",
  account: "Bearer spike-fixture-account",
  denied: "Bearer spike-fixture-nonrecoverable",
  technical: "Bearer spike-fixture-technical",
  unavailable: "Bearer spike-fixture-unavailable",
  operationUnavailable: "Bearer spike-fixture-operation-unavailable",
  slow: "Bearer spike-fixture-slow",
});

export function invocationStore(maximum = 8) {
  const slots = new Map();
  return {
    get size() {
      return slots.size;
    },
    reserve(intent, bearer, deadline, signal) {
      if (
        slots.size >= maximum ||
        signal.aborted ||
        deadline <= performance.now()
      )
        return;
      const reference = randomBytes(32).toString("hex");
      const remove = () => {
        slots.delete(reference);
        clearTimeout(timer);
        signal.removeEventListener("abort", remove);
      };
      const timer = setTimeout(
        remove,
        Math.ceil(deadline - performance.now()),
      ).unref();
      signal.addEventListener("abort", remove, { once: true });
      slots.set(reference, {
        intent,
        bearer,
        deadline,
        signal,
        consumed: false,
        remove,
      });
      return { reference, remove };
    },
    claim(reference) {
      const slot = slots.get(reference);
      if (
        !slot ||
        slot.consumed ||
        slot.signal.aborted ||
        slot.deadline <= performance.now()
      )
        return;
      slot.consumed = true;
      return slot;
    },
    loseState() {
      for (const slot of slots.values()) slot.remove();
    },
  };
}

function json(res, status, value, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(value));
}

function fail(res, status, id, code, message) {
  json(res, status, { jsonrpc: "2.0", id, error: { code, message } });
}

const publicHeaders = ["content-type", "www-authenticate"];
const statuses = new Set([
  200, 202, 400, 401, 403, 404, 405, 406, 413, 415, 500, 503,
]);
const singleton = [
  "authorization",
  "cookie",
  "host",
  "origin",
  "content-type",
  "x-forwarded-proto",
  ...routing,
];
const tokenRoles = new Map([
  [credentials.full, { account: "fixture-alpha", read: true, write: true }],
  [credentials.read, { account: "fixture-beta", read: true, write: false }],
  [
    credentials.account,
    { account: "fixture-alpha", read: false, write: false },
  ],
  [credentials.slow, { account: "fixture-alpha", read: true, write: true }],
  [
    credentials.operationUnavailable,
    { account: "fixture-alpha", read: true, write: true },
  ],
]);

export async function makeGateway({
  ca,
  identity,
  budget = 6000,
  maximum = 8,
}) {
  const slots = invocationStore(maximum);
  const state = new Map();
  const audit = [];
  const effects = [];
  let admissions = 0;
  let running = 0;
  let publicActive = 0;
  let peer;

  async function execute({ intent, bearer, deadline, signal }) {
    if (signal.aborted || deadline <= performance.now())
      return { kind: "unavailable" };
    admissions++;
    const operation = intent.operation;
    const actor = tokenRoles.get(bearer);
    if (bearer === credentials.technical) return { kind: "technical" };
    if (bearer === credentials.unavailable) return { kind: "unavailable" };
    let kind;
    if (bearer === undefined) kind = "missing";
    else if (bearer === credentials.denied) kind = "denied";
    else if (!actor) kind = "invalid";
    else if (
      operation === "set_notification_preference"
        ? !actor.write
        : operation !== "get_my_account" && !actor.read
    )
      kind = "insufficient";
    if (kind) {
      audit.push({ kind, operation, ...(actor && { actor: actor.account }) });
      return { kind };
    }

    // Controlled synthetic delay permits cancellation tests without a database.
    if (bearer === credentials.slow) {
      await delay(700, undefined, { signal }).catch(() => undefined);
      if (signal.aborted || deadline <= performance.now())
        return { kind: "unavailable" };
    }
    if (operation === "bootstrap") return { kind: "ok" };
    if (bearer === credentials.operationUnavailable)
      return { kind: "operationUnavailable" };
    const preferences = state.get(actor.account) ?? new Map();
    switch (operation) {
      case "get_my_account":
        return {
          kind: "ok",
          data: {
            identifier: actor.account,
            creationDate: "2020-01-02",
            emailVerified: true,
          },
        };
      case "get_notification_preferences":
        return {
          kind: "ok",
          data: {
            preferences: channels.map((channel) => ({
              channel,
              enabled: preferences.get(channel) ?? true,
            })),
            canChange: actor.write,
          },
        };
      case "set_notification_preference": {
        const { channel, enabled } = intent.arguments;
        if ((preferences.get(channel) ?? true) !== enabled) {
          preferences.set(channel, enabled);
          state.set(actor.account, preferences);
          effects.push({ actor: actor.account, channel, enabled });
        }
        return { kind: "ok", data: { channel, enabled } };
      }
    }
    return { kind: "technical" };
  }

  const callback = await listenTls({
    ca,
    identity,
    allowedPeers: ["host"],
    async handler(req, res) {
      if (req.method !== "POST" || req.url !== "/consume")
        return json(res, 404, {});
      let payload;
      try {
        payload = unambiguousJson(await readBounded(req, 256));
      } catch {
        return json(res, 400, {});
      }
      if (!exact(payload, ["reference"]) || !validReference(payload.reference))
        return json(res, 400, {});
      if (running >= maximum) return json(res, 503, {});
      const slot = slots.claim(payload.reference);
      if (!slot) return json(res, 409, {});
      running++;
      try {
        const outcome = await execute(slot);
        if (!validOutcome(slot.intent.operation, outcome))
          return json(res, 500, {});
        json(res, 200, outcome);
      } finally {
        running--;
      }
    },
  });

  const external = createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    if (singleton.some((name) => req.headersDistinct[name]?.length > 1)) {
      return fail(res, 400, null, -32602, "Invalid MCP request");
    }
    if (
      req.headers.host !== `127.0.0.1:${external.address().port}` ||
      (req.headers.origin !== undefined &&
        req.headers.origin !== new URL(resource).origin)
    ) {
      return fail(res, 403, null, -32000, "Forbidden");
    }
    if (req.method === "GET" && req.url === metadataPath) {
      return json(res, 200, {
        resource,
        authorization_servers: ["https://spike.example.test"],
        bearer_methods_supported: ["header"],
        scopes_supported: [bootstrap],
      });
    }
    if (req.url !== "/mcp")
      return fail(res, 404, null, -32601, "Unknown MCP method");
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      return fail(res, 405, null, -32000, "Method not allowed");
    }
    if (publicActive >= maximum)
      return fail(res, 503, null, -32603, "Service temporarily unavailable");
    publicActive++;
    const controller = new AbortController();
    const deadline = performance.now() + budget;
    let slot;
    let id = null;
    const timer = setTimeout(() => {
      controller.abort();
      if (!res.headersSent)
        fail(res, 503, id, -32603, "Service temporarily unavailable");
    }, budget).unref();
    res.once("close", () => controller.abort());
    try {
      if (
        !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")
      ) {
        return fail(res, 415, null, -32600, "MCP requires application/json");
      }
      if (!acceptsBoth(req.headers.accept))
        return fail(
          res,
          406,
          null,
          -32600,
          "MCP requires JSON and event-stream support",
        );
      if (Number(req.headers["content-length"]) > limit)
        return fail(res, 413, null, -32600, "Invalid MCP request");
      let original;
      try {
        original = unambiguousJson(await readBounded(req, limit));
      } catch {
        if (!res.headersSent)
          return fail(res, 400, null, -32602, "Invalid MCP request");
        return;
      }
      if (controller.signal.aborted) return;
      const result = bind(original);
      if (result.status)
        return fail(res, result.status, result.id, result.code, result.reason);
      id = result.message.id ?? null;
      if (result.intent) {
        slot = slots.reserve(
          result.intent,
          req.headers.authorization,
          deadline,
          controller.signal,
        );
        if (!slot)
          return fail(res, 503, id, -32603, "Service temporarily unavailable");
      }
      const headers = { accept, "content-type": "application/json" };
      for (const name of routing) {
        if (typeof req.headers[name] === "string")
          headers[name] = req.headers[name];
      }
      const response = await postTls({
        port: peer,
        ca,
        identity,
        peer: "host",
        path: "/protocol",
        body: {
          message: result.message,
          headers,
          ...(slot && { reference: slot.reference }),
        },
        signal: controller.signal,
        maxBytes: responseLimit,
      });
      if (!statuses.has(response.status))
        throw new Error("Unapproved response status");
      if (controller.signal.aborted) return;
      const forwarded = {};
      for (const name of publicHeaders) {
        const value = response.headers[name];
        if (
          name === "content-type" &&
          value !== undefined &&
          !(
            typeof value === "string" &&
            /^(application\/json|text\/event-stream)(?:\s*;|$)/i.test(value)
          )
        ) {
          throw new Error("Unapproved response media type");
        }
        if (
          typeof value === "string" &&
          value.length < 512 &&
          (name !== "www-authenticate" || [401, 403].includes(response.status))
        )
          forwarded[name] = value;
      }
      res.writeHead(response.status, forwarded).end(response.body);
    } catch {
      if (!res.headersSent && !res.destroyed)
        fail(res, 503, id, -32603, "Service temporarily unavailable");
    } finally {
      clearTimeout(timer);
      slot?.remove();
      publicActive--;
    }
  });
  external.requestTimeout = budget;
  external.headersTimeout = budget;
  external.listen(0, "127.0.0.1");
  await once(external, "listening");
  return {
    callbackPort: callback.address().port,
    endpoint: new URL(`http://127.0.0.1:${external.address().port}/mcp`),
    slots,
    audit,
    effects,
    get admissions() {
      return admissions;
    },
    connect(port) {
      peer = port;
    },
    close() {
      slots.loseState();
      external.closeAllConnections();
      callback.closeAllConnections();
      external.close();
      callback.close();
    },
  };
}
