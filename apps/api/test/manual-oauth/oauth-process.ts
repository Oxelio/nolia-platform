import { fork } from "node:child_process";
import { request, type RequestListener } from "node:http";
import { fileURLToPath } from "node:url";

import type { ProtectedResource } from "@architecture/iam/domain";

export function isOAuthProtocolPath(path: string) {
  return (
    path === "/auth" ||
    path.startsWith("/auth/") ||
    path === "/token" ||
    path === "/.well-known/oauth-authorization-server" ||
    /^\/oauth\/consent\/[^/]+\/decision$/u.test(path)
  );
}

export function routeFixtureBackends(
  api: RequestListener,
  oauth: RequestListener,
): RequestListener {
  return (incoming, outgoing) => {
    const target = incoming.url ?? "/";
    if (!target.startsWith("/") || target.startsWith("//")) {
      outgoing.writeHead(400).end();
      return;
    }
    const { pathname } = new URL(target, "http://127.0.0.1");
    const backend = isOAuthProtocolPath(pathname) ? oauth : api;
    backend(incoming, outgoing);
  };
}

export async function startOAuthFixture(
  resources: readonly ProtectedResource[],
  environment: NodeJS.ProcessEnv,
) {
  const workspace = new URL("../../../oauth/", import.meta.url);
  const child = fork(
    fileURLToPath(new URL("test/issuer-fixture.ts", workspace)),
    [],
    {
      cwd: fileURLToPath(workspace),
      execArgv: ["--import", "tsx"],
      env: {
        PATH: process.env["PATH"],
        SystemRoot: process.env["SystemRoot"],
        DELEGATED_OAUTH_ISSUER: environment["DELEGATED_OAUTH_ISSUER"],
        DELEGATED_OAUTH_ACCESS_TOKEN_KEYS:
          environment["DELEGATED_OAUTH_ACCESS_TOKEN_KEYS"],
        DELEGATED_OAUTH_CONFIG: environment["DELEGATED_OAUTH_CONFIG"],
        OAUTH_DATABASE_HOST: environment["DATABASE_HOST"],
        OAUTH_DATABASE_PORT: environment["DATABASE_PORT"],
        OAUTH_DATABASE_NAME: environment["DATABASE_NAME"],
        OAUTH_DATABASE_USER: environment["OAUTH_DATABASE_USER"],
        OAUTH_DATABASE_PASSWORD: environment["OAUTH_DATABASE_PASSWORD"],
        OAUTH_REDIS_HOST: environment["REDIS_HOST"],
        OAUTH_REDIS_PORT: environment["REDIS_PORT"],
        WEB_ORIGIN: environment["DELEGATED_OAUTH_ISSUER"],
        TRUSTED_WEB_ADDRESS: "127.0.0.1",
      },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    },
  );
  const exited = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
  });
  let stopping: Promise<void> | undefined;
  function close() {
    stopping ??= (async () => {
      const watchdog = setTimeout(() => child.kill(), 10_000);
      try {
        if (child.connected) {
          child.send("shutdown", () => undefined);
        }
        await exited;
      } finally {
        clearTimeout(watchdog);
      }
    })();
    return stopping;
  }

  let port: number;
  try {
    port = await new Promise<number>((resolve, reject) => {
      const startupError = new Error("OAuth fixture failed to start");
      const timeout = setTimeout(() => reject(startupError), 15_000);
      child.once("error", () => reject(startupError));
      void exited.then(() => reject(startupError));
      child.once("message", (message: unknown) => {
        if (
          message &&
          typeof message === "object" &&
          "port" in message &&
          typeof message.port === "number" &&
          Number.isInteger(message.port) &&
          message.port > 0 &&
          message.port <= 65535
        ) {
          resolve(message.port);
        } else {
          reject(startupError);
        }
      });
      child.send({ resources }, (error) => {
        if (error) {
          reject(startupError);
        }
      });
      void exited.then(() => clearTimeout(timeout));
      child.once("message", () => clearTimeout(timeout));
    });
  } catch (error) {
    await close();
    throw error;
  }

  const routing: RequestListener = (incoming, outgoing) => {
    const upstream = request(
      {
        hostname: "127.0.0.1",
        port,
        path: incoming.url,
        method: incoming.method,
        headers: { ...incoming.headers, "x-forwarded-proto": "https" },
        timeout: 7_000,
      },
      (result) => {
        outgoing.writeHead(result.statusCode ?? 503, result.headers);
        result.once("error", () => outgoing.destroy());
        result.pipe(outgoing);
      },
    );
    upstream.once("timeout", () =>
      upstream.destroy(new Error("Fixture timeout")),
    );
    upstream.once("error", () => {
      if (outgoing.headersSent) {
        outgoing.destroy();
      } else {
        outgoing.writeHead(503, { "Cache-Control": "no-store" }).end();
      }
    });
    outgoing.once("close", () => upstream.destroy());
    incoming.pipe(upstream);
  };

  return { routing, close };
}
