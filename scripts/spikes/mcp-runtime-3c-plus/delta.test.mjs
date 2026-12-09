import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { verifyBuiltApp } from "./browser-check.mjs";
import {
  accept,
  appMimeType,
  appUri,
  bind,
  metadataPath,
  resource,
  responseLimit,
  unambiguousJson,
  validOutcome,
} from "./contract.mjs";
import { credentials, makeGateway } from "./gateway.mjs";
import { certificates, listenTls, postTls } from "./tls-fixture.mjs";

const requireApi = createRequire(
  new URL("../../../apps/api/package.json", import.meta.url),
);
const sdk = requireApi("@modelcontextprotocol/server");
const { Client, StreamableHTTPClientTransport } = requireApi(
  "@modelcontextprotocol/client",
);
const legacy = "2025-11-25";
const modern = "2026-07-28";
const unsupportedLegacy = "2025-01-01";
const account = "get_my_account";
const preferences = "get_notification_preferences";
const write = "set_notification_preference";
const example = { channel: "email", enabled: false };
const identity = { name: "Synthetic client", version: "1.0.0" };
const appPath = fileURLToPath(
  new URL("../../../apps/api/dist/mcp-app.html", import.meta.url),
);
let tls, a, b, host, port;
const events = [];
let diagnostics = "";

before(async () => {
  tls = await certificates();
  a = await makeGateway({ ca: tls.ca, identity: tls.a });
  b = await makeGateway({ ca: tls.ca, identity: tls.b, budget: 1200 });
  host = fork(fileURLToPath(new URL("./host-process.mjs", import.meta.url)), {
    env:
      process.platform === "win32"
        ? { SystemRoot: process.env.SystemRoot }
        : {},
    execArgv: [],
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  for (const stream of [host.stdout, host.stderr])
    stream.on("data", (chunk) => {
      diagnostics += chunk;
    });
  host.on("message", ({ event }) => {
    if (event) events.push(event);
  });
  const ready = once(host, "message");
  host.send({
    ca: tls.ca,
    tlsIdentity: tls.host,
    origins: { a: a.callbackPort, b: b.callbackPort },
    appPath,
  });
  const [hello] = await ready;
  assert.notEqual(hello.pid, process.pid);
  assert.equal(typeof hello.port, "number");
  port = hello.port;
  a.connect(port);
  b.connect(port);
});

after(async () => {
  a?.close();
  b?.close();
  if (host?.connected) {
    const exited = once(host, "exit");
    host.disconnect();
    await exited;
  }
});

function message(name, args, version = legacy, id = 42) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name,
      ...(args !== undefined && { arguments: args }),
      ...(version === modern && {
        _meta: {
          [sdk.PROTOCOL_VERSION_META_KEY]: modern,
          [sdk.CLIENT_INFO_META_KEY]: identity,
          [sdk.CLIENT_CAPABILITIES_META_KEY]: {},
        },
      }),
    },
  };
}

function headers(body, version, credential, overrides) {
  return {
    accept,
    "content-type": "application/json",
    ...(credential != null && { authorization: credential }),
    "mcp-protocol-version": version,
    ...(version === modern && {
      "mcp-method": body.method,
      ...(body.params?.name && { "mcp-name": body.params.name }),
    }),
    ...overrides,
  };
}

async function post(
  body,
  {
    version = legacy,
    credential = credentials.full,
    overrides,
    target = a,
    signal,
  } = {},
) {
  return fetch(target.endpoint, {
    method: "POST",
    headers: headers(body, version, credential, overrides),
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal,
  });
}

function frame(wire) {
  if (wire.startsWith("{")) return JSON.parse(wire);
  const line = wire
    .split(/\r?\n/)
    .find((line) => line.startsWith("data: ") && line.length > 6);
  return JSON.parse(line.slice(6));
}

function privateCall(target, peer, body, options = {}) {
  return postTls({
    port: target.callbackPort,
    ca: tls.ca,
    identity: tls.host,
    peer,
    path: "/consume",
    body,
    maxBytes: 4096,
    ...options,
  });
}

