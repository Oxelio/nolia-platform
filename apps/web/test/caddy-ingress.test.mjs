import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { request } from "node:https";
import { isAbsolute } from "node:path";
import { argv } from "node:process";
import { test } from "node:test";
import { connect } from "node:tls";
import { setTimeout as delay } from "node:timers/promises";

const [, , image, dockerExecutable] = argv;
const network = "web-ingress-test-" + randomBytes(5).toString("hex");
const web = network + "-web";
const started = [];
const authority = "localhost:5173";
const origin = "https://" + authority;
const canary = "SYNTHETIC_INGRESS_CANARY_304";
const discovery = "/.well-known/oauth-authorization-server";
const metadata = "/.well-known/oauth-protected-resource/mcp";
const mockSource = String.raw`
const {createServer} = require("node:http");
const runtime = process.argv[1];
let attempts = 0;
const handlers = {
  api: [3000, /^\/(api\/health|v1\/iam\/me|docs(\/json)?)$/],
  oauth: [3001, /^\/(auth(\/[a-zA-Z0-9_-]+)?|token|\.well-known\/oauth-authorization-server|oauth\/consent\/[a-zA-Z0-9_-]+\/decision)$/],
  "mcp-gateway": [3002, /^\/(mcp|\.well-known\/oauth-protected-resource\/mcp)$/]
};
const [port, routes] = handlers[runtime];
createServer((req, res) => {
  const url = new URL(req.url, "http://fixture");
  const h = req.headers;
  const trusted = h.host === "localhost:5173" &&
    h["x-forwarded-host"] === h.host && h["x-forwarded-proto"] === "https" &&
    h["x-forwarded-for"] && h["x-forwarded-for"] !== "192.0.2.1" &&
    !h.forwarded && !h["x-real-ip"] && !h["x-forwarded-extra"];
  const expectedCookie = runtime === "mcp-gateway" ? !h.cookie : Boolean(h.cookie);
  if (!trusted || !expectedCookie) { res.writeHead(412).end(); return; }
  if (!routes.test(url.pathname)) { res.writeHead(404).end(); return; }
  let bytes = 0;
  req.on("data", chunk => { bytes += chunk.length; });
  req.on("end", () => {
    if (url.searchParams.get("fixture") === "disconnect") {
      attempts++;
      res.destroy();
      return;
    }
    res.setHeader("x-fixture-attempts", String(attempts));
    res.setHeader("x-fixture-bytes", String(bytes));
    res.setHeader("x-fixture-service", runtime);
    res.setHeader("x-fixture-private", "${canary}");
    res.writeHead(url.pathname === "/v1/iam/me" ? 401 : 204).end();
  });
}).listen(port, "0.0.0.0");
`;

function docker(args, input) {
  return execFileSync(dockerExecutable, args, {
    encoding: "utf8",
    input,
    stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
    timeout: 45_000,
  }).trim();
}

function startMock(runtime, suffix = "") {
  const name = `${network}-${runtime}${suffix}`;
  started.push(name);
  docker([
    "run",
    "-d",
    "--name",
    name,
    "--network",
    network,
    "--network-alias",
    runtime,
    "node:26.8.1-alpine3.24",
    "node",
    "-e",
    mockSource,
    runtime,
  ]);
  return name;
}

async function eventually(operation, predicate, label, attempts = 30) {
  const result = await Promise.resolve()
    .then(operation)
    .catch(() => undefined);
  if (predicate(result)) {
    return result;
  }
  if (attempts === 1) {
    throw new Error(label);
  }
  await delay(250);
  return eventually(operation, predicate, label, attempts - 1);
}

const ordinaryHeaders = [
  "Host",
  authority,
  "Cookie",
  `session=${canary}`,
  "Forwarded",
  `host=${canary}`,
  "X-Forwarded-For",
  "192.0.2.1",
  "X-Forwarded-Host",
  canary,
  "X-Forwarded-Proto",
  "http",
  "X-Forwarded-Extra",
  canary,
  "X-Real-IP",
  "192.0.2.1",
  "Referer",
  `https://fixture.invalid/${canary}`,
];

