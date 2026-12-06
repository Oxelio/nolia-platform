import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const project = "oauth-smoke-" + randomBytes(6).toString("hex");
const scratch = mkdtempSync(join(tmpdir(), project + "-"));
const override = join(scratch, "compose.yml");
const envFile = join(scratch, "empty.env");
const tlsConfig = join(scratch, "https.conf");
const certFile = join(scratch, "cert.pem");
const keyFile = join(scratch, "key.pem");
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(?:NOLIA_|DELEGATED_|COMPOSE_|MCP_CONFIG$)/iu.test(name),
  ),
);
const composeArgs = [
  "compose",
  "--env-file",
  envFile,
  "-p",
  project,
  "-f",
  "docker-compose.yml",
  "-f",
  override,
];

function compose(args: string[]) {
  execFileSync("docker", [...composeArgs, ...args], { env, stdio: "inherit" });
}

function dockerValue(args: string[]) {
  return execFileSync("docker", args, { env, encoding: "utf8" }).trim();
}

function check(condition: unknown, subject: string): asserts condition {
  if (!condition) {
    throw new Error(subject);
  }
}

function inputKey() {
  return randomBytes(32).toString("base64url");
}

function configureTLS() {
  execFileSync(
    process.env["OAUTH_SMOKE_OPENSSL"] ?? "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      keyFile,
      "-out",
      certFile,
    ],
    { stdio: "ignore" },
  );
  // The disposable listener uses a distinct non-root UID in the Web image.
  chmodSync(keyFile, 0o644);
  writeFileSync(
    tlsConfig,
    [
      "listen 8443 ssl;",
      "ssl_certificate /etc/nginx/oauth-smoke/cert.pem;",
      "ssl_certificate_key /etc/nginx/oauth-smoke/key.pem;",
      "",
    ].join("\n"),
  );
  const volume = (source: string, target: string) =>
    JSON.stringify({
      type: "bind",
      source,
      target,
      read_only: true,
    });
  writeFileSync(envFile, "");
  writeFileSync(
    override,
    [
      "services:",
      ...["postgres", "redis", "api", "mailpit"].flatMap((service) => [
        "  " + service + ":",
        "    ports: !reset []",
      ]),
      "  web:",
      '    ports: !override ["127.0.0.1::8443"]',
      "    volumes:",
      "      - " + volume(tlsConfig, "/etc/nginx/tls.d/oauth-smoke.conf"),
      "      - " + volume(certFile, "/etc/nginx/oauth-smoke/cert.pem"),
      "      - " + volume(keyFile, "/etc/nginx/oauth-smoke/key.pem"),
      "",
    ].join("\n"),
  );
}

function probe(port: number, path: string, ca: Buffer) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const pending = request(
      { host: "127.0.0.1", port, path, ca, timeout: 5_000 },
      (response) => {
        response.setEncoding("utf8");
        let body = "";
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.once("end", () => {
          resolve({ status: response.statusCode ?? 0, body });
        });
        response.once("error", reject);
      },
    );
    pending.once("timeout", () =>
      pending.destroy(new Error("Ingress probe timed out")),
    );
    pending.once("error", reject);
    pending.end();
  });
}

async function waitForRoute(
  port: number,
  path: string,
  ca: Buffer,
  statuses: readonly number[] = [200],
) {
  const deadline = performance.now() + 30_000;
  let lastStatus: number | undefined;
  while (performance.now() < deadline) {
    const response = await probe(port, path, ca).catch(() => undefined);
    lastStatus = response?.status ?? lastStatus;
    if (response && statuses.includes(response.status)) {
      return response.body;
    }
    await delay(250);
  }
  throw new Error(
    `Ingress route ${path} expected ${statuses.join("/")} and last returned ${lastStatus ?? "no response"}`,
  );
}

function container(service: string) {
  const id = dockerValue([...composeArgs, "ps", "-q", service]);
  check(id, "Missing " + service + " container");
  return id;
}

function environmentNames(service: string) {
  const names = dockerValue([
    "inspect",
    "--format",
    '{{range .Config.Env}}{{println (index (split . "=") 0)}}{{end}}',
    container(service),
  ]);
  return new Set(names.split(/\r?\n/u));
}

