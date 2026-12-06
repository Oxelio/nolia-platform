import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { build, type Plugin } from "esbuild";
import { z } from "zod";

import { manualWeb } from "../../../apps/api/test/manual-oauth/web.js";
import { mountProbe } from "./adapter.mjs";
import { startFixture } from "./fixture.mjs";

const httpsUrl = z.url({ protocol: /^https$/u }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
export const pilotConfig = z.strictObject({
  issuer: httpsUrl.refine((value) => new URL(value).origin === value),
  listenPort: z.number().int().min(1024).max(65535),
  keyFile: z.string().min(1),
  certFile: z.string().min(1),
  challengeProfile: z.enum(["http", "tool-result"]),
  clients: z
    .array(z.strictObject({ publicId: z.string().min(1), callback: httpsUrl }))
    .min(1),
  accounts: z
    .array(
      z.strictObject({
        username: z.string().regex(/^mcp-pilot-[a-z\d-]{1,20}$/u),
        password: z.string().min(24),
      }),
    )
    .min(2),
});

const webApiPaths = new Set([
  "/v1/iam/capabilities",
  "/v1/iam/signin",
  "/v1/iam/signout",
  "/v1/iam/me",
  "/v1/iam/me/connected-applications",
  "/v1/notifications/unread-count",
  "/v1/notifications/preferences",
]);

export async function buildView(plugins: Plugin[] = []) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./view.tsx", import.meta.url))],
    write: false,
    bundle: true,
    format: "iife",
    jsx: "automatic",
    plugins,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const script = result.outputFiles[0]?.text;
  if (!script) throw new Error("Expected an Apps view bundle");
  return (
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'"><div id="root"></div><script>' +
    script.replace(/<\/script/giu, String.raw`<\/script`) +
    "</script>"
  );
}

export async function servePilotWeb(
  fixture: Awaited<ReturnType<typeof startFixture>>,
  dist: URL,
  accounts: z.infer<typeof pilotConfig>["accounts"],
) {
  await readFile(new URL("index.html", dist));
  await Promise.all(
    accounts.map(async ({ username, password }) => {
      const result = await fixture.module.iam.accounts.signUp.execute({
        login: { kind: "username", value: username },
        password,
        passwordConfirmation: password,
      });
      if (!result.success)
        throw new Error(
          "Synthetic account registration failed; use an empty pilot database",
        );
    }),
  );
  const { issuer, routing, server } = fixture;
  const web = manualWeb(issuer, dist, routing);
  const expectedHost = new URL(issuer).host;
  server.on("request", (request, response) => {
    const target = request.url ?? "/";
    if (
      !target.startsWith("/") ||
      target.startsWith("//") ||
      request.headers.host !== expectedHost
    ) {
      response.writeHead(400).end();
      return;
    }
    const url = new URL(target, issuer);
    if (url.origin !== issuer) {
      response.writeHead(400).end();
      return;
    }
    // Public account creation and administration are outside the pilot surface.
    if (
      url.pathname === "/signup" ||
      (url.pathname.startsWith("/v1/") &&
        !webApiPaths.has(url.pathname) &&
        !url.pathname.startsWith("/v1/iam/me/connected-applications/"))
    ) {
      response.writeHead(404).end();
      return;
    }
    if (
      url.pathname === "/mcp" ||
      url.pathname === "/.well-known/oauth-protected-resource/mcp"
    ) {
      routing(request, response);
    } else {
      web(request, response);
    }
  });
}

async function main() {
  const cleanup: (() => unknown)[] = [];
  const close = () =>
    Promise.allSettled(
      cleanup.map((release) => Promise.resolve().then(release)),
    );
  try {
    const configFile = process.env["MCP_PILOT_CONFIG"];
    if (!configFile) throw new Error("MCP_PILOT_CONFIG is required");
    const config = pilotConfig.parse(
      JSON.parse(await readFile(configFile, "utf8")),
    );
    const fixture = await startFixture(
      (release) => cleanup.push(release),
      config,
    );
    await mountProbe(fixture, await buildView(), {
      challengeProfile: config.challengeProfile,
    });
    await fixture.api.ready();
    await servePilotWeb(
      fixture,
      new URL("../../../.env.mcp-pilot/web/", import.meta.url),
      config.accounts,
    );
    process.once("SIGINT", () => void close());
    process.once("SIGTERM", () => void close());
    console.log(
      `Synthetic pilot ${fixture.resource.uri} (${config.challengeProfile}, loopback bind)`,
    );
  } catch {
    await close();
    process.exitCode = 1;
    console.error(
      "Pilot startup failed. Check config, Web build, TLS files and disposable databases.",
    );
  }
}

if (import.meta.main) await main();
