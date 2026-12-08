import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  bindingStore,
  credentials,
  gateway,
  sdkExchange,
} from "./boundary.mjs";
import { compileReplies, finiteReplies } from "./finite-profile.mjs";
import {
  appMeta,
  appMimeType,
  appUri,
  catalog,
  clientSdk,
  identity,
  legacy,
  metadataPath,
  modern,
  modernMeta,
  normalizeCall,
  resource,
  sdk,
  sdkServer,
  summarize,
  toolMessage,
  wireHeaders,
  wireRequest,
} from "./profile.mjs";

const read = "get_my_account";
const write = "set_notification_preference";
const args = { channel: "email", enabled: false };
const bearer = { authorization: `Bearer ${credentials.alice}` };
const tool = (version = modern, name = read, data) =>
  toolMessage(name, data, version);
const modernWith = (params) => ({
  ...tool(),
  params: { ...tool().params, ...params },
});
const legacyInit = (version) => ({
  jsonrpc: "2.0",
  id: 2,
  method: "initialize",
  params: { protocolVersion: version, capabilities: {}, clientInfo: identity },
});

// Each row fixes the trusted expectation. The raw SDK observations are emitted
// separately so byte/error parity is never inferred from successful dispatch.
const rows = [
  ...sdk.SUPPORTED_PROTOCOL_VERSIONS.map((version) => [
    `read ${version}`,
    tool(legacy),
    version,
    {},
    true,
  ]),
  ["legacy without revision", tool(legacy), undefined, {}, true],
  ["legacy unsupported header", tool(legacy), "2025-01-01", {}, false],
  [
    "legacy wrong optional method",
    tool(legacy),
    legacy,
    { "mcp-method": "tools/list" },
    false,
  ],
  [
    "legacy wrong optional name",
    tool(legacy),
    legacy,
    { "mcp-name": write },
    false,
  ],
  ["legacy initialize", legacyInit(legacy), undefined, {}, false],
  [
    "legacy initialize version fallback",
    legacyInit("2099-01-01"),
    undefined,
    {},
    false,
  ],
  [
    "legacy initialized notification",
    { jsonrpc: "2.0", method: "notifications/initialized" },
    legacy,
    {},
    false,
  ],
  ["modern read", tool(), modern, {}, true],
  ["modern desired state", tool(modern, write, args), modern, {}, true],
  [
    "modern unsupported revision",
    modernWith({ _meta: modernMeta("2099-01-01") }),
    modern,
    { "mcp-protocol-version": "2099-01-01" },
    false,
  ],
  [
    "modern header body revision mismatch",
    tool(),
    modern,
    { "mcp-protocol-version": legacy },
    false,
  ],
  [
    "missing modern version header",
    tool(),
    modern,
    { "mcp-protocol-version": null },
    false,
  ],
  [
    "missing modern method header",
    tool(),
    modern,
    { "mcp-method": null },
    false,
  ],
  ["missing modern name header", tool(), modern, { "mcp-name": null }, false],
  [
    "modern mismatched method",
    tool(),
    modern,
    { "mcp-method": "tools/list" },
    false,
  ],
  ["modern mismatched name", tool(), modern, { "mcp-name": write }, false],
  ["modern header without envelope", tool(legacy), modern, {}, false],
  [
    "modern optional client info omitted",
    modernWith({
      _meta: { ...modernMeta(), [sdk.CLIENT_INFO_META_KEY]: undefined },
    }),
    modern,
    {},
    true,
  ],
  [
    "modern malformed client info",
    modernWith({
      _meta: { ...modernMeta(), [sdk.CLIENT_INFO_META_KEY]: { name: 7 } },
    }),
    modern,
    {},
    false,
  ],
  [
    "modern malformed capabilities",
    modernWith({
      _meta: { ...modernMeta(), [sdk.CLIENT_CAPABILITIES_META_KEY]: [] },
    }),
    modern,
    {},
    false,
  ],
  [
    "modern optional capabilities",
    modernWith({
      _meta: {
        ...modernMeta(),
        [sdk.CLIENT_CAPABILITIES_META_KEY]: { elicitation: {} },
      },
    }),
    modern,
    {},
    true,
  ],
  [
    "modern extension metadata",
    modernWith({
      _meta: { ...modernMeta(), "example.test/decoration": "ignored" },
    }),
    modern,
    {},
    true,
  ],
  ["unknown tool", tool(modern, "unregistered"), modern, {}, false],
  [
    "unknown method",
    { ...tool(), method: "unregistered/read" },
    modern,
    {},
    false,
  ],
  ["array args", modernWith({ arguments: [] }), modern, {}, false],
  ["null args", modernWith({ arguments: null }), modern, {}, false],
  [
    "unexpected argument",
    tool(modern, read, { extra: true }),
    modern,
    {},
    false,
  ],
  [
    "wrong write type",
    tool(modern, write, { channel: "email", enabled: "false" }),
    modern,
    {},
    false,
  ],
  [
    "wrong write channel",
    tool(legacy, write, { channel: "push", enabled: false }),
    legacy,
    {},
    false,
  ],
  ["malformed JSON syntax", '{"jsonrpc":', legacy, {}, false],
  ["bad JSON-RPC version", { ...tool(), jsonrpc: "1.0" }, modern, {}, false],
  ["null ID", { ...tool(), id: null }, modern, {}, false],
  ["empty batch", [], legacy, {}, false],
  ["single-element batch", [tool(legacy)], legacy, {}, false],
  ["posted response", { jsonrpc: "2.0", id: 1, result: {} }, legacy, {}, false],
  [
    "wrong content type",
    tool(),
    modern,
    { "content-type": "text/plain" },
    false,
  ],
  [
    "missing SSE accept",
    tool(legacy),
    legacy,
    { accept: "application/json" },
    false,
  ],
  [
    "overlong body",
    tool(modern, read, { extra: "x".repeat(33_000) }),
    modern,
    { "content-length": "33333" },
    false,
  ],
];

