import { execFileSync } from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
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

function probe(
  port: number,
  path: string,
  ca: Buffer,
  payload?: { readonly headers?: OutgoingHttpHeaders; readonly body?: string },
) {
  return new Promise<{
    status: number;
    body: string;
    headers: IncomingHttpHeaders;
  }>((resolve, reject) => {
    const pending = request(
      {
        host: "127.0.0.1",
        port,
        path,
        ca,
        method: payload?.body !== undefined ? "POST" : "GET",
        headers: payload?.headers,
        timeout: 9_000,
      },
      (response) => {
        response.setEncoding("utf8");
        let body = "";
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.once("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            body,
            headers: response.headers,
          });
        });
        response.once("error", reject);
      },
    );
    pending.once("timeout", () =>
      pending.destroy(new Error("Ingress probe timed out")),
    );
    pending.once("error", reject);
    pending.end(payload?.body);
  });
}

async function waitForRoute(
  port: number,
  path: string,
  ca: Buffer,
  statuses: readonly number[] = [200],
) {
  return waitForResponse(() => probe(port, path, ca), path, statuses);
}

type IngressResponse = Awaited<ReturnType<typeof probe>>;

async function waitForResponse(
  perform: () => Promise<IngressResponse>,
  subject: string,
  statuses: readonly number[] = [200],
) {
  const deadline = performance.now() + 30_000;
  let lastStatus: number | undefined;
  while (performance.now() < deadline) {
    const response = await perform().catch(() => undefined);
    lastStatus = response?.status ?? lastStatus;
    if (response && statuses.includes(response.status)) {
      return response.body;
    }
    await delay(250);
  }
  throw new Error(
    `${subject} expected ${statuses.join("/")} and last returned ${lastStatus ?? "no response"}`,
  );
}

function json<T>(body: string, subject: string): T {
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error(`${subject} returned invalid JSON`);
  }
}

function expectStatus(
  response: IngressResponse,
  status: number,
  operation: string,
) {
  check(response.status === status, `${operation} returned ${response.status}`);
  return response;
}

function browserSession(port: number, issuer: string, ca: Buffer) {
  const cookies = new Map<string, Map<string, string>>();
  function setCookie(path: string, name: string, value: string) {
    const scoped = cookies.get(path) ?? new Map<string, string>();
    if (value) {
      scoped.set(name, value);
    } else {
      scoped.delete(name);
    }
    cookies.set(path, scoped);
  }
  return {
    session: () => cookies.get("/")?.get("sid"),
    replaceSession: (value: string) => setCookie("/", "sid", value),
    async visit(path: string, data?: object) {
      const location = new URL(path, issuer);
      check(
        location.origin === issuer,
        "Unexpected browser continuation origin",
      );
      if (/^\/oauth\/consent\/[A-Za-z0-9_-]+$/u.test(location.pathname)) {
        location.pathname += "/decision";
      }
      const cookie = [...cookies]
        .filter(
          ([scope]) =>
            location.pathname === scope ||
            location.pathname.startsWith(
              scope.endsWith("/") ? scope : scope + "/",
            ),
        )
        .flatMap(([, values]) =>
          [...values].map(([name, value]) => `${name}=${value}`),
        )
        .join("; ");
      const response = await probe(
        port,
        location.pathname + location.search,
        ca,
        {
          headers: {
            cookie,
            ...(data
              ? { "content-type": "application/json", origin: issuer }
              : {}),
          },
          ...(data ? { body: JSON.stringify(data) } : {}),
        },
      );
      for (const raw of response.headers["set-cookie"] ?? []) {
        const [pair, ...attributes] = raw.split(";");
        const separator = pair?.indexOf("=") ?? -1;
        const scope = attributes
          .map((value) => value.trim())
          .find((value) => /^path=/iu.test(value));
        if (pair && separator > 0) {
          setCookie(
            scope?.slice(5) ?? location.pathname.replace(/\/[^/]*$/u, ""),
            pair.slice(0, separator),
            pair.slice(separator + 1),
          );
        }
      }
      return response;
    },
  };
}

