import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, relative, resolve } from "node:path";

import type { FixtureName } from "./fixtures/catalogue.ts";
import { fixture } from "./fixtures/catalogue.ts";
const names: FixtureName[] = [
  "verified",
  "tie",
  "confirm",
  "unverified",
  "broken",
  "frozen",
];
const mime: Record<string, string> = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".map": "application/json",
};
export async function serve(assets: string, now: number) {
  const root = resolve(assets);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    try {
      if (req.method !== "GET") {
        res.writeHead(405).end();
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (url.pathname === "/controls" || url.pathname === "/clipboard-seed") {
        res.setHeader("Content-Type", "text/html");
        res.end("<!doctype html><title>Isolated synthetic control</title>");
        return;
      }
      if (url.pathname === "/test-worker.js") {
        res.setHeader("Content-Type", "text/javascript");
        res.end("self.onmessage = () => {};");
        return;
      }
      const name = names.find(
        (n) =>
          url.pathname === "/fixture/" + n ||
          url.pathname === "/fixture/" + n + "/bootstrap.js",
      );
      if (name) {
        if (url.pathname.endsWith("/bootstrap.js")) {
          res.setHeader("Content-Type", "text/javascript");
          res.end(
            'import {mountPrivatePage} from "/assets/screen.js"; const catalogue=' +
              JSON.stringify(fixture(name, now)) +
              '; mountPrivatePage(document.querySelector("main"),{read:()=>catalogue});',
          );
          return;
        }
        const shell = await readFile(join(root, "index.html"), "utf8");
        const script = 'src="/assets/index.js"';
        if (!shell.includes(script)) {
          throw Error("Expected built entry not found");
        }
        res.setHeader("Content-Type", "text/html");
        res.end(
          shell.replace(script, 'src="/fixture/' + name + '/bootstrap.js"'),
        );
        return;
      }
      const file = join(
        root,
        decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname),
      );
      const rel = relative(root, file);
      if (
        (url.pathname !== "/" && !url.pathname.startsWith("/assets/")) ||
        rel.startsWith("..") ||
        !mime[extname(file)]
      ) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader(
        "Content-Type",
        mime[extname(file)] ?? "application/octet-stream",
      );
      res.end(await readFile(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ok);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw Error("Loopback fixture did not bind");
  }
  return {
    origin: "http://127.0.0.1:" + address.port,
    close: () =>
      new Promise<void>((ok, fail) =>
        server.close((e) => (e ? fail(e) : ok())),
      ),
  };
}