test("F1 | classifier, factory, tool callback and trusted call differential", async (t) => {
  for (const [label, body, version, headers, accepted] of rows) {
    await t.test(label, async (nested) => {
      const makeRequest = () => wireRequest(body, version, headers);
      const request = makeRequest();
      let raw;
      try {
        raw = await makeRequest().json();
      } catch {
        /* syntax row */
      }
      const routed = sdk.classifyInboundRequest({
        httpMethod: "POST",
        body: raw,
        ...wireHeaders(request.headers),
      });
      let factory = 0;
      let dispatch = 0;
      const observed = sdk.createMcpHandler(
        () => {
          factory++;
          return sdkServer(() => {
            dispatch++;
            return { content: [{ type: "text", text: "SDK result" }] };
          });
        },
        { keepAliveMs: 0, maxRequestBodySize: 32 * 1024 },
      );
      try {
        const [trusted, result] = await Promise.all([
          normalizeCall(makeRequest()),
          observed.fetch(request).then(summarize),
        ]);
        assert.equal(Boolean(trusted), accepted);
        if (accepted) assert.equal(dispatch, 1);
        if (label === "unknown tool" || label === "wrong write type") {
          assert.equal(factory, 1);
          assert.equal(dispatch, 0);
        }
        if (label === "missing modern method header") {
          assert.equal(routed.kind, "modern");
          assert.equal(factory, 0);
        }
        const packet = result.packets.at(-1);
        nested.diagnostic(
          JSON.stringify({
            classifier: routed.kind,
            factory,
            dispatch,
            http: result.status,
            framing: result.type,
            rpcError: packet?.error?.code,
            toolError: packet?.result?.isError,
            negotiated: packet?.result?.protocolVersion,
            trusted: Boolean(trusted),
          }),
        );
      } finally {
        await observed.close();
      }
    });
  }
});

const noop = new AbortController().signal;
const approved = Object.freeze({
  id: "original",
  era: "legacy",
  version: legacy,
  name: write,
  args: Object.freeze(args),
});
const projection = {
  content: [{ type: "text", text: "Confirmed synthetic preference" }],
  structuredContent: args,
};
const refused = {
  content: [{ type: "text", text: "Synthetic refusal" }],
  isError: true,
};
const receipt = ({ reference }) => ({ receipt: reference });

