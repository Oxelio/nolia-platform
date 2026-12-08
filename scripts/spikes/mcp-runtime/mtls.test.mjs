import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:https";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { checkServerIdentity } from "node:tls";
import { credentials, gateway } from "./boundary.mjs";
import {
  legacy,
  modern,
  sdkReceipt,
  toolMessage,
  wireRequest,
} from "./profile.mjs";

async function certificateFixture(directory, openssl) {
  const run = (...args) =>
    execFileSync(openssl, args, { cwd: directory, stdio: "pipe" });
  run(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=Work 254 Disposable Test CA",
    "-keyout",
    "ca.key",
    "-out",
    "ca.crt",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  );
  await writeFile(
    join(directory, "server.ext"),
    "extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n",
  );
  await writeFile(
    join(directory, "client.ext"),
    "extendedKeyUsage=clientAuth\n",
  );
  const issue = async (name, role) => {
    run(
      "req",
      "-new",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-subj",
      `/CN=${name}`,
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.csr`,
    );
    run(
      "x509",
      "-req",
      "-in",
      `${name}.csr`,
      "-CA",
      "ca.crt",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-out",
      `${name}.crt`,
      "-days",
      "1",
      "-extfile",
      `${role}.ext`,
    );
    return {
      key: await readFile(join(directory, `${name}.key`)),
      cert: await readFile(join(directory, `${name}.crt`)),
    };
  };
  return {
    ca: await readFile(join(directory, "ca.crt")),
    host: await issue("synthetic-worker", "server"),
    gateway: await issue("synthetic-gateway", "client"),
    unrelated: await issue("synthetic-unrelated", "client"),
  };
}

async function boundedIncoming(stream, maxBytes) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error("Overlong private message");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function exchangeFactory(
  port,
  ca,
  tlsIdentity,
  serverName = "synthetic-worker",
) {
  return (input, signal) =>
    new Promise((resolve, reject) => {
      const payload = JSON.stringify(input);
      const req = request(
        {
          protocol: "https:",
          hostname: "127.0.0.1",
          port,
          method: "POST",
          path: "/receipt",
          ca,
          ...tlsIdentity,
          agent: false,
          signal,
          timeout: 1_500,
          minVersion: "TLSv1.3",
          checkServerIdentity(host, certificate) {
            return (
              checkServerIdentity(host, certificate) ??
              (certificate.subject.CN === serverName
                ? undefined
                : new Error("Wrong protocol peer role"))
            );
          },
          headers: {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(payload),
          },
        },
        (res) => {
          if (res.statusCode === 200)
            void boundedIncoming(res, 128).then(resolve, reject);
          else {
            res.resume();
            reject(new Error(`Private response ${res.statusCode}`));
          }
        },
      );
      req.once("error", reject);
      req.once("timeout", () =>
        req.destroy(new Error("Private exchange deadline")),
      );
      req.end(payload);
    });
}

const openssl = process.env.MCP_SPIKE_OPENSSL;
test(
  "F2 | loopback TLS authenticates the expected peer roles in a Gateway-initiated exchange",
  {
    skip: openssl ? false : "Set MCP_SPIKE_OPENSSL to an OpenSSL executable",
    timeout: 15_000,
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "mcp-254-"));
    let server;
    let service;
    try {
      const fixture = await certificateFixture(dir, openssl);
      const received = [];
      let effects = 0;
      server = createServer(
        {
          ...fixture.host,
          ca: fixture.ca,
          requestCert: true,
          rejectUnauthorized: true,
          minVersion: "TLSv1.3",
        },
        async (req, res) => {
          if (
            req.socket.getPeerCertificate().subject?.CN !== "synthetic-gateway"
          ) {
            res.writeHead(403).end();
            return;
          }
          if (req.method !== "POST" || req.url !== "/receipt") {
            res.writeHead(404).end();
            return;
          }
          try {
            const input = await boundedIncoming(req, 512);
            received.push(input);
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(await sdkReceipt(input)));
          } catch {
            res.writeHead(400).end();
          }
        },
      );
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const { port } = server.address();
      const exchange = exchangeFactory(port, fixture.ca, fixture.gateway);
      service = gateway({
        exchange,
        execute: async () => {
          effects++;
          return { content: [{ type: "text", text: "Confirmed" }] };
        },
      });
      for (const version of [legacy, modern]) {
        const message = toolMessage("get_my_account", {}, version);
        const response = await service.fetch(
          wireRequest(message, version, {
            authorization: `Bearer ${credentials.alice}`,
          }),
        );
        assert.equal(response.status, 200);
        await response.text();
      }
      const input = {
        reference: "4".repeat(64),
        version: modern,
        name: "get_my_account",
        args: {},
      };
      const signal = AbortSignal.timeout(3_000);
      await assert.rejects(
        exchangeFactory(port, fixture.ca)(input, signal),
        /certificate|socket/i,
      );
      await assert.rejects(
        exchangeFactory(port, fixture.ca, fixture.unrelated)(input, signal),
        /Private response 403/,
      );
      await assert.rejects(
        exchangeFactory(
          port,
          fixture.ca,
          fixture.gateway,
          "wrong-worker",
        )(input, signal),
        /Wrong protocol peer role/,
      );
      assert.equal(received.length, 2);
      assert.equal(effects, 2);
      assert.equal(JSON.stringify(received).includes(credentials.alice), false);
      t.diagnostic(
        "TLS 1.3; positive legacy/modern exchanges; unauthenticated, unrelated client and wrong server role denied",
      );
    } finally {
      await service?.close();
      if (server?.listening)
        await new Promise((resolve) => server.close(resolve));
      if (
        dirname(resolve(dir)) !== resolve(tmpdir()) ||
        !basename(dir).startsWith("mcp-254-")
      ) {
        throw new Error("Unexpected temporary fixture directory");
      }
      await rm(dir, { recursive: true, force: true });
    }
  },
);