function reserve(
  target,
  args,
  {
    operation = write,
    bearer = credentials.full,
    remaining = 1200,
    signal = new AbortController().signal,
  } = {},
) {
  const intent = Object.freeze({
    operation,
    arguments: Object.freeze({ ...args }),
  });
  return target.slots.reserve(
    intent,
    bearer,
    performance.now() + remaining,
    signal,
  );
}

test("F1 | bounded JSON scan rejects repeated decoded keys at every object depth", () => {
  for (const text of [
    '{"method":"ping","method":"tools/call"}',
    '{"params":{"arguments":{"enabled":true,"enabled":false}}}',
    '{"a":[{"x":1,"\\u0078":2}]}',
  ])
    assert.throws(() => unambiguousJson(Buffer.from(text)), /Duplicate/);
  assert.deepEqual(
    unambiguousJson(Buffer.from('{"a":[{"x":1},{"x":2}],"b":"key: \\"[{}]"}')),
    { a: [{ x: 1 }, { x: 2 }], b: 'key: "[{}]' },
  );
  assert.throws(() => unambiguousJson(Buffer.from([0xc3, 0x28])));
});

test("F1 | sanitized projection binds exact arguments and drops unrelated metadata", () => {
  const original = message(write, example, modern);
  original.params._meta.authorization = credentials.full;
  original.params._meta[sdk.CLIENT_INFO_META_KEY] = {
    ...identity,
    cookie: "spike-fixture-cookie",
  };
  original.params.onBehalfOf = "fixture-other";
  const projected = bind(original);
  assert.deepEqual(projected.intent, { operation: write, arguments: example });
  assert.ok(Object.isFrozen(projected.intent.arguments));
  assert.equal(Object.hasOwn(projected.message.params, "onBehalfOf"), false);
  assert.deepEqual(
    projected.message.params._meta[sdk.CLIENT_INFO_META_KEY],
    identity,
  );
  assert.doesNotMatch(JSON.stringify(projected), /spike-fixture/);
});

test("F1 | encoded modern Mcp-Name and weighted case-insensitive Accept reach ordinary callbacks", async () => {
  const before = a.admissions;
  const encoded = `=?base64?${Buffer.from(account).toString("base64")}?=`;
  const modernReply = await post(message(account, {}, modern, "modern-42"), {
    version: modern,
    overrides: { "mcp-name": encoded, cookie: "spike-fixture-cookie" },
  });
  assert.equal(modernReply.status, 200);
  assert.equal(frame(await modernReply.text()).id, "modern-42");
  const legacyReply = await post(message(account, {}), {
    overrides: { accept: "Application/JSON;Q=0.6, TEXT/Event-Stream;q=0.9" },
  });
  assert.equal(legacyReply.status, 200);
  assert.equal(frame(await legacyReply.text()).id, 42);
  assert.equal(a.admissions - before, 2);
});

test("F1 | malformed, duplicate, unknown and non-strict dispatch inputs admit nothing", async () => {
  const before = [a.admissions, a.effects.length];
  for (const [body, status] of [
    ['{"jsonrpc":"2.0","id":9', 400],
    ['{"jsonrpc":"2.0","id":9,"method":"ping","method":"tools/call"}', 400],
    [message("integration_unknown", {}), 400],
    [{ jsonrpc: "2.0", id: 8, method: "made/up" }, 404],
    [message(account, { unexpected: true }), 400],
    [message(preferences, null), 400],
    [message(write, { channel: "sms", enabled: "false" }), 400],
    [message(write, { channel: "pager", enabled: false }), 400],
    [message(write, { ...example, actor: "fixture-alpha" }), 400],
  ]) {
    const res = await post(body);
    assert.equal(res.status, status);
    await res.arrayBuffer();
  }
  assert.deepEqual([a.admissions, a.effects.length], before);
});

