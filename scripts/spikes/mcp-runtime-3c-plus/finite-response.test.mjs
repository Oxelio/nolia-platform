import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { accept, appUri, responseLimit } from "./contract.mjs";
import { sdkExchange } from "./protocol.mjs";

const requireApi = createRequire(
  new URL("../../../apps/api/package.json", import.meta.url),
);
const sdk = requireApi("@modelcontextprotocol/server");
const appHtml = await readFile(
  new URL("../../../apps/api/dist/mcp-app.html", import.meta.url),
  "utf8",
);
const legacy = "2025-11-25";
const modern = "2026-07-28";
const tool = "set_notification_preference";
const preference = { channel: "email", enabled: false };
const maxSlots = 8;

function input(version, resource = false) {
  const method = resource ? "resources/read" : "tools/call";
  const name = resource ? appUri : tool;
  const params = resource ? { uri: appUri } : { name, arguments: preference };
  if (version === modern) {
    params._meta = {
      [sdk.PROTOCOL_VERSION_META_KEY]: modern,
      [sdk.CLIENT_INFO_META_KEY]: { name: "Synthetic client", version: "1.0" },
      [sdk.CLIENT_CAPABILITIES_META_KEY]: {},
    };
  }
  return {
    message: { jsonrpc: "2.0", id: 254, method, params },
    headers: {
      accept,
      "content-type": "application/json",
      "mcp-protocol-version": version,
      ...(version === modern && { "mcp-method": method, "mcp-name": name }),
    },
  };
}

function readPacket(body) {
  return JSON.parse(
    body.startsWith("{") ? body : /^data: (\{.*\})$/mu.exec(body)[1],
  );
}

function observation() {
  const signal = new PassThrough({ objectMode: true });
  return {
    emit: (value) => signal.write(value),
    async next() {
      return signal.read() ?? (await once(signal, "readable"), signal.read());
    },
  };
}

test("SDK serializes App in both eras and enforces the exact 1 MiB boundary", async () => {
  for (const version of [legacy, modern]) {
    const request = input(version, true);
    const exchange = (html) =>
      sdkExchange(
        request,
        () => assert.fail("App read admitted"),
        html,
        AbortSignal.timeout(2000),
      );
    const built = await exchange(appHtml);
    assert.equal(built.status, 200);
    assert.equal(
      readPacket(built.body.toString()).result.contents[0].text,
      appHtml,
    );
    assert.ok(built.body.length < responseLimit);
    const empty = await exchange("");
    const exact = "a".repeat(responseLimit - empty.body.length);
    assert.equal((await exchange(exact)).body.length, responseLimit);
    await assert.rejects(
      () => exchange(exact + "a"),
      /SDK response exceeds limit/,
    );
    console.log(
      `APP ${version} source=${Buffer.byteLength(appHtml)} serialized=${built.body.length} exact=${responseLimit} plusOne=rejected`,
    );
  }
});

