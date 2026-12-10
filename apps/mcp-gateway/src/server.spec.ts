import { execFile, spawnSync } from "node:child_process";
import {
  mkdtemp,
  readdir,
  readFile,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  request,
  type ServerResponse,
} from "node:http";
import {
  createServer as createTlsServer,
  request as tlsRequest,
  type RequestOptions,
} from "node:https";
import type { Server as NetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  consumePath,
  finiteResponseLimit,
  outcomeLimit,
  protocolPath,
  type ProtocolRequest,
  protocolRequest,
} from "@architecture/mcp-execution-contract";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { GatewayConfig } from "./config.js";
import type { Execute } from "./execution.js";
import { startGateway } from "./server.js";
import { listen, loadIdentity } from "./transport.js";

const openssl = process.env["MCP_WORKLOAD_OPENSSL"] ?? "openssl";
const opensslAvailable =
  spawnSync(openssl, ["version"], {
    stdio: "ignore",
    windowsHide: true,
  }).status === 0;
const loopback = "127.0.0.1";
const issuer = "https://nolia.test";
const gatewayIdentity = "gateway.test";
const protocolIdentity = "mcp.test";
const otherIdentity = "other-mcp.test";
const identities = [gatewayIdentity, protocolIdentity, otherIdentity] as const;
type Identity = (typeof identities)[number];
const exec = promisify(execFile);
const authorization = "fixture-only-access-token";
const account = { identifier: "fixture-user", creationDate: "2026-12-10" };
const accountCall = {
  jsonrpc: "2.0",
  id: 254,
  method: "tools/call",
  params: { name: "get_my_account" },
};
const publicPing = { jsonrpc: "2.0", id: 255, method: "ping" };

function close(server: NetServer) {
  return new Promise<void>((complete) => server.close(() => complete()));
}

async function boundPort(server: NetServer, port = 0) {
  await listen(server, { address: loopback, port });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing test listener");
  }
  return address.port;
}

async function temporaryPorts() {
  const publicReservation = createServer();
  const privateReservation = createServer();
  try {
    return {
      publicPort: await boundPort(publicReservation),
      privatePort: await boundPort(privateReservation),
    };
  } finally {
    await Promise.all([close(publicReservation), close(privateReservation)]);
  }
}

async function readBody(message: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of message as AsyncIterable<Buffer>) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function send(
  requester: typeof request | typeof tlsRequest,
  options: RequestOptions,
  body?: string,
) {
  return new Promise<{
    status: number | undefined;
    headers: IncomingMessage["headers"];
    body: string;
  }>((resolve, reject) => {
    const outgoing = requester(
      { agent: false, signal: AbortSignal.timeout(7000), ...options },
      (response) => {
        void readBody(response).then(
          (body) =>
            resolve({
              status: response.statusCode,
              headers: response.headers,
              body,
            }),
          reject,
        );
      },
    );
    outgoing.once("error", reject);
    outgoing.end(body);
  });
}

function asJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

type Respond = (
  payload: ProtocolRequest,
  response: ServerResponse,
) => void | Promise<void>;

