import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import { request } from "node:http";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

import {
  type Descriptor,
  LIMITS,
  providerBody,
  response,
} from "@nolia/managed-analysis";
const target = new URL("http://ollama:11434/v1/systemone");
function decoded(msg: IncomingMessage) {
  switch (msg.headers["content-encoding"]?.toLowerCase()) {
    case undefined:
    case "identity":
      return msg;
    case "gzip":
      return msg.pipe(createGunzip());
    case "br":
      return msg.pipe(createBrotliDecompress());
    case "deflate":
      return msg.pipe(createInflate());
    default:
      throw new Error("UNSUPPORTED_ENCODING");
  }
}
async function read(msg: IncomingMessage, d: Descriptor, signal: AbortSignal) {
  if (
    msg.statusCode !== 200 ||
    !/^application\/json(?:\s*;|$)/iu.test(msg.headers["content-type"] ?? "")
  ) {
    msg.destroy();
    return null;
  }
  const bytes: Buffer[] = [];
  let total = 0;
  try {
    const source = decoded(msg);
    const abort = () => source.destroy(new Error("ABORTED"));
    const fail = (e: Error) => source.destroy(e);
    signal.addEventListener("abort", abort, { once: true });
    if (source !== msg) {
      msg.once("error", fail);
    }
    try {
      for await (const buf of source) {
        signal.throwIfAborted();
        const chunk = Buffer.from(buf);
        total += chunk.byteLength;
        if (total > LIMITS.response) {
          return null;
        }
        bytes.push(chunk);
      }
      return response(
        d,
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            Buffer.concat(bytes),
          ),
        ),
      );
    } finally {
      signal.removeEventListener("abort", abort);
      msg.off("error", fail);
      source.destroy();
    }
  } finally {
    msg.destroy();
  }
}
/** Fixed internal peer; no generic proxy, inherited proxy, redirects, cookies or retry. */
type Connect = (
  url: URL,
  options: RequestOptions,
  callback: (response: IncomingMessage) => void,
) => ClientRequest;
export function ollamaTransport(connect: Connect = request) {
  return async function ask(d: Descriptor, text: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const body = JSON.stringify(providerBody(d, text));
    if (Buffer.byteLength(body) > LIMITS.request) {
      return null;
    }
    const msg = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = connect(
        target,
        {
          method: "POST",
          agent: false,
          signal,
          headers: {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
            accept: "application/json",
            "accept-encoding": "identity",
          },
        },
        resolve,
      );
      req.once("error", reject);
      req.end(body);
    });
    return read(msg, d, signal);
  };
}
export const askOllama = ollamaTransport();