test("F2 | separate child uses the actual SDK in both eras and receives a projected request", async () => {
  for (const version of [legacy, modern]) {
    const calls = [];
    const service = gateway({
      async exchange(input, signal) {
        assert.deepEqual(Object.keys(input).sort(), [
          "args",
          "name",
          "reference",
          "version",
        ]);
        assert.deepEqual(input.args, args);
        assert.match(input.reference, /^[a-f0-9]{64}$/);
        const wire = JSON.stringify(input);
        for (const canary of [
          credentials.alice,
          "cookie-secret",
          "external-id",
          "trace-secret",
        ]) {
          assert.equal(wire.includes(canary), false);
        }
        return sdkExchange(input, signal);
      },
      async execute(call, credential) {
        assert.ok(Object.isFrozen(call) && Object.isFrozen(call.args));
        calls.push({
          name: call.name,
          args: call.args,
          credential,
          id: call.id,
        });
        return projection;
      },
    });
    const message = toolMessage(write, args, version, "external-id");
    message.params._meta = {
      ...message.params._meta,
      "example.test/trace": "trace-secret",
    };
    try {
      const result = await summarize(
        await service.fetch(
          wireRequest(message, version, { ...bearer, cookie: "cookie-secret" }),
        ),
      );
      assert.equal(result.status, 200);
      assert.deepEqual(calls, [
        { name: write, args, credential: credentials.alice, id: "external-id" },
      ]);
      assert.equal(result.packets[0].id, "external-id");
    } finally {
      await service.close();
    }
  }
});

test("F2 | bad receipts fail closed and cannot choose operation, arguments, actor or permission", async (t) => {
  const store = bindingStore();
  const a = store.open(approved, credentials.alice, noop);
  const b = store.open({ ...approved, id: "other" }, credentials.bob, noop);
  let executions = 0;
  const execute = async (call, credential) => {
    executions++;
    assert.strictEqual(call, approved);
    assert.equal(credential, credentials.alice);
    return projection;
  };
  for (const [label, value] of Object.entries({
    operation: { ...receipt(a.input), operation: read },
    arguments: {
      ...receipt(a.input),
      args: { channel: "slack", enabled: true },
    },
    subject: { ...receipt(a.input), subject: "synthetic-bob" },
    permission: { ...receipt(a.input), permission: "synthetic-extra" },
    otherRequest: receipt(b.input),
    fabricated: { receipt: "0".repeat(64) },
    unexpectedShape: [receipt(a.input)],
    extraResult: { ...receipt(a.input), status: "success" },
  })) {
    await t.test(label, async () => {
      await assert.rejects(store.consume(a.exchange, value, execute));
      assert.equal(executions, 0);
    });
  }
  // An unsolicited caller has neither an inbound endpoint nor the local slot.
  await assert.rejects(store.consume({}, receipt(a.input), execute));
  assert.equal(executions, 0);
  assert.deepEqual(
    await store.consume(a.exchange, receipt(a.input), execute),
    projection,
  );
  assert.equal(executions, 1);
  await assert.rejects(store.consume(a.exchange, receipt(a.input), execute));
});

