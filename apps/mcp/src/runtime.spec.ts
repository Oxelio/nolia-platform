import { execFile, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdtemp,
  readdir,
  readFile,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createServer, request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { protocolPath } from "@architecture/mcp-execution-contract";
import { expect, it } from "vitest";

import { loadProtocolConfig } from "./config.js";
import { startProtocolRuntime } from "./runtime.js";

const openssl = process.env["MCP_WORKLOAD_OPENSSL"] ?? "openssl";
const opensslAvailable =
  spawnSync(openssl, ["version"], {
    stdio: "ignore",
    windowsHide: true,
  }).status === 0;
const loopback = "127.0.0.1";
const asyncExecFile = promisify(execFile);

it("loads configuration without giving peers control of callback destinations", () => {
  const config = {
    issuer: "https://synthetic-mcp.invalid",
    listen: { address: "0.0.0.0", port: 3004 },
    tls: { caFile: "ca.crt", certFile: "mcp.crt", keyFile: "mcp.key" },
    origins: [
      {
        identity: "gateway.internal",
        endpoint: "https://gateway.internal:3003/consume",
      },
    ],
  };
  const load = (value: unknown) =>
    loadProtocolConfig({ MCP_PROTOCOL_CONFIG: JSON.stringify(value) });
  expect(loadProtocolConfig({})).toBeUndefined();
  expect(load(config)?.origins[0]?.endpoint.href).toBe(
    "https://gateway.internal:3003/consume",
  );
  for (const endpoint of [
    "https://gateway.internal:3003/other",
    "https://user@gateway.internal:3003/consume",
    "https://gateway.internal:3003/consume?destination=external",
    "http://gateway.internal:3003/consume",
  ]) {
    expect(() =>
      load({
        ...config,
        origins: [{ identity: "gateway.internal", endpoint }],
      }),
    ).toThrow("Invalid MCP protocol configuration");
  }
  expect(() =>
    load({ ...config, origins: [...config.origins, ...config.origins] }),
  ).toThrow("Invalid MCP protocol configuration");
});

it.runIf(opensslAvailable)(
  "authenticates the live SAN on both directions and selects the fixed origin endpoint",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "nolia-mcp-protocol-"));
    const gateway = "gateway.internal";
    const wrongGateway = "second-gateway.internal";
    const protocol = "mcp.internal";
    const outsider = "outsider.internal";
    const run = (...args: string[]) =>
      asyncExecFile(openssl, args, {
        cwd: directory,
        windowsHide: true,
        timeout: 5000,
      });
    const files = (name: string) => ({
      caFile: join(directory, "ca.crt"),
      certFile: join(directory, name + ".crt"),
      keyFile: join(directory, name + ".key"),
    });
    const tls = async (name: string) => {
      const { caFile, certFile, keyFile } = files(name);
      return {
        ca: await readFile(caFile),
        cert: await readFile(certFile),
        key: await readFile(keyFile),
        minVersion: "TLSv1.3",
      } as const;
    };
    try {
      await run(
        "req",
        "-new",
        "-x509",
        "-nodes",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-subj",
        "/CN=Temporary MCP test CA",
        "-days",
        "2",
        "-addext",
        "basicConstraints=critical,CA:TRUE",
        "-keyout",
        "ca.key",
        "-out",
        "ca.crt",
      );
      for (const [index, name] of [
        gateway,
        wrongGateway,
        protocol,
        outsider,
      ].entries()) {
        await run(
          "req",
          "-new",
          "-nodes",
          "-newkey",
          "ec",
          "-pkeyopt",
          "ec_paramgen_curve:prime256v1",
          "-subj",
          "/CN=read-from-san",
          "-keyout",
          name + ".key",
          "-out",
          name + ".csr",
        );
        await writeFile(
          join(directory, name + ".ext"),
          [
            `subjectAltName=DNS:${name}`,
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
          name + ".csr",
          "-out",
          name + ".crt",
          "-extfile",
          name + ".ext",
          "-days",
          "2",
          "-set_serial",
          String(index + 1),
        );
      }

      const calls: string[] = [];
      const callbackTls = {
        ...(await tls(gateway)),
        requestCert: true,
        rejectUnauthorized: true,
      };
      const consume = createServer(callbackTls, (req, res) => {
        let body = "";
        req.setEncoding("utf8").on("data", (chunk: string) => {
          body += chunk;
        });
        req.once("end", () => {
          calls.push(`${req.method} ${req.url} ${body}`);
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({
              kind: "ok",
              data: { identifier: "fixture-alpha", creationDate: "2026-11-28" },
            }),
          );
        });
      });
      const wrongConsume = createServer(callbackTls, (_req, res) => {
        calls.push("Unexpected callback to an unverified endpoint");
        res.writeHead(500).end();
      });
      async function listen(server: typeof consume) {
        const listening = once(server, "listening");
        server.listen(0, loopback);
        await listening;
        const address = server.address();
        if (!address || typeof address === "string") {
          throw new Error("Missing synthetic callback port");
        }
        return new URL(`https://${loopback}:${address.port}/consume`);
      }
      try {
        const outbound = await listen(consume);
        // This endpoint deliberately serves the first Gateway certificate.
        const wrongOutbound = await listen(wrongConsume);
        const host = await startProtocolRuntime({
          issuer: "https://synthetic-mcp.invalid",
          listen: { address: loopback, port: 0 },
          tls: files(protocol),
          origins: [
            { identity: gateway, endpoint: outbound },
            { identity: wrongGateway, endpoint: wrongOutbound },
          ],
        });
        try {
          const reference = "1".repeat(64);
          const body = JSON.stringify({
            message: {
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: "get_my_account" },
            },
            headers: {
              accept: "application/json, text/event-stream",
              "content-type": "application/json",
            },
            reference,
            remainingMs: 2000,
          });
          const exchange = async (
            client: string,
            method: string,
            path: string,
          ) => {
            const credentials = await tls(client);
            return new Promise<{ status: number | undefined; text: string }>(
              (resolve, reject) => {
                const req = request(
                  {
                    ...credentials,
                    agent: false,
                    hostname: loopback,
                    port: host.port,
                    servername: protocol,
                    method,
                    path,
                    ...(method === "POST" && {
                      headers: {
                        "content-type": "application/json",
                        "content-length": Buffer.byteLength(body),
                      },
                    }),
                    signal: AbortSignal.timeout(3000),
                  },
                  (res) => {
                    let text = "";
                    res.setEncoding("utf8").on("data", (chunk: string) => {
                      text += chunk;
                    });
                    res.once("end", () =>
                      resolve({ status: res.statusCode, text }),
                    );
                    res.once("error", reject);
                  },
                );
                req.once("error", reject);
                req.end(method === "POST" ? body : undefined);
              },
            );
          };
          expect(await exchange(gateway, "GET", "/ready")).toMatchObject({
            status: 204,
          });
          expect(await exchange(outsider, "POST", protocolPath)).toMatchObject({
            status: 403,
          });
          expect(
            await exchange(wrongGateway, "POST", protocolPath),
          ).toMatchObject({ status: 503 });
          expect(calls).toEqual([]);
          const response = await exchange(gateway, "POST", protocolPath);
          expect(response.status).toBe(200);
          expect(response.text).toContain("fixture-alpha");
          expect(calls).toEqual([
            `POST /consume ${JSON.stringify({ reference })}`,
          ]);
        } finally {
          await host.close();
        }
      } finally {
        await Promise.all(
          [consume, wrongConsume].map(
            (server) =>
              new Promise<void>((complete) => server.close(() => complete())),
          ),
        );
      }
    } finally {
      for (const name of await readdir(directory)) {
        await unlink(join(directory, name));
      }
      await rmdir(directory);
    }
  },
  30_000,
);
