import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkServerIdentity } from "node:tls";
import { promisify } from "node:util";

const runFile = promisify(execFile);
const loopback = "127.0.0.1";
const exchangeBudgetMs = 5_000;
const tlsVersion = "TLSv1.3";

export async function certificates() {
  const openssl = process.env.MCP_SPIKE_OPENSSL ?? "openssl";
  const directory = await mkdtemp(join(tmpdir(), "mcp-254-3c-plus-"));
  const run = (...args) =>
    runFile(openssl, args, {
      cwd: directory,
      timeout: 10_000,
      windowsHide: true,
    });
  try {
    await run(
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=MCP 254 Disposable Test CA",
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
      join(directory, "leaf.ext"),
      [
        "basicConstraints=critical,CA:FALSE",
        "keyUsage=critical,digitalSignature",
        "extendedKeyUsage=serverAuth,clientAuth",
        `subjectAltName=IP:${loopback}`,
        "",
      ].join("\n"),
    );
    const identities = {
      ca: await readFile(join(directory, "ca.crt"), "utf8"),
    };
    for (const name of ["host", "a", "b", "outsider"]) {
      await run(
        "req",
        "-new",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-subj",
        `/CN=${name}`,
        "-keyout",
        `${name}.key`,
        "-out",
        `${name}.csr`,
      );
      await run(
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
        "leaf.ext",
      );
      identities[name] = {
        key: await readFile(join(directory, `${name}.key`), "utf8"),
        cert: await readFile(join(directory, `${name}.crt`), "utf8"),
      };
    }
    return identities;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function readBounded(stream, maxBytes) {
  const declared = stream.headers?.["content-length"];
  if (declared !== undefined && Number(declared) > maxBytes) {
    stream.destroy();
    throw new Error("Private message exceeds byte limit");
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxBytes) throw new Error("Private message exceeds byte limit");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, bytes);
}

export async function listenTls({ ca, identity, allowedPeers, handler }) {
  const peers = new Set(allowedPeers);
  const server = createServer(
    {
      ca,
      ...identity,
      minVersion: tlsVersion,
      requestCert: true,
      rejectUnauthorized: true,
      headersTimeout: exchangeBudgetMs,
      requestTimeout: exchangeBudgetMs,
      keepAliveTimeout: exchangeBudgetMs,
      maxHeaderSize: 8_192,
    },
    async (incoming, outgoing) => {
      const peer = incoming.socket.getPeerCertificate().subject?.CN;
      if (!incoming.socket.authorized || !peers.has(peer)) {
        outgoing.writeHead(403, { connection: "close" }).end();
        return;
      }
      try {
        await handler(incoming, outgoing, peer);
      } catch {
        if (outgoing.headersSent) outgoing.destroy();
        else outgoing.writeHead(400, { connection: "close" }).end();
      }
    },
  );
  server.setTimeout(exchangeBudgetMs, (socket) => socket.destroy());
  server.listen(0, loopback);
  await once(server, "listening");
  return server;
}

export async function postTls({
  port,
  ca,
  identity,
  peer,
  path,
  body,
  signal,
  maxBytes = 65_536,
}) {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//")
  ) {
    throw new Error("Invalid private route");
  }
  const payload = Buffer.isBuffer(body)
    ? body
    : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  if (payload.length > maxBytes)
    throw new Error("Private request exceeds byte limit");
  const budget = AbortSignal.timeout(exchangeBudgetMs);
  const deadline = signal ? AbortSignal.any([signal, budget]) : budget;
  deadline.throwIfAborted();
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        hostname: loopback,
        port,
        path,
        method: "POST",
        ca,
        ...identity,
        minVersion: tlsVersion,
        signal: deadline,
        agent: false,
        maxHeaderSize: 8_192,
        checkServerIdentity(hostname, certificate) {
          return (
            checkServerIdentity(hostname, certificate) ??
            (certificate.subject.CN === peer
              ? undefined
              : new Error("Unexpected private peer"))
          );
        },
        headers: {
          "content-type": "application/json",
          "content-length": payload.length,
        },
      },
      (incoming) => {
        void readBounded(incoming, maxBytes).then(
          (bytes) =>
            resolve({
              status: incoming.statusCode,
              headers: incoming.headers,
              body: bytes,
            }),
          (error) => {
            incoming.destroy();
            outgoing.destroy();
            reject(error);
          },
        );
      },
    );
    outgoing.once("error", reject);
    outgoing.end(payload);
  });
}