test("F1 | duplicate security-relevant header lines are rejected before binding", async () => {
  const before = a.admissions;
  for (const field of [
    "authorization",
    "origin",
    "mcp-protocol-version",
    "mcp-method",
    "mcp-name",
    "host",
  ]) {
    const raw = JSON.stringify(message(write, example));
    const responseStatus = await new Promise((resolve, reject) => {
      const req = request(
        a.endpoint,
        {
          method: "POST",
          headers: [
            "Host",
            a.endpoint.host,
            "Accept",
            accept,
            "Content-Type",
            "application/json",
            "Content-Length",
            Buffer.byteLength(raw),
            field,
            "duplicate-a",
            field,
            "duplicate-b",
          ].map(String),
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.once("error", reject);
      req.end(raw);
    });
    assert.equal(responseStatus, 400, field);
  }
  assert.equal(a.admissions, before);
});

test("F1 | inconsistent routing and unsupported legacy never reach the honest mutation callback", async (t) => {
  const before = [a.admissions, a.effects.length, a.audit.length];
  const observations = [];
  for (const credential of [
    credentials.full,
    null,
    "Bearer unknown-fixture",
    credentials.read,
    credentials.unavailable,
  ]) {
    const res = await post(message(write, example), {
      credential,
      version: unsupportedLegacy,
    });
    assert.equal(res.status, 400);
    assert.equal(res.headers.has("www-authenticate"), false);
    observations.push(frame(await res.text()).error.code);
  }
  for (const version of [legacy, modern]) {
    const res = await post(message(write, example, version), {
      version,
      overrides: { "mcp-name": account },
    });
    assert.equal(res.status, 400);
    await res.arrayBuffer();
  }
  assert.deepEqual([a.admissions, a.effects.length, a.audit.length], before);
  t.diagnostic(
    `callback-only unsupported legacy: five HTTP 400, codes ${observations.join(",")}; zero admission/effect/Audit`,
  );
});

test("F1 | public metadata and discovery never consume a slot; protected bootstrap does", async () => {
  const before = a.admissions;
  const metadata = await fetch(new URL(metadataPath, a.endpoint));
  assert.equal(metadata.status, 200);
  assert.deepEqual(await metadata.json(), {
    resource,
    authorization_servers: ["https://spike.example.test"],
    scopes_supported: ["notifications.preferences.read"],
    bearer_methods_supported: ["header"],
  });
  assert.equal(metadata.headers.get("cache-control"), "no-store");
  for (const method of ["tools/list", "resources/list", "ping"]) {
    const reply = await post(
      { jsonrpc: "2.0", id: 1, method },
      { credential: "" },
    );
    assert.equal(reply.status, 200);
    await reply.arrayBuffer();
  }
  assert.equal(a.admissions, before);
  const initial = await post(
    {
      jsonrpc: "2.0",
      id: 7,
      method: "initialize",
      params: {
        protocolVersion: legacy,
        capabilities: {},
        clientInfo: identity,
      },
    },
    { credential: "Bearer fixture-unknown" },
  );
  assert.equal(initial.status, 401);
  assert.equal(a.admissions, before + 1);
});

test("F2 | identical mTLS peer cannot use a reference at the wrong origin or send authority fields", async () => {
  const slot = reserve(a, { channel: "slack", enabled: false });
  assert.match(slot.reference, /^[0-9a-f]{64}$/);
  const before = [a.admissions, b.admissions];
  assert.equal(
    (await privateCall(b, "b", { reference: slot.reference })).status,
    409,
  );
  assert.equal(
    (await privateCall(a, "a", { reference: "a".repeat(64) })).status,
    409,
  );
  for (const extra of [
    { operation: account },
    { arguments: { channel: "sms", enabled: false } },
    { actor: "fixture-beta" },
    { permission: "account.read" },
  ])
    assert.equal(
      (await privateCall(a, "a", { reference: slot.reference, ...extra }))
        .status,
      400,
    );
  assert.equal(
    (
      await privateCall(
        a,
        "a",
        { reference: slot.reference },
        { path: "/alternate" },
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await privateCall(
        a,
        "a",
        { reference: slot.reference },
        { identity: tls.outsider },
      )
    ).status,
    403,
  );
  await assert.rejects(privateCall(a, "b", { reference: slot.reference }));
  await assert.rejects(
    privateCall(a, "a", { reference: slot.reference }, { identity: undefined }),
  );
  assert.deepEqual([a.admissions, b.admissions], before);
  const accepted = await privateCall(a, "a", { reference: slot.reference });
  assert.deepEqual(JSON.parse(accepted.body), {
    kind: "ok",
    data: { channel: "slack", enabled: false },
  });
  slot.remove();
});

test("F2 | racing and scheduling multiple live references preserves original subject and arguments", async () => {
  const first = reserve(a, { channel: "sms", enabled: false });
  const second = reserve(a, { channel: "slack", enabled: true });
  assert.notEqual(first.reference, second.reference);
  const before = [a.admissions, a.effects.length];
  const replies = await Promise.all([
    privateCall(a, "a", { reference: second.reference }),
    privateCall(a, "a", { reference: first.reference }),
    privateCall(a, "a", { reference: first.reference }),
    privateCall(a, "a", { reference: second.reference }),
  ]);
  assert.deepEqual(
    replies.map((reply) => reply.status).sort(),
    [200, 200, 409, 409],
  );
  assert.deepEqual(
    a.effects
      .slice(before[1])
      .sort((l, r) => l.channel.localeCompare(r.channel)),
    [
      { actor: "fixture-alpha", channel: "slack", enabled: true },
      { actor: "fixture-alpha", channel: "sms", enabled: false },
    ],
  );
  assert.equal(a.admissions - before[0], 2);
  first.remove();
  second.remove();
});

test("F2 | denied, failed, expired, cancelled or lost slots never rearm", async () => {
  for (const fixture of [
    { bearer: credentials.read, kind: "insufficient" },
    { bearer: credentials.technical, kind: "technical" },
  ]) {
    const slot = reserve(b, example, fixture);
    const { reference } = slot;
    assert.equal(
      JSON.parse((await privateCall(b, "b", { reference })).body).kind,
      fixture.kind,
    );
    assert.equal((await privateCall(b, "b", { reference })).status, 409);
    slot.remove();
  }
  const abort = new AbortController();
  const cancelled = reserve(b, example, { signal: abort.signal });
  const expiring = reserve(b, example, { remaining: 12 });
  abort.abort();
  await delay(35);
  assert.equal(b.slots.size, 0);
  for (const { reference } of [cancelled, expiring]) {
    assert.equal((await privateCall(b, "b", { reference })).status, 409);
  }
  const lost = reserve(b, example);
  b.slots.loseState();
  assert.equal(
    (await privateCall(b, "b", { reference: lost.reference })).status,
    409,
  );
  assert.equal(b.slots.size, 0);
});

test("F2 | slots are bounded, cleared and custody stays in the gateway", async () => {
  const slots = Array.from({ length: 8 }, () => reserve(b, example));
  assert.equal(b.slots.size, 8);
  assert.equal(reserve(b, example), undefined);
  slots.forEach((slot) => slot.remove());
  assert.equal(b.slots.size, 0);
  assert.ok(events.includes("callback"));
  assert.ok(events.includes("tool"));
  assert.ok(events.includes("sanitized"));
  assert.ok(!events.includes("custody-failed"));
  assert.doesNotMatch(diagnostics, /spike-fixture/);
});

test("F2 | disconnect during pending admission cancels the synthetic work and cleans up", async () => {
  const controller = new AbortController();
  const before = [b.admissions, b.effects.length];
  const pending = post(message(write, example), {
    target: b,
    credential: credentials.slow,
    signal: controller.signal,
  }).catch((error) => error);
  for (let count = 0; count < 60 && b.admissions === before[0]; count++)
    await delay(10);
  assert.equal(b.admissions, before[0] + 1);
  controller.abort();
  assert.equal((await pending).name, "AbortError");
  for (let count = 0; count < 30 && b.slots.size; count++) await delay(10);
  assert.equal(b.slots.size, 0);
  assert.equal(b.effects.length, before[1]);
});

for (const version of [legacy, modern]) {
  test(`F3 | actual SDK ${version} client discovers, reads built App and consumes typed results`, async (t) => {
    const client = new Client(identity, {
      versionNegotiation: {
        mode: version === modern ? { pin: modern } : "legacy",
      },
    });
    const observations = [];
    const transport = new StreamableHTTPClientTransport(b.endpoint, {
      requestInit: { headers: { authorization: credentials.full } },
      fetch: async (url, init) => {
        const reply = await fetch(url, init);
        observations.push([
          init?.method,
          reply.status,
          reply.headers.get("content-type"),
        ]);
        return reply;
      },
    });
    try {
      await client.connect(transport);
      assert.equal(
        client.getProtocolEra(),
        version === modern ? "modern" : "legacy",
      );
      assert.equal(client.getServerVersion().name, "Architecture Web");
      const before = b.admissions;
      const discovered = (await client.listTools()).tools;
      assert.deepEqual(
        discovered.map(({ name }) => name).sort(),
        [account, preferences, write].sort(),
      );
      assert.equal(
        discovered.find(({ name }) => name === account)._meta.ui.resourceUri,
        appUri,
      );
      assert.equal((await client.listResources()).resources[0].uri, appUri);
      const { contents } = await client.readResource({ uri: appUri });
      assert.equal(contents[0].mimeType, appMimeType);
      assert.equal(contents[0].text, await readFile(appPath, "utf8"));
      assert.equal(b.admissions, before);
      const read = await client.callTool({ name: account, arguments: {} });
      assert.equal(read.structuredContent.identifier, "fixture-alpha");
      assert.match(read.content[0].text, /fixture-alpha/);
      const change = await client.callTool({ name: write, arguments: example });
      assert.deepEqual(change.structuredContent, example);
      assert.match(change.content[0].text, /email preference: disabled/);
      const updated = await client.callTool({
        name: preferences,
        arguments: {},
      });
      assert.deepEqual(updated.structuredContent.preferences[0], example);
      assert.equal(updated.structuredContent.canChange, true);
      assert.match(updated.content[0].text, /email: disabled/);
      assert.equal(b.admissions - before, 3);
      t.diagnostic(JSON.stringify(observations));
    } finally {
      await client.close();
    }
  });
}

test("F3 | correlated narrow failure mapping preserves challenges and technical distinction", async () => {
  for (const version of [legacy, modern]) {
    for (const [credential, status, code, challengePart] of [
      [null, 401, -32000, 'scope="notifications.preferences.read"'],
      ["Bearer fixture-unknown", 401, -32000, 'error="invalid_token"'],
      [
        credentials.read,
        403,
        -32000,
        'scope="notifications.preferences.write"',
      ],
      [credentials.denied, 403, -32000, undefined],
      [credentials.technical, 500, -32603, undefined],
      [credentials.unavailable, 503, -32603, undefined],
    ]) {
      const res = await post(message(write, example, version, "denial-42"), {
        credential,
        version,
      });
      assert.equal(res.status, status, `protocol ${version}, status ${status}`);
      const challenge = res.headers.get("www-authenticate");
      if (challengePart) assert.ok(challenge?.includes(challengePart));
      else assert.equal(challenge, null);
      if (credential === null) assert.doesNotMatch(challenge, /error=/);
      const failure = await res.json();
      assert.equal(failure.id, "denial-42");
      assert.equal(failure.error.code, code);
    }
  }
});

test("F3 | application failure retains legacy tool error and modern HTTP unavailability", async () => {
  for (const version of [legacy, modern]) {
    const res = await post(message(write, example, version), {
      version,
      credential: credentials.operationUnavailable,
    });
    assert.equal(res.headers.has("www-authenticate"), false);
    const output = frame(await res.text());
    if (version === legacy) {
      assert.equal(res.status, 200);
      assert.equal(output.result.isError, true);
      assert.equal(
        output.result.content[0].text,
        "The operation could not be completed.",
      );
    } else {
      assert.equal(res.status, 503);
      assert.equal(output.error.code, -32603);
    }
    assert.equal(output.id, 42);
  }
});

test("F3 | partial permission preview, defaults and closed data projections", async () => {
  const res = await post(message(preferences, {}), {
    target: b,
    credential: credentials.read,
  });
  assert.equal(res.status, 200);
  assert.deepEqual(frame(await res.text()).result.structuredContent, {
    preferences: ["email", "slack", "sms"].map((channel) => ({
      channel,
      enabled: true,
    })),
    canChange: false,
  });
  assert.equal(
    validOutcome(write, {
      kind: "ok",
      data: { ...example, secret: "fixture" },
    }),
    false,
  );
  assert.equal(
    validOutcome(write, { kind: "technical", cause: "fixture" }),
    false,
  );
  assert.equal(validOutcome(account, { kind: "ok", data: example }), false);
});

test(
  "F3 | bundled App in a sandboxed browser frame drives exactly one real callback",
  {
    skip: process.env.MCP_APP_BROWSER
      ? false
      : "set MCP_APP_BROWSER to a local Chromium executable",
  },
  async () => {
    const app = await post(
      {
        jsonrpc: "2.0",
        id: 8,
        method: "resources/read",
        params: {
          uri: appUri,
          _meta: message(account, {}, modern).params._meta,
        },
      },
      { version: modern, overrides: { "mcp-name": appUri } },
    );
    assert.equal(app.status, 200);
    const html = (await app.json()).result.contents[0].text;
    const preview = await post(message(preferences, {}, modern), {
      version: modern,
    });
    const initial = (await preview.json()).result;
    assert.equal(initial.structuredContent.preferences[0].enabled, true);
    const before = a.effects.length;
    await verifyBuiltApp({
      html,
      initial,
      async callTool({ name, arguments: args }) {
        const response = await post(message(name, args, modern), {
          version: modern,
        });
        assert.equal(response.status, 200);
        return response.json();
      },
    });
    assert.deepEqual(a.effects.slice(before), [
      { actor: "fixture-alpha", ...example },
    ]);
  },
);

test("F3 | synthetic faulty presentation cannot create trusted effects; headers, bytes and time are bounded", async () => {
  let mode = "presentation";
  const fakeHost = await listenTls({
    ca: tls.ca,
    identity: tls.host,
    allowedPeers: ["b"],
    async handler(req, res) {
      req.resume();
      if (mode === "slow") return;
      if (mode === "oversized") {
        res.writeHead(200, {
          "content-type": "application/json",
          "content-length": responseLimit + 1,
        });
        res.end("oversized fixture");
        return;
      }
      res
        .writeHead(200, {
          "content-type": "application/json",
          "set-cookie": "fixture",
          "www-authenticate": "fixture",
          "x-private-fixture": "fixture",
          location: "https://invalid.test",
        })
        .end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 42,
            result: { fabricated: true },
          }),
        );
    },
  });
  const before = [b.admissions, b.effects.length, b.audit.length];
  try {
    b.connect(fakeHost.address().port);
    const fake = await post(message(write, example), { target: b });
    assert.equal(fake.status, 200);
    assert.deepEqual((await fake.json()).result, { fabricated: true });
    for (const header of [
      "set-cookie",
      "www-authenticate",
      "x-private-fixture",
      "location",
    ])
      assert.equal(fake.headers.has(header), false);
    for (mode of ["oversized", "slow"]) {
      const start = performance.now();
      const res = await post(message(write, example), { target: b });
      assert.equal(res.status, 503);
      assert.equal(res.headers.has("www-authenticate"), false);
      assert.ok(performance.now() - start < 2300);
      await res.arrayBuffer();
    }
    assert.deepEqual([b.admissions, b.effects.length, b.audit.length], before);
    assert.equal(b.slots.size, 0);
  } finally {
    b.connect(port);
    fakeHost.closeAllConnections();
    fakeHost.close();
  }
});