test("Caddy routes, bounds and logs HTTPS requests on the built Web image", async () => {
  assert.ok(image, "Pass the built Web image as the first argument");
  assert.ok(
    dockerExecutable && isAbsolute(dockerExecutable),
    "Pass the absolute Docker executable path as the second argument",
  );

  try {
    const validation = spawnSync(
      dockerExecutable,
      [
        "run",
        "--rm",
        "--network",
        "none",
        image,
        "caddy",
        "validate",
        "--config",
        "/etc/caddy/Caddyfile",
        "--adapter",
        "caddyfile",
      ],
      { encoding: "utf8", timeout: 45_000 },
    );
    assert.equal(validation.status, 0, validation.stderr);
    assert.match(validation.stdout, /Valid configuration/u);
    assert.ok(!(validation.stdout + validation.stderr).includes(canary));
    docker(["network", "create", network]);
    started.push(web);
    docker([
      "run",
      "-d",
      "--name",
      web,
      "--network",
      network,
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges:true",
      "--sysctl",
      "net.ipv4.ip_unprivileged_port_start=443",
      "--publish",
      "127.0.0.1::443",
      "-e",
      "NOLIA_LOCAL_SWAGGER=true",
      image,
    ]);
    const port = Number(docker(["port", web, "443/tcp"]).split(":").at(-1));
    const ca = await eventually(
      () =>
        docker([
          "exec",
          web,
          "cat",
          "/data/caddy/pki/authorities/local/root.crt",
        ]),
      (value) => value?.startsWith("-----BEGIN CERTIFICATE-----"),
      "Web fixture did not generate its trust root",
    );
    assert.notEqual(docker(["exec", web, "id", "-u"]), "0");

    function get(
      path,
      { method = "GET", headers = [], body, chunked = false } = {},
    ) {
      return new Promise((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            servername: "localhost",
            port,
            ca,
            path,
            method,
            agent: false,
            headers: [
              ...ordinaryHeaders,
              ...headers,
              ...(body && !chunked
                ? ["Content-Length", String(Buffer.byteLength(body))]
                : []),
            ],
            timeout: 8_000,
          },
          (res) => {
            res.resume();
            res.on("end", () =>
              resolve({ status: res.statusCode, headers: res.headers }),
            );
            res.on("error", reject);
          },
        );
        req.on("timeout", () =>
          req.destroy(new Error("Web request timed out")),
        );
        req.on("error", reject);
        if (chunked) req.write(body);
        req.end(chunked ? undefined : body);
      });
    }

    async function check(path, status, options) {
      const result = await get(path, options);
      assert.equal(result.status, status, path);
      return result;
    }

    const duplicate = [
      "Authorization",
      `Bearer ${canary}`,
      "authorization",
      "Bearer other",
    ];
    const malformed = ["Authorization", canary];
    const duplicateH2 = [
      "Authorization: fixture-first",
      "Authorization: fixture-second",
    ];
    const spaPaths = [
      "/",
      "/verify?token=" + canary,
      "/recovery?token=" + canary,
      "/cancel-deletion?token=" + canary,
      "/unknown/" + canary,
      "/assets/missing-" + canary + ".js",
    ];
    await Promise.all(spaPaths.map((path) => check(path, 200)));
    await Promise.all(
      ["/api/health", discovery, "/mcp", metadata].map((path) =>
        check(path, 502),
      ),
    );
    await check("/mcp", 400, { headers: duplicate });
    await check(metadata, 400, { headers: duplicate });
    await check(metadata, 502, { headers: malformed });
    assert.equal(h2(metadata, duplicateH2), "2 400");
    await check("*", 200, { method: "OPTIONS", headers: duplicate });
    const api = startMock("api");
    const oauth = startMock("oauth");
    const gateway = startMock("mcp-gateway");
    const routes = [
      ["/api/health", "api"],
      ["/docs/json", "api"],
      [discovery, "oauth"],
      ["/auth", "oauth"],
      ["/auth/fixture", "oauth"],
      ["/token", "oauth"],
      ["/oauth/consent/fixture/decision", "oauth"],
      ["/mcp", "mcp-gateway"],
      [metadata, "mcp-gateway"],
    ];
    await Promise.all(
      routes.map(async ([path, runtime]) => {
        const result = await eventually(
          () => get(path),
          (value) => value?.status === 204,
          "Upstream did not serve " + path,
        );
        assert.equal(result.headers["x-fixture-service"], runtime);
      }),
    );
    const consent = await check("/oauth/consent/" + canary, 200);
    assert.equal(consent.headers["cache-control"], "no-store");
    assert.equal(consent.headers["referrer-policy"], "no-referrer");
    const unmappedPaths = [
      "/mcp/anything",
      "/MCP",
      "/consume",
      "/protocol",
      "/token/elsewhere",
    ];
    await Promise.all(
      unmappedPaths.map(async (path) => {
        const result = await check(path, 200);
        assert.equal(result.headers["x-fixture-service"], undefined);
      }),
    );
    await check("/v1/iam/me?ref=" + canary, 401);
    await check("/api/health?token=" + canary, 204, {
      method: "POST",
      body: "password=" + canary,
    });
    await check("/auth?state=" + canary, 204);
    await check("/token", 204, { method: "POST", body: "code=" + canary });
    await check(`/oauth/consent/${canary}/decision`, 204, {
      method: "POST",
      body: "consent=" + canary,
    });
    await check("/api/unknown/" + canary, 404);
    await check("/mcp", 204, { headers: malformed });
    await check("/mcp", 400, { headers: duplicate });
    await check(metadata, 204, { headers: malformed });
    await check(metadata, 400, { headers: duplicate });
    await check("/mcp", 400, { headers: ["Connection", "X-Fixture-Trailer"] });
    function h2(path, headers) {
      return docker(
        [
          "run",
          "--rm",
          "-i",
          "--network",
          network,
          "--entrypoint",
          "sh",
          image,
          "-c",
          'cat >/tmp/root.pem && exec curl --silent --show-error --max-time 8 --cacert /tmp/root.pem "$@"',
          "sh",
          "--http2",
          "--connect-to",
          `${authority}:${web}:443`,
          ...headers.flatMap((header) => ["-H", header]),
          "--output",
          "/dev/null",
          "--write-out",
          "%{http_version} %{http_code}",
          origin + path,
        ],
        ca,
      );
    }
    for (const path of ["/mcp", metadata, "/auth", "/api/health"]) {
      assert.equal(
        h2(path, [`Cookie: session=${canary}`, "Cookie: language=en"]),
        "2 204",
      );
    }
    assert.equal(h2("/mcp", duplicateH2), "2 400");
    assert.equal(h2(metadata, duplicateH2), "2 400");
    assert.equal(h2(metadata, ["Authorization: " + canary]), "2 204");

    const max = 32 * 1024;
    await Promise.all(
      [false, true].map(async (chunked) => {
        const response = await check("/mcp", 204, {
          method: "POST",
          body: " ".repeat(max),
          chunked,
        });
        assert.equal(response.headers["x-fixture-bytes"], String(max));
      }),
    );
    await check("/mcp", 413, { method: "POST", body: " ".repeat(max + 1) });
    await check("/token", 413, {
      method: "POST",
      body: " ".repeat(56 * 1024 + 1),
    });
    await check("/api/health", 413, {
      method: "POST",
      body: " ".repeat(1024 ** 2 + 1),
    });
    await check("/mcp?fixture=disconnect", 502, {
      method: "POST",
      body: "{}",
      headers: ["Idempotency-Key", canary],
    });
    assert.equal((await check("/mcp", 204)).headers["x-fixture-attempts"], "1");

    const pendingUpload = connect({
      host: "127.0.0.1",
      port,
      servername: "localhost",
      ca,
    });
    try {
      let response = "";
      const finished = new Promise((resolve, reject) => {
        pendingUpload.on("data", (chunk) => {
          response += chunk.toString();
        });
        pendingUpload.once("close", () => resolve(response));
        pendingUpload.once("error", reject);
        pendingUpload.setTimeout(14_000, () =>
          pendingUpload.destroy(
            new Error("Incomplete upload exceeded the Web deadline"),
          ),
        );
        pendingUpload.once("secureConnect", () => {
          pendingUpload.write(
            `POST /mcp HTTP/1.1\r\nHost: ${authority}\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{`,
          );
        });
      });
      const [, result] = await Promise.all([check("/", 200), finished]);
      assert.ok(!result || /^HTTP\/1\.1 [45]\d\d\b/u.test(result), result);
    } finally {
      pendingUpload.destroy();
    }

    async function replaceMock(original, runtime, path) {
      docker(["stop", "-t", "1", original]);
      await check(path, 502);
      await check("/", 200);
      startMock(runtime, "-replacement");
      docker(["rm", original]);
      await eventually(
        () => get(path),
        (value) => value?.status === 204,
        runtime + " DNS replacement failed",
      );
    }
    await replaceMock(api, "api", "/api/health");
    await replaceMock(oauth, "oauth", discovery);
    await replaceMock(gateway, "mcp-gateway", metadata);

    await new Promise((resolve, reject) => {
      const socket = connect({
        host: "127.0.0.1",
        port,
        servername: "localhost",
        ca,
      });
      socket.once("secureConnect", () => {
        socket.end(
          `GET /verify?token=${canary} HTTP/1.1\r\nHost: ${authority}\r\nMalformed Field\r\n\r\n`,
        );
      });
      socket.resume();
      socket.on("end", resolve);
      socket.on("error", reject);
      socket.setTimeout(3000, () =>
        socket.destroy(new Error("Parser check timed out")),
      );
    });

    const logs = spawnSync(dockerExecutable, ["logs", web], {
      encoding: "utf8",
      timeout: 8000,
    });
    assert.equal(logs.status, 0, "Docker log collector is unavailable");
    assert.ok(!(logs.stdout + logs.stderr).includes(canary));
    for (const line of logs.stderr.split("\n").filter(Boolean)) {
      assert.match(
        JSON.parse(line).logger,
        /^tls\.(?:cache\.maintenance|obtain)(?:\.|$)/u,
      );
    }
    const records = logs.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.ok(records.length >= routes.length);
    for (const record of records) {
      assert.deepEqual(
        new Set(Object.keys(record)),
        new Set([
          "duration",
          "group",
          "level",
          "logger",
          "method",
          "request_id",
          "status",
          "ts",
        ]),
      );
      assert.equal(record.logger, "http.log.access.ingress");
      assert.ok(
        ["api", "oauth", "mcp", "docs", "consent", "web"].includes(
          record.group,
        ),
      );
      assert.ok(
        [
          "GET",
          "HEAD",
          "POST",
          "PUT",
          "PATCH",
          "DELETE",
          "OPTIONS",
          "OTHER",
        ].includes(record.method),
      );
      assert.match(record.request_id, /^[0-9a-f-]{36}$/u);
      assert.ok(Number.isInteger(record.status) && record.duration >= 0);
    }
    for (const outcome of [200, 204, 400, 401, 404, 413, 502]) {
      assert.ok(
        records.some(({ status }) => status === outcome),
        "Missing log status " + outcome,
      );
    }
    assert.ok(
      records.some(({ group, status }) => group === "api" && status === 401),
    );
    assert.ok(
      records.some(({ group, status }) => group === "oauth" && status === 502),
    );
  } finally {
    for (const container of started.reverse()) {
      try {
        docker(["rm", "-f", "-v", container]);
      } catch {
        /* Already removed. */
      }
    }
    try {
      docker(["network", "rm", network]);
    } catch {
      /* Creation may have failed. */
    }
  }
});