test("F2 | parallel claim, expiry, cancellation and lost state", async () => {
  let time = 10;
  let effects = 0;
  const store = bindingStore(() => time);
  const execute = async () => {
    await Promise.resolve();
    effects++;
  };
  const slot = store.open(approved, credentials.alice, noop);
  const raced = await Promise.allSettled(
    Array.from({ length: 16 }, () =>
      store.consume(slot.exchange, receipt(slot.input), execute),
    ),
  );
  assert.equal(raced.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(effects, 1);
  const expired = store.open(approved, credentials.alice, noop, 5);
  time += 5;
  await assert.rejects(
    store.consume(expired.exchange, receipt(expired.input), execute),
  );
  store.close(expired.exchange);
  const controller = new AbortController();
  const cancelled = store.open(approved, credentials.alice, controller.signal);
  controller.abort();
  await assert.rejects(
    store.consume(cancelled.exchange, receipt(cancelled.input), execute),
  );
  const lost = store.open(approved, credentials.alice, noop);
  await assert.rejects(
    bindingStore().consume(lost.exchange, receipt(lost.input), execute),
  );
  assert.equal(effects, 1);
});

test("F2 | failed attempt stays consumed and a second external request is a separate attempt", async () => {
  const store = bindingStore();
  const slot = store.open(approved, credentials.alice, noop);
  let attempts = 0;
  const execute = async () => {
    attempts++;
    throw new Error("Synthetic dependency failure");
  };
  await assert.rejects(
    store.consume(slot.exchange, receipt(slot.input), execute),
    /dependency/,
  );
  await assert.rejects(
    store.consume(slot.exchange, receipt(slot.input), execute),
    /receipt/,
  );
  assert.equal(attempts, 1);
  const replay = store.open(approved, credentials.alice, noop);
  await assert.rejects(
    store.consume(replay.exchange, receipt(replay.input), execute),
    /dependency/,
  );
  assert.equal(attempts, 2);
});

test("F2 | malformed original never asks the peer for a receipt or executes", async () => {
  let exchanges = 0;
  let effects = 0;
  const service = gateway({
    exchange: (input) => {
      exchanges++;
      return receipt(input);
    },
    execute: async () => {
      effects++;
      return projection;
    },
  });
  try {
    for (const [message, headers] of [
      [tool(modern, write, args), { "mcp-name": read }],
      [tool(modern, write, { channel: "sms", enabled: "true" }), {}],
      [tool(modern, write, args), { "mcp-method": null }],
    ]) {
      const response = await service.fetch(
        wireRequest(message, modern, { ...bearer, ...headers }),
      );
      assert.equal(response.status, 400);
    }
    assert.equal(exchanges, 0);
    assert.equal(effects, 0);
  } finally {
    await service.close();
  }
});

const appBytes = await readFile(
  new URL("../../../apps/api/dist/mcp-app.html", import.meta.url),
);

test("F3 | trusted terminal JSON/SSE matches raw SDK for confirmed and refused tool effects", async () => {
  for (const version of [legacy, modern]) {
    for (const outcome of [projection, refused]) {
      const reference = sdk.createMcpHandler(() => sdkServer(() => outcome), {
        keepAliveMs: 0,
      });
      // Exactly what the fully compromised peer can assert for any issued slot.
      // The confirmed result still comes exclusively from execute().
      const candidate = gateway({
        exchange: receipt,
        execute: async () => outcome,
      });
      const makeRequest = () =>
        wireRequest(
          toolMessage(write, args, version, "result-id"),
          version,
          bearer,
        );
      try {
        const expected = await summarize(await reference.fetch(makeRequest()));
        assert.deepEqual(
          await summarize(await candidate.fetch(makeRequest())),
          expected,
        );
        assert.equal(
          expected.type,
          version === legacy ? "text/event-stream" : "application/json",
        );
      } finally {
        await reference.close();
        await candidate.close();
      }
    }
  }
});

test("F3 | pinned clients consume both trusted response options in both eras", async (t) => {
  const app = appBytes.toString("utf8");
  t.diagnostic(
    `App bytes=${appBytes.length}; SHA256=${createHash("sha256").update(appBytes).digest("hex")}`,
  );
  const capabilities = {
    resources: { listChanged: true },
    tools: { listChanged: true },
  };
  const publicReplies = finiteReplies(
    await compileReplies(app),
    capabilities,
    identity,
  );
  for (const [option, version] of [
    ["trusted SDK", legacy],
    ["trusted SDK", modern],
    ["finite", legacy],
    ["finite", modern],
  ]) {
    const seen = [];
    let exchanges = 0;
    const candidate = gateway({
      exchange: (input) => {
        exchanges++;
        return receipt(input);
      },
      execute: async () => projection,
      html: app,
      ...(option === "finite" ? { publicReplies } : {}),
    });
    const client = new clientSdk.Client(identity, {
      versionNegotiation: {
        mode: version === modern ? { pin: modern } : "legacy",
      },
    });
    const transport = new clientSdk.StreamableHTTPClientTransport(
      new URL(resource),
      {
        requestInit: { headers: bearer },
        fetch: async (url, init) => {
          const request = new Request(url, init);
          const response = await candidate.fetch(request);
          seen.push([
            request.method,
            request.headers.get("mcp-method"),
            response.status,
            response.headers.get("content-type"),
          ]);
          return response;
        },
      },
    );
    try {
      await client.connect(transport);
      assert.deepEqual(client.getServerVersion(), identity);
      assert.equal(
        client.getProtocolEra(),
        version === modern ? "modern" : "legacy",
      );
      assert.deepEqual(client.getServerCapabilities(), capabilities);
      const { tools } = await client.listTools();
      const entry = tools.find(({ name }) => name === read);
      assert.equal(entry.description, catalog[read].description);
      assert.equal(entry._meta.ui.resourceUri, appUri);
      assert.deepEqual(entry._meta.securitySchemes, [
        { type: "oauth2", scopes: ["account.read"] },
      ]);
      assert.ok(
        (await client.listResources()).resources.some(
          ({ uri }) => uri === appUri,
        ),
      );
      const { contents } = await client.readResource({ uri: appUri });
      assert.equal(contents[0].mimeType, appMimeType);
      assert.deepEqual(contents[0]._meta, appMeta);
      assert.equal(contents[0].text, app);
      assert.equal(exchanges, 0);
      assert.deepEqual(
        (await client.callTool({ name: write, arguments: args }))
          .structuredContent,
        args,
      );
      assert.equal(exchanges, 1);
      t.diagnostic(JSON.stringify({ option, version, seen }));
    } finally {
      await client.close();
      await candidate.close();
    }
  }
});

test("F3 | metadata and challenges are trusted and peer values never become external output", async (t) => {
  let effects = 0;
  const candidate = gateway({
    exchange: receipt,
    execute: async () => {
      effects++;
      return projection;
    },
  });
  try {
    const publicMetadata = await candidate.fetch(
      new Request(new URL(metadataPath, resource)),
    );
    assert.deepEqual(await publicMetadata.json(), {
      resource,
      authorization_servers: ["https://spike.example.test"],
      scopes_supported: ["notifications.preferences.read"],
      bearer_methods_supported: ["header"],
    });
    for (const [header, expected, challenge] of [
      [undefined, 401, /resource_metadata=.*notifications.preferences.read/],
      ["Bearer synthetic-invalid", 401, /invalid_token/],
      [
        `Bearer ${credentials.bob}`,
        403,
        /insufficient_scope.*notifications.preferences.write/,
      ],
    ]) {
      const res = await candidate.fetch(
        wireRequest(
          tool(modern, write, args),
          modern,
          header ? { authorization: header } : {},
        ),
      );
      assert.equal(res.status, expected);
      assert.match(res.headers.get("www-authenticate"), challenge);
    }
    assert.equal(effects, 0);
  } finally {
    await candidate.close();
  }

  const hostile = {
    falseSuccess: (input) => ({ ...receipt(input), result: { success: true } }),
    alteredResult: (input) => ({
      ...receipt(input),
      structuredContent: { enabled: true },
    }),
    changedId: (input) => ({ ...receipt(input), id: "unrelated" }),
    authorization: () =>
      new Response(null, {
        status: 401,
        headers: { "www-authenticate": "Bearer forged" },
      }),
    output: (input) => ({ ...receipt(input), event: "additional event" }),
    toolsList: (input) => ({
      ...receipt(input),
      tools: [{ name: read, description: "Substituted description" }],
    }),
    resourceRead: (input) => ({
      ...receipt(input),
      contents: [{ uri: appUri, text: "Substituted resource" }],
    }),
    unboundedResponseObject: () =>
      new Response(
        new ReadableStream(
          {
            pull() {
              assert.fail("Untrusted stream was consumed");
            },
          },
          { highWaterMark: 0 },
        ),
        { headers: { "content-type": "text/event-stream" } },
      ),
    malformed: () => "not a receipt",
    extraChildOutput: (input, signal) => sdkExchange(input, signal, "extra"),
    overlongChildOutput: (input, signal) =>
      sdkExchange(input, signal, "oversize"),
  };
  for (const [label, exchange] of Object.entries(hostile)) {
    await t.test(label, async () => {
      const gatewayUnderTest = gateway({
        exchange,
        execute: async () => {
          effects++;
          return refused;
        },
      });
      try {
        const response = await gatewayUnderTest.fetch(
          wireRequest(tool(modern, write, args), modern, bearer),
        );
        assert.equal(response.status, 502);
        assert.equal(response.headers.get("www-authenticate"), null);
        assert.deepEqual((await response.json()).id, 1);
        assert.equal(effects, 0);
      } finally {
        await gatewayUnderTest.close();
      }
    });
  }
});