async function smoke() {
  configureTLS();
  Object.assign(env, {
    NOLIA_IMAGE_TAG: project,
    NOLIA_PREPARATION_DATABASE_PASSWORD: inputKey(),
    NOLIA_API_DATABASE_PASSWORD: inputKey(),
    NOLIA_OAUTH_DATABASE_PASSWORD: inputKey(),
    NOLIA_WORKER_DATABASE_PASSWORD: inputKey(),
    NOLIA_API_ENCRYPTION_KEY: inputKey(),
    NOLIA_COOKIE_SECURE: "true",
    NOLIA_TRUST_PROXY: "true",
  });
  compose(["build", "api", "oauth", "worker", "web"]);
  compose(["up", "-d", "--no-build", "--no-deps", "web"]);

  const ca = readFileSync(certFile);
  const port = Number(
    dockerValue([...composeArgs, "port", "web", "8443"])
      .split(":")
      .at(-1),
  );
  check(Number.isInteger(port) && port > 0, "Missing Web TLS port");
  const issuer = `https://127.0.0.1:${port}`;
  const trustedProxyAddress = dockerValue([
    "inspect",
    "--format",
    "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
    container("web"),
  ]);
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  Object.assign(env, {
    NOLIA_WEB_ORIGIN: issuer,
    DELEGATED_OAUTH_ISSUER: issuer,
    DELEGATED_OAUTH_ACCESS_TOKEN_KEYS: JSON.stringify([inputKey()]),
    DELEGATED_OAUTH_CONFIG: JSON.stringify({
      artifactKeys: [inputKey()],
      bindingKeys: [inputKey()],
      cookieKeys: [inputKey()],
      jwks: {
        keys: [
          {
            ...privateKey.export({ format: "jwk" }),
            kid: "smoke",
            alg: "ES256",
            use: "sig",
          },
        ],
      },
    }),
    MCP_CONFIG: JSON.stringify({
      enabled: true,
      resource: issuer + "/mcp",
      trustedProxyAddress,
    }),
  });
  await waitForRoute(port, "/", ca);
  console.log("Web serves HTTPS before either HTTP backend starts");

  compose(["up", "-d", "--no-build", "api", "oauth", "worker"]);
  const discovery = "/.well-known/oauth-authorization-server";
  const mcpMetadata = "/.well-known/oauth-protected-resource/mcp";
  const capabilities = "/v1/iam/capabilities";
  const consentPage = "/oauth/consent/smoke";
  const metadata = JSON.parse(await waitForRoute(port, discovery, ca)) as {
    issuer?: string;
    token_endpoint?: string;
  };
  check(
    metadata.issuer === issuer && metadata.token_endpoint === issuer + "/token",
    "Issuer or token endpoint changed at ingress",
  );
  await waitForRoute(port, capabilities, ca);
  await waitForRoute(port, mcpMetadata, ca);
  await waitForRoute(port, consentPage, ca);
  const api = environmentNames("api");
  const oauth = environmentNames("oauth");
  check(
    api.has("DELEGATED_OAUTH_ACCESS_TOKEN_KEYS") &&
      oauth.has("DELEGATED_OAUTH_ACCESS_TOKEN_KEYS"),
    "Access-token ring was not shared",
  );
  check(
    !api.has("DELEGATED_OAUTH_CONFIG") && oauth.has("DELEGATED_OAUTH_CONFIG"),
    "Issuer private configuration leaked or is missing",
  );
  check(
    !api.has("OAUTH_DATABASE_PASSWORD") &&
      !oauth.has("DATABASE_PASSWORD") &&
      !oauth.has("PREPARATION_DATABASE_PASSWORD"),
    "Database identity leaked across runtimes",
  );
  check(
    !environmentNames("worker").has("DELEGATED_OAUTH_ACCESS_TOKEN_KEYS"),
    "Worker received OAuth keys",
  );
  console.log(
    "Discovery, Web consent, local MCP metadata and first-party API share the HTTPS origin",
  );

  for (const [service, downRoute, healthyRoute] of [
    ["oauth", discovery, capabilities],
    ["api", capabilities, discovery],
  ] as const) {
    const original = container(service);
    compose(["stop", service]);
    await waitForRoute(port, downRoute, ca, [502, 504]);
    await waitForRoute(port, healthyRoute, ca);
    await waitForRoute(port, "/", ca);
    await waitForRoute(port, consentPage, ca);
    compose(["rm", "-f", service]);
    compose(["up", "-d", "--no-build", "--no-deps", service]);
    check(
      container(service) !== original,
      "Expected replacement " + service + " container",
    );
    await waitForRoute(port, downRoute, ca);
    console.log(
      `Web recovered ${service} after an independent container replacement`,
    );
  }
}

test("coordinated runtime images recover independently behind Web HTTPS", async () => {
  try {
    await smoke();
  } finally {
    try {
      if (existsSync(override)) {
        compose(["down", "--volumes", "--remove-orphans"]);
      }
    } finally {
      for (const path of [override, envFile, tlsConfig, certFile, keyFile]) {
        rmSync(path, { force: true });
      }
      rmdirSync(scratch);
    }
  }
});
