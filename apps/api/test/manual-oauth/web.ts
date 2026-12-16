import { readFile } from "node:fs/promises";
import type {
  IncomingMessage,
  RequestListener,
  ServerResponse,
} from "node:http";
import { extname } from "node:path";

import { isOAuthProtocolPath } from "./oauth-process.js";

const contentTypes: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
};

export function manualWeb(
  issuer: string,
  dist: URL,
  api: RequestListener,
): RequestListener {
  const expectedHost = new URL(issuer).host;

  async function route(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.host !== expectedHost) {
      response.writeHead(400).end();
      return;
    }
    const url = new URL(request.url ?? "/", issuer);
    if (url.origin !== issuer) {
      response.writeHead(400).end();
      return;
    }
    if (url.pathname.startsWith("/v1/") || isOAuthProtocolPath(url.pathname)) {
      api(request, response);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(404).end();
      return;
    }
    const asset =
      /^\/(?:assets\/[A-Za-z0-9_-]+\.(?:css|js)|favicon\.svg|icons\.svg)$/u;
    const file = asset.test(url.pathname)
      ? url.pathname.slice(1)
      : "index.html";
    const content = await readFile(new URL(file, dist));
    response
      .writeHead(200, {
        "Content-Type":
          contentTypes[extname(file)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      })
      .end(request.method === "HEAD" ? undefined : content);
  }

  return (request, response) => {
    void route(request, response).catch(() => response.writeHead(404).end());
  };
}