describe.runIf(opensslAvailable)("MCP gateway listeners", () => {
  let directory: string;
  const credentials = new Map<
    Identity,
    Awaited<ReturnType<typeof loadIdentity>>
  >();
  const cleanup: (() => Promise<void>)[] = [];

  function files(name: Identity) {
    return {
      caFile: join(directory, "ca.crt"),
      certFile: join(directory, name + ".crt"),
      keyFile: join(directory, name + ".key"),
    };
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "nolia-mcp-gateway-tests-"));
    const run = (...args: string[]) =>
      exec(openssl, args, { cwd: directory, windowsHide: true, timeout: 5000 });
    const p256 = [
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
    ];
    await run(
      "req",
      "-new",
      "-x509",
      ...p256,
      "-days",
      "2",
      "-subj",
      "/CN=Temporary gateway test CA",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-keyout",
      "ca.key",
      "-out",
      "ca.crt",
    );
    for (const [index, identity] of identities.entries()) {
      await run(
        "req",
        "-new",
        ...p256,
        "-subj",
        "/CN=unused",
        "-keyout",
        identity + ".key",
        "-out",
        identity + ".csr",
      );
      await writeFile(
        join(directory, identity + ".ext"),
        [
          `subjectAltName=DNS:${identity}`,
          "basicConstraints=critical,CA:FALSE",
          "keyUsage=critical,digitalSignature",
          "extendedKeyUsage=clientAuth,serverAuth",
        ].join("\n"),
      );
      await run(
        "x509",
        "-req",
        "-CA",
        "ca.crt",
        "-CAkey",
        "ca.key",
        "-in",
        identity + ".csr",
        "-out",
        identity + ".crt",
        "-extfile",
        identity + ".ext",
        "-days",
        "2",
        "-set_serial",
        String(index + 1),
      );
      const { caFile, certFile, keyFile } = files(identity);
      credentials.set(identity, {
        ca: await readFile(caFile),
        cert: await readFile(certFile),
        key: await readFile(keyFile),
        minVersion: "TLSv1.3",
        rejectUnauthorized: true,
      });
    }
  });

  afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((dispose) => dispose()));
  });

  afterAll(async () => {
    if (directory) {
      for (const file of await readdir(directory)) {
        await unlink(join(directory, file));
      }
      await rmdir(directory);
    }
  });

  it.each([
    {
      profile: "long-validity",
      days: "91",
      ca: false,
      usages: "clientAuth,serverAuth",
    },
    { profile: "single-usage", days: "2", ca: false, usages: "serverAuth" },
    {
      profile: "ca-leaf",
      days: "2",
      ca: true,
      usages: "clientAuth,serverAuth",
    },
    {
      profile: "wrong-curve",
      days: "2",
      ca: false,
      usages: "clientAuth,serverAuth",
    },
  ])(
    "rejects a trusted certificate with $profile",
    async ({ profile, days, ca, usages }) => {
      const run = (...args: string[]) =>
        exec(openssl, args, {
          cwd: directory,
          windowsHide: true,
          timeout: 5000,
        });
      const valid = files(gatewayIdentity);
      const keyFile =
        profile === "wrong-curve"
          ? join(directory, profile + ".key")
          : valid.keyFile;
      const requestFile =
        profile === "wrong-curve" ? profile + ".csr" : gatewayIdentity + ".csr";
      if (profile === "wrong-curve") {
        await run(
          "req",
          "-new",
          "-newkey",
          "ec",
          "-pkeyopt",
          "ec_paramgen_curve:secp384r1",
          "-nodes",
          "-subj",
          "/CN=unused",
          "-keyout",
          keyFile,
          "-out",
          requestFile,
        );
      }
      const certFile = join(directory, profile + ".crt");
      const extensions = join(directory, profile + ".ext");
      await writeFile(
        extensions,
        [
          `subjectAltName=DNS:${gatewayIdentity}`,
          `basicConstraints=critical,CA:${ca ? "TRUE" : "FALSE"}`,
          `extendedKeyUsage=${usages}`,
        ].join("\n"),
      );
      await run(
        "x509",
        "-req",
        "-CA",
        "ca.crt",
        "-CAkey",
        "ca.key",
        "-in",
        requestFile,
        "-out",
        certFile,
        "-extfile",
        extensions,
        "-days",
        days,
        "-set_serial",
        "100",
      );
      await expect(
        loadIdentity({ caFile: valid.caFile, certFile, keyFile }),
      ).rejects.toThrow("Invalid MCP Gateway workload certificate");
    },
  );

  it("rejects a mismatched key and a non-CA certificate appended to the trust anchors", async () => {
    const valid = files(gatewayIdentity);
    const peer = files(protocolIdentity);
    await expect(
      loadIdentity({ ...valid, keyFile: peer.keyFile }),
    ).rejects.toThrow("Invalid MCP Gateway workload certificate");
    const caFile = join(directory, "invalid-trust-bundle.crt");
    await writeFile(
      caFile,
      Buffer.concat([
        await readFile(valid.caFile),
        await readFile(peer.certFile),
      ]),
    );
    await expect(loadIdentity({ ...valid, caFile })).rejects.toThrow(
      "Invalid MCP Gateway workload certificate",
    );
  });

  async function setup(
    respond: Respond,
    execute: Execute,
    certificate: Identity = protocolIdentity,
  ) {
    const peer = createTlsServer(
      { ...credentials.get(certificate), requestCert: true },
      (req, res) => {
        void (async () => {
          expect(req.method).toBe("POST");
          expect(req.url).toBe(protocolPath);
          const payload = protocolRequest.parse(
            JSON.parse(await readBody(req)),
          );
          await respond(payload, res);
        })().catch((error: unknown) =>
          res.destroy(error instanceof Error ? error : undefined),
        );
      },
    );
    cleanup.push(() => close(peer));
    const peerPort = await boundPort(peer);
    const { publicPort, privatePort } = await temporaryPorts();
    const config: GatewayConfig = {
      issuer,
      host: new URL(issuer).host,
      resourceUri: issuer + "/mcp",
      trustedProxyAddress: loopback,
      publicListen: { address: loopback, port: publicPort },
      privateListen: { address: loopback, port: privatePort },
      tls: files(gatewayIdentity),
      peer: {
        identity: protocolIdentity,
        endpoint: new URL(`https://${loopback}:${peerPort}${protocolPath}`),
      },
      database: {
        host: "unused",
        port: 5432,
        database: "unused",
        user: "unused",
        password: "unused",
      },
      tokenKeys: [Buffer.alloc(32)],
      isTrustedProxy: (address) => address === loopback,
    };
    const gateway = await startGateway(
      config,
      await loadIdentity(config.tls),
      execute,
    );
    cleanup.push(() => gateway.close());

    return {
      post(payload: unknown, path = "/mcp") {
        const body = JSON.stringify(payload);
        return send(
          request,
          {
            host: loopback,
            port: publicPort,
            path,
            method: "POST",
            headers: {
              host: config.host,
              "x-forwarded-proto": "https",
              accept: "application/json, text/event-stream",
              "content-type": "application/json",
              "content-length": Buffer.byteLength(body),
              authorization: `Bearer ${authorization}`,
            },
          },
          body,
        );
      },
      callback(
        body: string,
        options: {
          identity?: Identity;
          path?: string;
          contentType?: string;
        } = {},
      ) {
        return send(
          tlsRequest,
          {
            ...credentials.get(options.identity ?? protocolIdentity),
            host: loopback,
            port: privatePort,
            servername: gatewayIdentity,
            path: options.path ?? consumePath,
            method: "POST",
            headers: {
              "content-type": options.contentType ?? "application/json",
              "content-length": Buffer.byteLength(body),
            },
          },
          body,
        );
      },
      health(path: string) {
        return send(request, { host: loopback, port: publicPort, path });
      },
      close: () => gateway.close(),
    };
  }

  it("binds protected intent once across both live TLS hops", async () => {
    const execute = vi
      .fn<Execute>()
      .mockResolvedValue({ kind: "ok", data: account });
    const verified = Promise.withResolvers<string>();
    const respond = vi.fn<Respond>(async (payload, response) => {
      try {
        const { reference } = payload;
        if (!reference) {
          throw new Error("Expected a protected invocation");
        }
        expect(payload.message).toMatchObject(accountCall);
        expect(JSON.stringify(payload)).not.toContain(authorization);
        expect(payload.remainingMs).toBeGreaterThan(0);
        const body = JSON.stringify({ reference });
        await expect(
          host.callback(body, { identity: otherIdentity }),
        ).rejects.toThrow();
        await expect(
          host.callback(body, { path: "/ready" }),
        ).resolves.toMatchObject({ status: 404 });
        await expect(
          host.callback(body, { contentType: "text/plain" }),
        ).resolves.toMatchObject({ status: 400 });
        await expect(
          host.callback(JSON.stringify({ reference, extra: true })),
        ).resolves.toMatchObject({ status: 400 });
        await expect(host.callback(" ".repeat(257))).resolves.toMatchObject({
          status: 400,
        });
        await expect(
          host.callback(JSON.stringify({ reference: "a".repeat(64) })),
        ).resolves.toMatchObject({ status: 409 });
        expect(execute).not.toHaveBeenCalled();
        const accepted = await host.callback(body);
        expect(accepted.status).toBe(200);
        expect(JSON.parse(accepted.body)).toEqual({
          kind: "ok",
          data: account,
        });
        await expect(host.callback(body)).resolves.toMatchObject({
          status: 409,
        });
        asJson(response, 200, { jsonrpc: "2.0", id: 254, result: account });
        verified.resolve(body);
      } catch (error) {
        verified.reject(error);
        throw error;
      }
    });
    const host = await setup(respond, execute);
    const [external, body] = await Promise.all([
      host.post(accountCall),
      verified.promise,
    ]);
    expect(external.status).toBe(200);
    expect(external.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(external.body)).toEqual({
      jsonrpc: "2.0",
      id: 254,
      result: account,
    });
    await expect(host.callback(body)).resolves.toMatchObject({ status: 409 });
    expect(respond).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        intent: { operation: "get_my_account" },
        credential: authorization,
        deadline: expect.any(Number),
        signal: expect.any(AbortSignal),
      }),
    );
    await expect(host.health("/ready")).resolves.toMatchObject({ status: 200 });
    await host.close();
    await expect(host.health("/ready")).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });
    await expect(host.callback(body)).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });
  });

  it("withholds callback results outside the bound operation schema or byte limit", async () => {
    const execute = vi
      .fn<Execute>()
      .mockResolvedValueOnce({ kind: "ok" })
      .mockResolvedValueOnce({
        kind: "ok",
        data: { ...account, identifier: "x".repeat(outcomeLimit) },
      });
    const observed = vi.fn();
    const host = await setup(async ({ reference }, response) => {
      const result = await host.callback(JSON.stringify({ reference }));
      observed(result.status, result.body);
      asJson(response, result.status ?? 503, JSON.parse(result.body));
    }, execute);
    await expect(host.post(accountCall)).resolves.toMatchObject({
      status: 500,
      body: "{}",
    });
    await expect(host.post(accountCall)).resolves.toMatchObject({
      status: 500,
      body: "{}",
    });
    expect(observed.mock.calls).toEqual([
      [500, "{}"],
      [500, "{}"],
    ]);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("admits four simultaneous executions and refuses excess work without retrying", async () => {
    const release = Promise.withResolvers<undefined>();
    const execute = vi.fn<Execute>(async () => {
      await release.promise;
      return { kind: "ok", data: account };
    });
    const respond = vi.fn<Respond>(async ({ reference }, response) => {
      const callback = await host.callback(JSON.stringify({ reference }));
      asJson(response, callback.status ?? 503, JSON.parse(callback.body));
    });
    const host = await setup(respond, execute);
    const pending = Array.from({ length: 4 }, () => host.post(accountCall));
    try {
      await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(4));
      await expect(host.post(accountCall)).resolves.toMatchObject({
        status: 503,
        body: "{}",
      });
      expect(execute).toHaveBeenCalledTimes(4);
      expect(respond).toHaveBeenCalledTimes(5);
    } finally {
      release.resolve(undefined);
      const results = await Promise.all(pending);
      expect(results.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    }
  });

  it("rejects a protocol peer presenting a different SAN under the trusted CA", async () => {
    const respond = vi.fn<Respond>();
    const execute = vi.fn<Execute>();
    const host = await setup(respond, execute, otherIdentity);
    const external = await host.post(accountCall);
    expect(external.status).toBe(503);
    expect(external.headers["www-authenticate"]).toBeUndefined();
    expect(respond).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("relays at the byte ceiling and limits public status and headers", async () => {
    const prefix = '{"result":"';
    const suffix = '"}';
    const finite =
      prefix +
      "x".repeat(finiteResponseLimit - prefix.length - suffix.length) +
      suffix;
    const respond = vi.fn<Respond>((_payload, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(finite),
        "set-cookie": "fixture=discard",
      });
      res.end(finite);
    });
    const execute = vi.fn<Execute>();
    const host = await setup(respond, execute);
    const relayed = await host.post(publicPing);
    expect(relayed.status).toBe(200);
    expect(relayed.body).toBe(finite);
    expect(relayed.headers["set-cookie"]).toBeUndefined();

    respond.mockImplementationOnce((_payload, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write(finite);
      res.end(" ");
    });
    await expect(host.post(publicPing)).resolves.toMatchObject({ status: 503 });
    respond.mockImplementationOnce((_payload, res) => {
      res.writeHead(200, [
        "content-type",
        "application/json",
        "content-type",
        "text/event-stream",
      ]);
      res.end("{}");
    });
    await expect(host.post(publicPing)).resolves.toMatchObject({ status: 503 });
    respond.mockImplementationOnce((_payload, res) => {
      res.writeHead(202, { "content-type": "application/json" });
      res.end("{}");
    });
    await expect(host.post(publicPing)).resolves.toMatchObject({ status: 503 });
    respond.mockImplementationOnce((_payload, res) => {
      res.writeHead(202).end();
    });
    await expect(host.post(publicPing)).resolves.toMatchObject({
      status: 202,
      body: "",
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
