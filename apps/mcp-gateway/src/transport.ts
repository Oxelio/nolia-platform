import { createPrivateKey, X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { request } from "node:https";
import type { Server as NetServer } from "node:net";
import {
  checkServerIdentity,
  createSecureContext,
  type TLSSocket,
} from "node:tls";

import {
  finiteResponseLimit,
  type ProtocolRequest,
} from "@architecture/mcp-execution-contract";

import type { GatewayConfig } from "./config.js";

const maximumLeafValidityMs = 90 * 24 * 60 * 60 * 1000;
const clientAuth = "1.3.6.1.5.5.7.3.2";
const serverAuth = "1.3.6.1.5.5.7.3.1";

export const httpLimits = {
  maxHeaderSize: 8 * 1024,
  headersTimeout: 2_000,
  requestTimeout: 6_000,
  connectionsCheckingInterval: 1000,
};

export class BodyLimitExceeded extends Error {}

export async function collectBody(stream: IncomingMessage, limit: number) {
  const declared = stream.headers["content-length"];
  if (declared !== undefined && Number(declared) > limit) {
    throw new BodyLimitExceeded();
  }
  const buffer = Buffer.allocUnsafe(limit);
  let length = 0;
  for await (const chunk of stream.iterator({
    destroyOnReturn: false,
  }) as AsyncIterable<Buffer>) {
    if (chunk.byteLength > limit - length) {
      throw new BodyLimitExceeded();
    }
    buffer.set(chunk, length);
    length += chunk.byteLength;
  }
  return buffer.subarray(0, length);
}

export function writeJson(
  response: ServerResponse,
  status: number,
  body: unknown,
) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

export async function loadIdentity(settings: GatewayConfig["tls"]) {
  const [ca, cert, key] = await Promise.all([
    readFile(settings.caFile),
    readFile(settings.certFile),
    readFile(settings.keyFile),
  ]);
  const anchors = ca
    .toString("utf8")
    .match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu);
  const leaf = new X509Certificate(cert);
  const startsAt = leaf.validFromDate.getTime();
  const expires = leaf.validToDate;
  const now = Date.now();
  if (
    !anchors ||
    anchors.some((anchor) => !new X509Certificate(anchor).ca) ||
    leaf.ca ||
    now < startsAt ||
    now >= expires.getTime() ||
    expires.getTime() - startsAt > maximumLeafValidityMs ||
    !leaf.subjectAltName?.includes("DNS:") ||
    leaf.publicKey.asymmetricKeyDetails?.namedCurve !== "prime256v1" ||
    !leaf.keyUsage?.includes(clientAuth) ||
    !leaf.keyUsage.includes(serverAuth) ||
    !leaf.checkPrivateKey(createPrivateKey(key))
  ) {
    throw new Error("Invalid MCP Gateway workload certificate");
  }
  const options = {
    ca,
    cert,
    key,
    minVersion: "TLSv1.3",
    rejectUnauthorized: true,
  } as const;
  createSecureContext(options);
  console.info("mcp_gateway.certificate_expiry", {
    expires: expires.toISOString(),
  });
  return options;
}

function exactDnsIdentity(certificate: X509Certificate, identity: string) {
  return (
    certificate.checkHost(identity, { subject: "never", wildcards: false }) ===
    identity
  );
}

export function matchesPeer(socket: TLSSocket, expected: string) {
  const peer = socket.getPeerX509Certificate();
  return (
    socket.authorized && peer !== undefined && exactDnsIdentity(peer, expected)
  );
}

export interface PeerResponse {
  readonly status: number;
  readonly contentType: string | undefined;
  readonly challenge: string | undefined;
  readonly body: Buffer;
}

export function exchangeWithPeer(
  peer: GatewayConfig["peer"],
  tls: Awaited<ReturnType<typeof loadIdentity>>,
  payload: ProtocolRequest,
  signal: AbortSignal,
): Promise<PeerResponse> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const outgoing = request(
      peer.endpoint,
      {
        ...tls,
        method: "POST",
        agent: false,
        signal,
        servername: peer.identity,
        maxHeaderSize: httpLimits.maxHeaderSize,
        checkServerIdentity: (_hostname, certificate) =>
          checkServerIdentity(peer.identity, certificate) ??
          (exactDnsIdentity(new X509Certificate(certificate.raw), peer.identity)
            ? undefined
            : new Error("MCP protocol certificate identity mismatch")),
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (response) => {
        const { statusCode, headersDistinct } = response;
        const media = headersDistinct["content-type"] ?? [];
        const challenges = headersDistinct["www-authenticate"] ?? [];
        if (!statusCode || media.length > 1 || challenges.length > 1) {
          response.destroy();
          reject(new Error("Invalid MCP peer response"));
          return;
        }
        void collectBody(response, finiteResponseLimit).then(
          (body) =>
            resolve({
              status: statusCode,
              contentType: media[0],
              challenge: challenges[0],
              body,
            }),
          (error: unknown) => {
            response.destroy();
            reject(error);
          },
        );
      },
    );
    outgoing.once("error", reject);
    outgoing.end(body);
  });
}

export function listen(
  server: NetServer,
  { port, address }: GatewayConfig["publicListen"],
) {
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, address, () => {
      server.off("error", reject);
      resolve();
    });
  });
}