const redirect = "https://client.example.test/callback";
const clientId = "runtime-smoke-client";
const username = "oauthsmoke";
const scopes = ["notifications.preferences.read", "account.read"] as const;

function postgres(statement: string) {
  return dockerValue([
    ...composeArgs,
    "exec",
    "-T",
    "postgres",
    "psql",
    "--no-psqlrc",
    "-qAt",
    "-U",
    "architecture",
    "-d",
    "architecture",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    statement,
  ]);
}

function seedOAuthClient() {
  const policies = JSON.stringify([
    { resourceId: "mcp", required: [scopes[0]], optional: [scopes[1]] },
  ]);
  postgres(`insert into iam_delegated_clients (id, public_id, display_name, redirect_uris, enabled, revision, policies)
    values ('${randomUUID()}', '${clientId}', 'Runtime smoke client', array['${redirect}'], true, 1, '${policies}')`);
}

function grantFactStatus() {
  return postgres(
    "select status from messaging_outbox where topic = 'iam.delegated-grant-created'",
  );
}

function oauthJourney(port: number, issuer: string, ca: Buffer) {
  const resource = issuer + "/mcp";
  const browser = browserSession(port, issuer, ca);
  const password = "Sm0ke$" + inputKey();
  const login = { kind: "username", value: username };
  const signIn = { login, password };

  function authorize() {
    const verifier = inputKey();
    const state = inputKey();
    const request = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: "code",
      scope: scopes.join(" "),
      resource,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      state,
    });
    return { path: "/auth?" + request, verifier, state };
  }
  function interaction(response: IngressResponse, subject: string) {
    expectStatus(response, 303, subject);
    const location = response.headers.location;
    check(
      location && /^\/oauth\/consent\/[A-Za-z0-9_-]+$/u.test(location),
      `${subject} did not redirect to consent`,
    );
    return location;
  }
  function continuation(response: IngressResponse, subject: string) {
    expectStatus(response, 200, subject);
    const next = json<{ location?: string }>(response.body, subject).location;
    check(
      typeof next === "string" && new URL(next, issuer).origin === issuer,
      `${subject} omitted the continuation`,
    );
    return next;
  }
  async function consentPath(
    auth: ReturnType<typeof authorize>,
    needsSignUp = false,
  ) {
    const loginPath = interaction(
      await browser.visit(auth.path),
      "Authorization",
    );
    if (needsSignUp) {
      const next = continuation(
        await browser.visit(loginPath),
        "First-party sign-in continuation",
      );
      check(
        next.startsWith("/signin?continue="),
        "Authorization failed to offer first-party sign-in",
      );
      expectStatus(
        await browser.visit("/v1/iam/signup", {
          ...signIn,
          passwordConfirmation: password,
        }),
        201,
        "First-party sign-up",
      );
      const signedIn = expectStatus(
        await browser.visit("/v1/iam/signin", signIn),
        204,
        "First-party sign-in",
      );
      check(
        signedIn.headers["set-cookie"]?.some(
          (value) =>
            /^sid=/u.test(value) &&
            /;\s*secure(?:;|$)/iu.test(value) &&
            /;\s*httponly(?:;|$)/iu.test(value),
        ),
        "First-party sign-in did not set a secure HTTP-only session cookie",
      );
    }
    const loginResult = continuation(
      await browser.visit(loginPath, { confirm: true }),
      "First-party login confirmation",
    );
    const consent = interaction(
      await browser.visit(loginResult),
      "Login resume",
    );
    const response = expectStatus(
      await browser.visit(consent),
      200,
      "Consent retrieval",
    );
    const body = json<{
      phase?: string;
      resourceUri?: string;
      accountLabel?: string;
    }>(response.body, "Consent");
    check(
      body.phase === "consent" &&
        body.resourceUri === resource &&
        body.accountLabel === username,
      "Consent did not bind the signed-in account and MCP resource",
    );
    return consent;
  }
  async function issueCode(needsSignUp = false) {
    const auth = authorize();
    const consent = await consentPath(auth, needsSignUp);
    if (needsSignUp) {
      const originalSession = browser.session();
      check(originalSession, "Missing authorized first-party session");
      const other = browserSession(port, issuer, ca);
      expectStatus(
        await other.visit("/v1/iam/signin", signIn),
        204,
        "Separate first-party sign-in",
      );
      const otherSession = other.session();
      check(
        otherSession && otherSession !== originalSession,
        "Separate login did not establish a separate session",
      );
      browser.replaceSession(otherSession);
      expectStatus(
        await browser.visit(consent, { selected: scopes }),
        403,
        "Consent from a different session",
      );
      browser.replaceSession(originalSession);
    }
    const accepted = continuation(
      await browser.visit(consent, { selected: scopes }),
      "Consent approval",
    );
    const resumed = expectStatus(
      await browser.visit(accepted),
      303,
      "Consent resume",
    );
    const location = resumed.headers.location;
    check(location, "Consent omitted the callback");
    const callback = new URL(location);
    check(
      callback.origin + callback.pathname === redirect &&
        callback.searchParams.get("state") === auth.state &&
        callback.searchParams.get("iss") === issuer,
      "Callback issuer, state or redirect changed",
    );
    const code = callback.searchParams.get("code");
    check(code, "Consent omitted the authorization code");
    return { code, verifier: auth.verifier };
  }
  function token(values: Record<string, string>) {
    return probe(port, "/token", ca, {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        resource,
        ...values,
      }).toString(),
    });
  }
  function tokens(response: IngressResponse, subject: string) {
    expectStatus(response, 200, subject);
    const body = json<{
      access_token?: string;
      refresh_token?: string;
      token_type?: string;
      scope?: string;
    }>(response.body, subject);
    check(
      typeof body.access_token === "string" &&
        body.access_token.length > 0 &&
        typeof body.refresh_token === "string" &&
        body.refresh_token.length > 0 &&
        body.token_type === "Bearer" &&
        scopes.every((scope) => body.scope?.split(" ").includes(scope)),
      `${subject} returned an invalid token response`,
    );
    return { access: body.access_token, refresh: body.refresh_token };
  }
  function refreshRequest(refresh: string) {
    return token({ grant_type: "refresh_token", refresh_token: refresh });
  }
  function mcpRequest(access: string) {
    return probe(port, "/mcp", ca, {
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${access}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_my_account" },
      }),
    });
  }
  return {
    issueCode,
    pendingConsent: async () => consentPath(authorize()),
    visit: browser.visit,
    exchange: async (
      code: Awaited<ReturnType<typeof issueCode>>,
      subject: string,
    ) =>
      tokens(
        await token({
          grant_type: "authorization_code",
          code: code.code,
          redirect_uri: redirect,
          code_verifier: code.verifier,
        }),
        subject,
      ),
    refresh: async (previous: string, subject: string) => {
      const issued = tokens(await refreshRequest(previous), subject);
      check(
        issued.refresh !== previous,
        `${subject} did not rotate the refresh token`,
      );
      return issued;
    },
    refreshRequest,
    mcpRequest,
    checkMcp: async (access: string, subject: string) => {
      const response = expectStatus(await mcpRequest(access), 200, subject);
      const wire = json<{
        result?: { structuredContent?: { identifier?: string } };
      }>(
        /^data: (\{.*\})$/mu.exec(response.body)?.[1] ?? response.body,
        subject,
      );
      check(
        wire.result?.structuredContent?.identifier === username,
        `${subject} did not resolve the token's account`,
      );
    },
  };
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

  seedOAuthClient();
  const journey = oauthJourney(port, issuer, ca);
  compose(["stop", "worker"]);
  const apiDownCode = await journey.issueCode(true);
  const redisDownCode = await journey.issueCode();
  const pendingConsent = await journey.pendingConsent();
  check(
    grantFactStatus() === "pending",
    "Committed grant fact was not retained while Worker was stopped",
  );
  compose(["up", "-d", "--no-build", "--no-deps", "worker"]);
  const factDeadline = performance.now() + 15_000;
  while (
    grantFactStatus() !== "published" &&
    performance.now() < factDeadline
  ) {
    await delay(350);
  }
  check(
    grantFactStatus() === "published",
    "Restarted Worker did not consume the committed grant fact",
  );
  console.log(
    "First-party sign-up, sign-in and session-bound consent succeeded; a stopped Worker retained the committed grant fact",
  );

  const apiContainer = container("api");
  compose(["stop", "api"]);
  await waitForRoute(port, capabilities, ca, [502, 504]);
  await waitForRoute(port, discovery, ca);
  await waitForRoute(port, "/", ca);
  await waitForRoute(port, consentPage, ca);
  const exchanged = await journey.exchange(
    apiDownCode,
    "PKCE exchange with API stopped",
  );
  const rotated = await journey.refresh(
    exchanged.refresh,
    "Refresh with API stopped",
  );
  await replaceRuntime("api", apiContainer, capabilities);
  console.log(
    "OAuth exchanged the PKCE code and rotated its refresh token while API was stopped",
  );

  const oauthContainer = container("oauth");
  compose(["stop", "oauth"]);
  await waitForRoute(port, discovery, ca, [502, 504]);
  await waitForRoute(port, capabilities, ca);
  await waitForRoute(port, "/", ca);
  await waitForRoute(port, consentPage, ca);
  await journey.checkMcp(rotated.access, "MCP tools/call with OAuth stopped");
  await replaceRuntime("oauth", oauthContainer, discovery);
  console.log(
    "MCP tools/call admitted the existing credential while OAuth was stopped",
  );

  compose(["stop", "redis"]);
  const redisExchanged = await journey.exchange(
    redisDownCode,
    "PKCE exchange with Redis stopped",
  );
  const redisRotated = await journey.refresh(
    redisExchanged.refresh,
    "Refresh with Redis stopped",
  );
  await journey.checkMcp(
    redisRotated.access,
    "MCP tools/call with Redis stopped",
  );
  await waitForResponse(
    () => journey.visit(pendingConsent),
    "Bound consent with Redis stopped",
    [503],
  );
  compose(["up", "-d", "--wait", "--no-build", "--no-deps", "redis"]);
  await waitForResponse(
    () => journey.visit(pendingConsent),
    "Bound consent after Redis recovery",
  );
  console.log(
    "Redis outage affected interactive consent only; the bound interaction recovered",
  );

  compose(["stop", "postgres"]);
  const [unavailableToken, unavailableMcp] = await Promise.all([
    journey.refreshRequest(redisRotated.refresh),
    journey.mcpRequest(redisRotated.access),
  ]);
  check(
    [502, 503, 504].includes(unavailableToken.status),
    `OAuth database failure returned ${unavailableToken.status}`,
  );
  check(
    [500, 502, 503, 504].includes(unavailableMcp.status),
    `MCP database failure returned ${unavailableMcp.status}`,
  );
  compose(["up", "-d", "--wait", "--no-build", "--no-deps", "postgres"]);
  await waitForResponse(
    () => journey.mcpRequest(redisRotated.access),
    "MCP database recovery",
  );
  const recovered = await journey.refresh(
    redisRotated.refresh,
    "Refresh after PostgreSQL recovery",
  );
  await journey.checkMcp(
    recovered.access,
    "MCP tools/call after PostgreSQL recovery",
  );
  console.log(
    "PostgreSQL loss failed closed for token refresh and MCP, with recovery after restart",
  );

  async function replaceRuntime(
    service: string,
    original: string,
    route: string,
  ) {
    compose(["rm", "-f", service]);
    compose(["up", "-d", "--no-build", "--no-deps", service]);
    check(
      container(service) !== original,
      "Expected replacement " + service + " container",
    );
    await waitForRoute(port, route, ca);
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
