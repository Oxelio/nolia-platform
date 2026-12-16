import { createPrivateKey, X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { createSecureContext, type TLSSocket } from "node:tls";

import type { ProtocolConfig } from "#app/config";

export const privateHeaderLimit = 8 * 1024;
const maximumLeafValidityMs = 90 * 24 * 60 * 60 * 1000;
const clientAuth = "1.3.6.1.5.5.7.3.2";
const serverAuth = "1.3.6.1.5.5.7.3.1";
const dnsSanOptions = { subject: "never", wildcards: false } as const;

export async function loadWorkloadIdentity(files: ProtocolConfig["tls"]) {
  const [ca, cert, key] = await Promise.all([
    readFile(files.caFile),
    readFile(files.certFile),
    readFile(files.keyFile),
  ]);
  const anchors = ca
    .toString("utf8")
    .match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu);
  const leaf = new X509Certificate(cert);
  const now = Date.now();
  const startsAt = leaf.validFromDate.getTime();
  const endsAt = leaf.validToDate.getTime();
  if (
    !anchors ||
    anchors.some((anchor) => !new X509Certificate(anchor).ca) ||
    leaf.ca ||
    now < startsAt ||
    now >= endsAt ||
    endsAt - startsAt > maximumLeafValidityMs ||
    !leaf.subjectAltName?.includes("DNS:") ||
    leaf.publicKey.asymmetricKeyDetails?.namedCurve !== "prime256v1" ||
    !leaf.keyUsage?.includes(clientAuth) ||
    !leaf.keyUsage.includes(serverAuth) ||
    !leaf.checkPrivateKey(createPrivateKey(key))
  ) {
    throw new Error("Invalid MCP workload identity");
  }
  const options = { ca, cert, key, minVersion: "TLSv1.3" } as const;
  createSecureContext(options);
  return { options, expiresAt: leaf.validToDate.toISOString() };
}

export function hasPeerIdentity(
  certificate: X509Certificate,
  expected: string,
) {
  return certificate.checkHost(expected, dnsSanOptions) !== undefined;
}

export function authenticatedOrigin(
  socket: TLSSocket,
  origins: ProtocolConfig["origins"],
) {
  const cert = socket.authorized && socket.getPeerX509Certificate();
  if (!cert) {
    return undefined;
  }
  const matches = origins.filter(({ identity }) =>
    hasPeerIdentity(cert, identity),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function isJsonContent(request: IncomingMessage) {
  return (
    /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu.test(
      request.headers["content-type"] ?? "",
    ) && !request.headers["content-encoding"]
  );
}

export async function readPrivateJson(
  stream: IncomingMessage,
  limit: number,
  signal: AbortSignal,
): Promise<unknown> {
  const contentLength = stream.headers["content-length"];
  if (contentLength !== undefined && Number(contentLength) > limit) {
    throw new Error("Private message exceeds byte limit");
  }
  const data = Buffer.allocUnsafe(limit);
  let length = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    signal.throwIfAborted();
    if (chunk.length > limit - length) {
      throw new Error("Private message exceeds byte limit");
    }
    data.set(chunk, length);
    length += chunk.length;
  }
  signal.throwIfAborted();
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, length)),
  ) as unknown;
}
