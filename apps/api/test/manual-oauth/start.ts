import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:https";
import { promisify } from "node:util";

import { buildServer } from "#app/server";
import { buildApplicationModule } from "#composition-root/application.module";

import { buildManualOAuthClient } from "./client.js";
import { clientOrigin, configureFixture, issuer } from "./fixture.js";
import { routeFixtureBackends, startOAuthFixture } from "./oauth-process.js";
import resource from "./resource.json" with { type: "json" };
import { manualWeb } from "./web.js";

function listen(server: Server, origin: string) {
  const { port } = new URL(origin);
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(port), "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

const tlsDirectory = new URL("../../../../.env.manual-oauth/", import.meta.url);
const dist = new URL("web/", tlsDirectory);
const [key, cert] = await Promise.all([
  readFile(new URL("key.pem", tlsDirectory)),
  readFile(new URL("cert.pem", tlsDirectory)),
  readFile(new URL("index.html", dist)),
]);
const tls = { key, cert };
const environment = configureFixture();
await import("#app/scripts/migrate-up");
for (const name of [
  "PREPARATION_DATABASE_USER",
  "PREPARATION_DATABASE_PASSWORD",
  "API_DATABASE_USER",
  "API_DATABASE_PASSWORD",
  "WORKER_DATABASE_USER",
  "WORKER_DATABASE_PASSWORD",
  "OAUTH_DATABASE_USER",
  "OAUTH_DATABASE_PASSWORD",
]) {
  Reflect.deleteProperty(process.env, name);
}
if (process.exitCode) {
  throw new Error("Failed to prepare the manual OAuth database");
}

const composition = await buildApplicationModule([resource]);
const api = await buildServer(() => Promise.resolve(composition));
const oauth = await startOAuthFixture([resource], environment).catch(
  async (error: unknown) => {
    await api.close();
    throw error;
  },
);
const client = await buildManualOAuthClient({
  origin: clientOrigin,
  issuer,
  resource,
  async admit(input) {
    if (!composition.admitResource) {
      throw new Error("Local resource admission unavailable");
    }
    return (
      await composition.admitResource({
        ...input,
        deadline: performance.now() + 6_000,
      })
    ).success;
  },
}).catch(async (error: unknown) => {
  await Promise.allSettled([api.close(), oauth.close()]);
  throw error;
});
const webServer = createServer(
  tls,
  manualWeb(issuer, dist, routeFixtureBackends(api.routing, oauth.routing)),
);
const clientServer = createServer(tls, client.routing);

async function close() {
  await Promise.allSettled(
    [webServer, clientServer].map((server) =>
      promisify(server.close).call(server),
    ),
  );
  await Promise.all([client.close(), api.close(), oauth.close()]);
}

try {
  await Promise.all([api.ready(), client.ready()]);
  await listen(webServer, issuer);
  await listen(clientServer, clientOrigin);
  console.log("Architecture Web", issuer);
  console.log("OAuth client", clientOrigin);
  console.log("Mailpit", "http://127.0.0.1:58025");
} catch (error) {
  await close();
  throw error;
}

function stop() {
  void close().catch(() => {
    process.exitCode = 1;
  });
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
