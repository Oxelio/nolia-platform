import { X509Certificate } from "node:crypto";
import { request } from "node:https";

import {
  consumeRequest,
  type Operation,
  operationOutcomes,
  type Outcome,
  outcomeLimit,
} from "@architecture/mcp-execution-contract";

import type { ProtocolConfig } from "#app/config";

import {
  hasPeerIdentity,
  isJsonContent,
  type loadWorkloadIdentity,
  privateHeaderLimit,
  readPrivateJson,
} from "./private-https.js";

type TlsOptions = Awaited<ReturnType<typeof loadWorkloadIdentity>>["options"];

export type Consume = (
  reference: string,
  operation: Operation,
  signal: AbortSignal,
) => Promise<Outcome>;

export function createGatewayClient(
  origin: ProtocolConfig["origins"][number],
  tls: TlsOptions,
): Consume {
  return (reference, operation, signal) =>
    new Promise((resolve) => {
      const body = JSON.stringify(consumeRequest.parse({ reference }));
      const outgoing = request(
        origin.endpoint,
        {
          ...tls,
          agent: false,
          method: "POST",
          rejectUnauthorized: true,
          servername: origin.identity,
          maxHeaderSize: privateHeaderLimit,
          checkServerIdentity: (_hostname, certificate) =>
            hasPeerIdentity(
              new X509Certificate(certificate.raw),
              origin.identity,
            )
              ? undefined
              : new Error("Unexpected Gateway certificate identity"),
          signal,
          headers: {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
          },
        },
        (response) => {
          if (response.statusCode !== 200 || !isJsonContent(response)) {
            response.destroy();
            resolve({ kind: "unavailable" });
            return;
          }
          void readPrivateJson(response, outcomeLimit, signal).then(
            (value) => {
              const parsed = operationOutcomes[operation].safeParse(value);
              resolve(parsed.success ? parsed.data : { kind: "technical" });
            },
            () => {
              response.destroy();
              resolve({ kind: signal.aborted ? "unavailable" : "technical" });
            },
          );
        },
      );
      outgoing.once("error", () => resolve({ kind: "unavailable" }));
      outgoing.end(body);
    });
}