test("actual SDK callback completes before public header commit; write retains slots", async (t) => {
  const events = observation();
  const requests = new Map();
  let live = 0;
  let liveBytes = 0;
  let peakSlots = 0;
  let peakBytes = 0;

  const server = createServer(async (req, res) => {
    const state = requests.get(req.url);
    if (live === maxSlots) return res.writeHead(503).end();
    live++;
    peakSlots = Math.max(peakSlots, live);
    const controller = new AbortController();
    let bytes = 0;
    const timer = setTimeout(() => {
      state.timedOut = true;
      controller.abort();
      if (res.headersSent) res.destroy();
      else res.writeHead(503).end();
    }, state.budget ?? 3000);
    res.once("finish", () => {
      state.finished = true;
    });
    res.once("close", () => {
      clearTimeout(timer);
      controller.abort();
      live--;
      liveBytes -= bytes;
      events.emit({ url: req.url, event: "released" });
    });

    try {
      const { status, body, headers } = await sdkExchange(
        input(state.version, state.resource),
        async () => {
          state.admissions++;
          events.emit({ url: req.url, event: "admitting" });
          await delay(state.admissionDelay ?? 5, undefined, {
            signal: controller.signal,
          });
          if (state.outcome !== "ok") return { kind: state.outcome };
          state.mutations++;
          return { kind: "ok", data: preference };
        },
        state.resource ? appHtml : "",
        controller.signal,
      );
      controller.signal.throwIfAborted();
      state.finalStatus = status;
      bytes = body.length;
      liveBytes += bytes;
      assert.ok(liveBytes <= maxSlots * responseLimit);
      peakBytes = Math.max(peakBytes, liveBytes);
      res.writeHead(status, { ...headers, "content-length": bytes });
      if (state.holdWrite) {
        // Cork the real HTTP socket so the write callback stays pending even
        // when the OS send buffer could absorb this finite response immediately.
        res.socket.cork();
        res.write(body, () => {
          state.wrote = !res.destroyed;
        });
        state.releaseWrite = () => {
          res.socket.uncork();
          res.end();
        };
        events.emit({ url: req.url, event: "write pending" });
      } else {
        res.end(body);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        state.unexpected = error;
        res.destroy();
      }
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });

  function start(url, options) {
    const state = { admissions: 0, mutations: 0, ...options };
    requests.set(url, state);
    const request = get({
      host: "127.0.0.1",
      port: server.address().port,
      path: url,
      agent: false,
    });
    const response = new Promise((resolve) => {
      request.once("error", () => resolve({ aborted: true }));
      request.once("response", (reply) => {
        state.headers = reply.headers;
        state.status = reply.statusCode;
        const chunks = [];
        reply.on("data", (chunk) => chunks.push(chunk));
        if (state.pauseRead) {
          reply.pause();
          state.resume = () => reply.resume();
          events.emit({ url, event: "consumer paused" });
        }
        reply.once("error", () => resolve({ aborted: true }));
        reply.once("end", () =>
          resolve({ body: Buffer.concat(chunks).toString() }),
        );
      });
    });
    return { state, request, response };
  }

  for (const version of [legacy, modern]) {
    for (const [outcome, status] of [
      ["ok", 200],
      ["missing", 401],
      ["invalid", 401],
      ["insufficient", 403],
      ["unavailable", 503],
      ["technical", 500],
      ["operationUnavailable", version === legacy ? 200 : 503],
    ]) {
      const url = `/${version}/${outcome}`;
      const call = start(url, { version, outcome, admissionDelay: 40 });
      assert.deepEqual(await events.next(), { url, event: "admitting" });
      assert.equal(call.state.status, undefined);
      const response = await call.response;
      assert.deepEqual(await events.next(), { url, event: "released" });
      assert.equal(call.state.status, status);
      assert.equal(call.state.finalStatus, status);
      assert.equal(call.state.finished, true);
      assert.equal(call.state.admissions, 1);
      assert.equal(call.state.mutations, Number(outcome === "ok"));
      assert.equal(readPacket(response.body).id, 254);
      const challenge = call.state.headers["www-authenticate"];
      if ([401, 403].includes(status)) {
        assert.match(
          challenge,
          /^Bearer resource_metadata="https:\/\/spike\.example\.test\//,
        );
        assert.equal(
          challenge.includes("invalid_token"),
          outcome === "invalid",
        );
        assert.equal(
          challenge.includes("insufficient_scope"),
          outcome === "insufficient",
        );
      } else {
        assert.equal(challenge, undefined);
      }
      if (status === 200) {
        assert.match(
          call.state.headers["content-type"],
          version === legacy ? /^text\/event-stream/ : /^application\/json/,
        );
        if (outcome === "operationUnavailable")
          assert.equal(readPacket(response.body).result.isError, true);
      }
      console.log(
        `COMMIT ${version} ${outcome} HTTP=${status} admission=1 mutations=${call.state.mutations}`,
      );
    }
  }

  const held = [];
  const pending = start("/precommit-timeout", {
    version: legacy,
    outcome: "ok",
    admissionDelay: 2000,
    budget: 120,
  });
  assert.deepEqual(await events.next(), {
    url: "/precommit-timeout",
    event: "admitting",
  });
  await pending.response;
  assert.deepEqual(await events.next(), {
    url: "/precommit-timeout",
    event: "released",
  });
  assert.equal(pending.state.status, 503);
  assert.equal(pending.state.headers["www-authenticate"], undefined);
  assert.equal(pending.state.mutations, 0);

  for (let index = 0; index < maxSlots; index++) {
    const url = `/held-${index}`;
    const resource = index >= 3;
    const call = start(url, {
      version: modern,
      outcome: "ok",
      holdWrite: true,
      resource,
      pauseRead: index === 0,
      budget: index === 1 ? 1700 : 5000,
    });
    held.push(call);
    if (!resource)
      assert.deepEqual(await events.next(), { url, event: "admitting" });
    assert.deepEqual(await events.next(), { url, event: "write pending" });
  }
  assert.equal(live, maxSlots);
  assert.ok(liveBytes > 3 * responseLimit);
  assert.equal(
    held.every(({ state }) => !state.finished && !state.wrote),
    true,
  );
  const excess = start("/excess", { version: modern, outcome: "ok" });
  await excess.response;
  assert.equal(excess.state.status, 503);
  assert.equal(excess.state.admissions, 0);
  held[0].state.releaseWrite();
  const firstEvents = [await events.next(), await events.next()];
  assert.deepEqual(
    new Set(firstEvents.map(({ event }) => event)),
    new Set(["released", "consumer paused"]),
  );
  assert.equal(held[0].state.finished, true);
  held[0].state.resume();
  assert.equal(readPacket((await held[0].response).body).id, 254);
  held[2].request.destroy(new Error("Synthetic client disconnected"));
  assert.deepEqual(await held[2].response, { aborted: true });
  assert.deepEqual(await events.next(), { url: "/held-2", event: "released" });
  assert.equal(held[2].state.finished, undefined);
  assert.deepEqual(await held[1].response, { aborted: true });
  assert.deepEqual(await events.next(), { url: "/held-1", event: "released" });
  assert.equal(held[1].state.timedOut, true);
  assert.equal(held[1].state.finished, undefined);
  for (let index = 3; index < held.length; index++) {
    held[index].state.releaseWrite();
    assert.equal(readPacket((await held[index].response).body).id, 254);
    assert.deepEqual(await events.next(), {
      url: `/held-${index}`,
      event: "released",
    });
  }
  assert.equal(
    held.every(
      ({ state }) =>
        state.admissions === Number(!state.resource) &&
        state.mutations === Number(!state.resource),
    ),
    true,
  );
  assert.equal(live, 0);
  assert.equal(liveBytes, 0);
  assert.equal(peakSlots, maxSlots);
  assert.ok([...requests.values()].every(({ unexpected }) => !unexpected));
  console.log(
    `LIFECYCLE slots=${peakSlots} peakRetainedBytes=${peakBytes} excessAdmission=0 preCommitDeadline503=1 deadlineAbort=1 clientAbort=1 pausedConsumer=1 live=0 retainedBytes=0 noRepeatedAdmissionOrMutation=true`,
  );
});
