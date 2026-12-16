import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import { request } from "node:https";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  Client,
  type FetchLike,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthTokens,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";

import {
  newSecrets,
  newSettings,
  projectEnvironment,
  rawEnvironment,
} from "./installation-config.ts";

const project = "oauth-smoke-" + randomBytes(6).toString("hex");
const scratch = mkdtempSync(join(tmpdir(), project + "-"));
const override = join(scratch, "compose.yml");
const envFile = join(scratch, "empty.env");
const gatewayIdentity = "mcp-gateway-1";
const protocolIdentity = "mcp-protocol-1";
const smokeSubnet = "10.240." + randomBytes(1)[0];
const ingressWebIp = smokeSubnet + ".2";
const ingressGatewayIp = smokeSubnet + ".3";
const exchangeGatewayIp = smokeSubnet + ".18";
const exchangeProtocolIp = smokeSubnet + ".19";
const gatewayTlsDirectory = join(scratch, "gateway-tls");
const protocolTlsDirectory = join(scratch, "protocol-tls");
const workloadCa = join(scratch, "workload-ca.pem");
const workloadCaKey = join(scratch, "workload-ca-key.pem");
const developmentPorts = [
  ["postgres", [5432]],
  ["redis", [6379]],
  ["mailpit", [1025, 8025]],
] as const;
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(?:NOLIA_|DELEGATED_|COMPOSE_|MCP_)/iu.test(name),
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

function projectFixtureConfiguration() {
  const settings = newSettings(project, "default");
  settings.ports.web = Number(env["NOLIA_WEB_PORT"] ?? 5173);
  settings.issuer = Boolean(env["DELEGATED_OAUTH_ISSUER"]);
  settings.mcp = settings.issuer;
  const secrets = newSecrets();
  for (const [login, variable] of [
    ["owner", "NOLIA_PREPARATION_DATABASE_PASSWORD"],
    ["api", "NOLIA_API_DATABASE_PASSWORD"],
    ["oauth", "NOLIA_OAUTH_DATABASE_PASSWORD"],
    ["worker", "NOLIA_WORKER_DATABASE_PASSWORD"],
    ["gateway", "NOLIA_MCP_GATEWAY_DATABASE_PASSWORD"],
  ] as const) {
    secrets.passwords[login] =
      env[variable] ?? "fixture-uninitialized-" + login;
  }
  secrets.encryptionKey =
    env["NOLIA_API_ENCRYPTION_KEY"] ?? "fixture-uninitialized-encryption-key";
  if (settings.issuer) {
    secrets.oauth = {
      ...JSON.parse(env["DELEGATED_OAUTH_CONFIG"] ?? "{}"),
      accessTokenKeys: JSON.parse(
        env["DELEGATED_OAUTH_ACCESS_TOKEN_KEYS"] ?? "[]",
      ),
    };
  }
  const projection = projectEnvironment(settings, secrets);
  for (const name of ["api", "oauth"] as const) {
    projection[name]["TRUSTED_WEB_ADDRESS"] =
      env["NOLIA_WEB_ADDRESS"] ?? "172.31.252.2";
  }
  if (settings.mcp) {
    projection["mcp-gateway"]["MCP_GATEWAY_CONFIG"] =
      env["MCP_GATEWAY_CONFIG"] ?? "";
    projection["mcp"]["MCP_PROTOCOL_CONFIG"] = env["MCP_PROTOCOL_CONFIG"] ?? "";
  }
  for (const [name, values] of Object.entries(projection)) {
    writeFileSync(join(scratch, name + ".env"), rawEnvironment(values), {
      mode: 0o600,
    });
  }
  Object.assign(env, {
    NOLIA_GENERATION_DIR: scratch.replaceAll("\\", "/"),
    NOLIA_POSTGRES_VOLUME: project + "_postgres-data",
    NOLIA_REDIS_VOLUME: project + "_redis-data",
    NOLIA_CADDY_VOLUME: project + "_web-caddy-data",
    NOLIA_CREDENTIAL_UID: String(process.getuid?.() || 65532),
    NOLIA_CREDENTIAL_GID: String(process.getgid?.() || 65532),
  });
}
function compose(args: string[]) {
  projectFixtureConfiguration();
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

function openssl(args: string[]) {
  execFileSync(process.env["OAUTH_SMOKE_OPENSSL"] ?? "openssl", args, {
    stdio: "ignore",
  });
}

function configureCompose() {
  writeFileSync(envFile, "");
  writeFileSync(
    override,
    [
      "services:",
      ...developmentPorts.flatMap(([service, ports]) => [
        "  " + service + ":",
        "    ports: !override " +
          JSON.stringify(ports.map((port) => `127.0.0.1::${port}`)),
      ]),
      "  mcp:",
      '    extra_hosts: ["fixture-host-gateway:host-gateway"]',
      "",
    ].join("\n"),
  );
}

function availableWebPort() {
  return new Promise<number>((resolve, reject) => {
    const listener = createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address();
      listener.close((error) => {
        if (error || !address || typeof address === "string") {
          reject(error ?? new Error("Missing local fixture port"));
          return;
        }
        resolve(address.port);
      });
    });
  });
}

async function webTrustRoot() {
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    try {
      return execFileSync(
        "docker",
        [
          ...composeArgs,
          "exec",
          "-T",
          "web",
          "cat",
          "/data/caddy/pki/authorities/local/root.crt",
        ],
        { env, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch {
      await delay(250);
    }
  }
  throw new Error("Web CA did not become available");
}

function makeMcpWorkloadCertificates() {
  openssl([
    "req",
    "-new",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=Disposable MCP smoke CA",
    "-keyout",
    workloadCaKey,
    "-out",
    workloadCa,
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  ]);
  for (const [identity, directory] of [
    [gatewayIdentity, gatewayTlsDirectory],
    [protocolIdentity, protocolTlsDirectory],
  ] as const) {
    mkdirSync(directory);
    writeFileSync(join(directory, "ca.pem"), readFileSync(workloadCa));
    issueMcpLeaf(identity, directory);
  }
}

function issueMcpLeaf(identity: string, directory: string) {
  const requestFile = join(scratch, identity + ".csr");
  const extFile = join(scratch, identity + ".ext");
  const leafKey = join(directory, "key.pem");
  openssl([
    "req",
    "-new",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-subj",
    "/CN=" + identity,
    "-keyout",
    leafKey,
    "-out",
    requestFile,
  ]);
  writeFileSync(
    extFile,
    [
      "basicConstraints=critical,CA:FALSE",
      "keyUsage=critical,digitalSignature",
      "extendedKeyUsage=clientAuth,serverAuth",
      "subjectAltName=DNS:" + identity,
      "",
    ].join("\n"),
  );
  openssl([
    "x509",
    "-req",
    "-in",
    requestFile,
    "-CA",
    workloadCa,
    "-CAkey",
    workloadCaKey,
    "-set_serial",
    "0x" + randomBytes(16).toString("hex"),
    "-days",
    "1",
    "-extfile",
    extFile,
    "-out",
    join(directory, "cert.pem"),
  ]);
  // The test-only directory is private on the host. A different container
  // UID needs to read its own bind-mounted disposable leaf key.
  chmodSync(leafKey, 0o644);
}

function probe(
  port: number,
  path: string,
  ca: Buffer,
  payload?: {
    readonly headers?: OutgoingHttpHeaders;
    readonly body?: string;
    readonly chunked?: boolean;
    readonly trailers?: Record<string, string>;
    readonly method?: string;
    readonly signal?: AbortSignal;
  },
) {
  return new Promise<{
    status: number;
    body: string;
    headers: IncomingHttpHeaders;
  }>((resolve, reject) => {
    const pending = request(
      {
        host: "127.0.0.1",
        servername: "localhost",
        port,
        path,
        ca,
        method:
          payload?.method ?? (payload?.body !== undefined ? "POST" : "GET"),
        signal: payload?.signal,
        headers: { host: `localhost:${port}`, ...payload?.headers },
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
    if (payload?.chunked && payload.body !== undefined) {
      pending.write(payload.body);
      if (payload.trailers) {
        pending.addTrailers(payload.trailers);
      }
      pending.end();
    } else {
      pending.end(payload?.body);
    }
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
const scopes = [
  "notifications.preferences.read",
  "account.read",
  "notifications.preferences.write",
] as const;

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
    { resourceId: "mcp", required: [scopes[0]], optional: scopes.slice(1) },
  ]);
  postgres(`insert into iam_delegated_clients (id, public_id, display_name, redirect_uris, enabled, revision, policies)
    values ('${randomUUID()}', '${clientId}', 'Runtime smoke client', array['${redirect}'], true, 1, '${policies}')`);
}

function grantFactStatus() {
  return postgres(
    "select status from messaging_outbox where topic = 'iam.delegated-grant-created'",
  );
}

const preferenceRead = "notifications.preferences.read";
const accountRead = "account.read";

async function verifySdkOAuthJourney(options: {
  resource: URL;
  clientId: string;
  redirect: string;
  fetch: FetchLike;
  consent: (authorization: URL, scopes: string[]) => Promise<URL>;
}) {
  let authorization: URL | undefined;
  let discovery: OAuthDiscoveryState | undefined;
  let state = "";
  let verifier = "";
  let tokens: StoredOAuthTokens | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: options.redirect,
    clientMetadata: {
      redirect_uris: [options.redirect],
      token_endpoint_auth_method: "none",
    },
    clientInformation: () => ({ client_id: options.clientId }),
    state: () => (state = randomBytes(24).toString("base64url")),
    redirectToAuthorization: (url) => {
      authorization = url;
    },
    saveDiscoveryState: (value) => {
      discovery = value;
    },
    discoveryState: () => discovery,
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
    saveTokens: (value) => {
      tokens = value;
    },
    tokens: () => tokens,
  };

  const transport = () =>
    new StreamableHTTPClientTransport(options.resource, {
      authProvider: provider,
      fetch: options.fetch,
    });
  const client = () => new Client({ name: "Runtime smoke", version: "1.0.0" });
  async function completeAuthorization(
    pending: StreamableHTTPClientTransport,
    scopes: string[],
  ) {
    const request = authorization;
    assert(request, "SDK did not start OAuth authorization");
    authorization = undefined;
    assert.equal(request.origin, options.resource.origin);
    assert.equal(request.searchParams.get("resource"), options.resource.href);
    assert.equal(request.searchParams.get("code_challenge_method"), "S256");
    assert.deepEqual(
      new Set(request.searchParams.get("scope")?.split(" ")),
      new Set(scopes),
    );
    const callback = await options.consent(request, scopes);
    assert.equal(callback.searchParams.get("state"), state);
    await pending.finishAuth(callback.searchParams);
    assert.deepEqual(new Set(tokens?.scope?.split(" ")), new Set(scopes));
  }

  const anonymous = client();
  const first = transport();
  try {
    await assert.rejects(anonymous.connect(first), UnauthorizedError);
    assert.equal(discovery?.resourceMetadata?.resource, options.resource.href);
    assert.deepEqual(discovery?.resourceMetadata?.scopes_supported, [
      preferenceRead,
    ]);
    assert.equal(
      discovery?.authorizationServerMetadata?.issuer,
      options.resource.origin,
    );
    await completeAuthorization(first, [preferenceRead]);
  } finally {
    await anonymous.close();
  }

  const authorized = client();
  const session = transport();
  try {
    await authorized.connect(session);
    const listed = await authorized.listTools();
    assert(
      listed.tools.some(({ name }) => name === "get_notification_preferences"),
    );
    const preferences = await authorized.callTool({
      name: "get_notification_preferences",
      arguments: {},
    });
    assert(!preferences.isError);
    const snapshot = preferences.structuredContent;
    assert(snapshot && typeof snapshot === "object" && "canChange" in snapshot);
    assert.equal(snapshot.canChange, false);

    const account = { name: "get_my_account", arguments: {} };
    await assert.rejects(authorized.callTool(account), UnauthorizedError);
    await completeAuthorization(session, [preferenceRead, accountRead]);
    const summary = await authorized.callTool(account);
    assert(!summary.isError);
    const subject = summary.structuredContent;
    assert(subject && typeof subject === "object" && "identifier" in subject);
    assert.equal(typeof subject.identifier, "string");
  } finally {
    await authorized.close();
  }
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
  async function consentPath(path: string, needsSignUp = false) {
    const loginPath = interaction(await browser.visit(path), "Authorization");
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
    const consent = await consentPath(auth.path, needsSignUp);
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
    const callback = await completeConsent(consent, scopes);
    check(
      callback.searchParams.get("state") === auth.state,
      "Callback state changed",
    );
    const code = callback.searchParams.get("code");
    check(code, "Consent omitted the authorization code");
    return { code, verifier: auth.verifier };
  }
  async function completeConsent(consent: string, selected: readonly string[]) {
    const accepted = continuation(
      await browser.visit(consent, { selected }),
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
        callback.searchParams.get("iss") === issuer,
      "Callback issuer or redirect changed",
    );
    return callback;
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
  function mcpRequest(
    access: string,
    name = "get_my_account",
    args?: Record<string, unknown>,
  ) {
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
        params: { name, ...(args && { arguments: args }) },
      }),
    });
  }
  async function checkMcpReception(access: string) {
    const marker = "SYNTHETIC_MCP_TRAILER_304";
    const payload = {
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${access}`,
        cookie: `session=${marker}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_my_account" },
      }),
      chunked: true,
    };
    const ordinary = await probe(port, "/mcp", ca, payload);
    check(
      mcpResult<{ identifier?: string }>(ordinary, "Chunked MCP body")
        .identifier === username,
      "MCP did not admit the original bearer on a trailer-free chunked request",
    );
    const trailed = expectStatus(
      await probe(port, "/mcp", ca, {
        ...payload,
        headers: { ...payload.headers, trailer: "Cookie" },
        trailers: { Cookie: `session=${marker}` },
      }),
      400,
      "HTTP/1.1 Cookie trailer received by Gateway",
    );
    const rejection = json<{
      id?: unknown;
      error?: { code?: number; message?: string };
    }>(trailed.body, "MCP trailer rejection");
    check(
      !trailed.headers["www-authenticate"] &&
        rejection.id === null &&
        rejection.error?.code === -32600 &&
        rejection.error.message === "Invalid MCP request" &&
        !trailed.body.includes(marker),
      "MCP trailer rejection differed from the sanitized protocol outcome",
    );
    for (const service of ["web", "mcp-gateway", "mcp"]) {
      const { stdout, stderr, status } = spawnSync(
        "docker",
        ["logs", container(service)],
        { env, encoding: "utf8", timeout: 8_000 },
      );
      check(
        status === 0 && !stdout.includes(marker) && !stderr.includes(marker),
        `A trailer marker reached ${service} diagnostics`,
      );
    }
    console.log(
      "MCP admitted a trailer-free chunked request and safely rejected a received Cookie trailer",
    );
  }
  function mcpResult<T>(response: IngressResponse, subject: string) {
    expectStatus(response, 200, subject);
    const wire = json<{ result?: { structuredContent?: T } }>(
      /^data: (\{.*\})$/mu.exec(response.body)?.[1] ?? response.body,
      subject,
    );
    check(wire.result?.structuredContent, `${subject} returned no result`);
    return wire.result.structuredContent;
  }
  return {
    issueCode,
    pendingConsent: async () => consentPath(authorize().path),
    verifySdkOAuth: () =>
      verifySdkOAuthJourney({
        resource: new URL(resource),
        clientId,
        redirect,
        consent: async (authorization, scopes) =>
          completeConsent(await consentPath(authorization.href), scopes),
        fetch: async (input, init) => {
          const request = new Request(input, init);
          const url = new URL(request.url);
          check(url.origin === issuer, "SDK requested an unexpected origin");
          const response = await probe(port, url.pathname + url.search, ca, {
            method: request.method,
            signal: request.signal,
            headers: Object.fromEntries(request.headers),
            ...(request.body ? { body: await request.text() } : {}),
          });
          const headers = new Headers();
          for (const [name, values] of Object.entries(response.headers)) {
            for (const value of Array.isArray(values) ? values : [values]) {
              if (value !== undefined) {
                headers.append(name, value);
              }
            }
          }
          return new Response(response.body || null, {
            status: response.status,
            headers,
          });
        },
      }),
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
    checkMcpReception,
    checkMcp: async (access: string, subject: string) => {
      const summary = mcpResult<{ identifier?: string }>(
        await mcpRequest(access),
        subject,
      );
      check(
        summary.identifier === username,
        `${subject} did not resolve the token's account`,
      );
    },
    setEmailPreference: async (access: string, enabled: boolean) => {
      const preference = mcpResult<{ channel?: string; enabled?: boolean }>(
        await mcpRequest(access, "set_notification_preference", {
          channel: "email",
          enabled,
        }),
        "Desired notification preference",
      );
      check(
        preference.channel === "email" && preference.enabled === enabled,
        "MCP did not confirm the requested preference",
      );
    },
    checkPreferences: async (access: string, emailEnabled: boolean) => {
      const snapshot = mcpResult<{
        canChange?: boolean;
        preferences?: { channel: string; enabled: boolean }[];
      }>(
        await mcpRequest(access, "get_notification_preferences"),
        "Read preferences",
      );
      check(
        snapshot.canChange === true &&
          snapshot.preferences?.length === 3 &&
          snapshot.preferences.some(
            ({ channel, enabled }) =>
              channel === "email" && enabled === emailEnabled,
          ) &&
          ["slack", "sms"].every((expected) =>
            snapshot.preferences?.some(
              ({ channel, enabled }) => channel === expected && enabled,
            ),
          ),
        "MCP preferences were missing or differed from the confirmed state",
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

async function checkMcpContainerIsolation() {
  const gateway = environmentNames("mcp-gateway");
  const host = environmentNames("mcp");
  check(
    gateway.has("MCP_GATEWAY_DATABASE_PASSWORD") &&
      gateway.has("DELEGATED_OAUTH_ACCESS_TOKEN_KEYS") &&
      !gateway.has("DELEGATED_OAUTH_CONFIG") &&
      !gateway.has("PREPARATION_DATABASE_PASSWORD") &&
      !gateway.has("REDIS_HOST") &&
      !gateway.has("SMTP_PASSWORD"),
    "Gateway environment exceeded its credential boundary",
  );
  check(
    host.has("MCP_PROTOCOL_CONFIG") &&
      [...host].every(
        (name) =>
          !/DATABASE|DELEGATED|REDIS|SMTP|TOKEN_KEYS|PREPARATION|MCP_GATEWAY/iu.test(
            name,
          ),
      ),
    "Protocol runtime received a privileged credential or service setting",
  );
  const hostId = container("mcp");
  const gatewayId = container("mcp-gateway");
  const networks = JSON.parse(
    dockerValue([
      "inspect",
      "--format",
      "{{json .NetworkSettings.Networks}}",
      hostId,
    ]),
  ) as Record<string, { NetworkID: string }>;
  const exchange = networks[project + "_mcp-exchange"];
  check(
    Object.keys(networks).length === 1 && exchange,
    "Protocol runtime joined a network beyond its private exchange",
  );
  check(
    dockerValue([
      "network",
      "inspect",
      "--format",
      "{{.Internal}}",
      exchange.NetworkID,
    ]) === "true",
    "MCP exchange network permits external routing",
  );
  for (const id of [gatewayId, hostId]) {
    const hardened = dockerValue([
      "inspect",
      "--format",
      "{{.HostConfig.ReadonlyRootfs}}/{{len .HostConfig.PortBindings}}/{{.HostConfig.PidsLimit}}",
      id,
    ]);
    check(
      hardened === "true/0/128",
      "MCP container is exposed or missing limits",
    );
  }
  const blocked = [...developmentPorts, ["oauth", [3001]]] as const;
  const endpoints = blocked.flatMap(([service, ports]) => {
    const ips = dockerValue([
      "inspect",
      "--format",
      "{{range .NetworkSettings.Networks}}{{println .IPAddress}}{{end}}",
      container(service),
    ])
      .split(/\r?\n/u)
      .filter(Boolean);
    check(ips.length > 0, "Missing runtime IP on disposable network");
    return ips.flatMap((ip) => ports.map((port) => [ip, port] as const));
  });
  const publishedPorts = developmentPorts.flatMap(([service, ports]) =>
    ports.map((port) => {
      const binding = dockerValue([
        ...composeArgs,
        "port",
        service,
        String(port),
      ]);
      const match = /^127\.0\.0\.1:(\d+)$/u.exec(binding);
      check(
        match,
        `${service}:${port} was not published on disposable loopback`,
      );
      return Number(match[1]);
    }),
  );
  await Promise.all(
    publishedPorts.map(
      (port) =>
        new Promise<void>((complete, fail) => {
          const socket = createConnection({
            host: "127.0.0.1",
            port,
            signal: AbortSignal.timeout(1000),
          });
          socket.once("error", fail);
          socket.once("connect", () => {
            socket.destroy();
            complete();
          });
        }),
    ),
  );
  const hostPaths = [
    "fixture-host-gateway",
    "host.docker.internal",
    "gateway.docker.internal",
  ];
  check(
    dockerValue([
      "exec",
      hostId,
      "/nodejs/bin/node",
      "--eval",
      `const { createConnection } = require("node:net");
       const { lookup } = require("node:dns/promises");
       const endpoints = JSON.parse(process.argv[1]);
       const assertHostGateway = lookup("fixture-host-gateway").then(() => true, () => false);
       const probes = Promise.all(endpoints.map(([host, port]) => new Promise(resolve => {
         const socket = createConnection({ host, port, signal: AbortSignal.timeout(500) });
         const finish = reachable => { socket.destroy(); resolve(reachable); };
         socket.once("connect", () => finish(true));
         socket.once("error", () => finish(false));
       })));
       Promise.all([assertHostGateway, probes]).then(([resolved, results]) => {
         console.log(JSON.stringify({ resolved, reachable: endpoints.filter((_, index) => results[index]) }));
       });`,
      JSON.stringify([
        ...endpoints,
        [ingressGatewayIp, 3002],
        ...hostPaths.flatMap((host) =>
          publishedPorts.map((port) => [host, port]),
        ),
      ]),
    ]) === '{"resolved":true,"reachable":[]}',
    "Protocol runtime reached a disallowed endpoint or could not resolve the explicit Docker host-gateway alias",
  );
  console.log(
    `MCP isolation verified reachable loopback publications (${publishedPorts.length}) and blocked access via ${hostPaths.join(", ")} from the protocol container`,
  );
}

async function checkMcpAppBudget(port: number, ca: Buffer) {
  const uri = "ui://architecture-web/account-preferences.html";
  const version = "2026-07-28";
  for (const [label, modern, expectedType] of [
    ["legacy SSE", false, "text/event-stream"],
    ["modern JSON", true, "application/json"],
  ] as const) {
    const response = expectStatus(
      await probe(port, "/mcp", ca, {
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(modern && {
            "mcp-protocol-version": version,
            "mcp-method": "resources/read",
            "mcp-name": `=?base64?${Buffer.from(uri).toString("base64")}?=`,
          }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "resources/read",
          params: {
            uri,
            ...(modern && {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": version,
                "io.modelcontextprotocol/clientInfo": {
                  name: "Compose smoke",
                  version: "1.0.0",
                },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            }),
          },
        }),
      }),
      200,
      "MCP App resource " + label,
    );
    const wire = json<{
      result?: { contents?: { uri?: string; text?: string }[] };
    }>(
      /^data: (\{.*\})$/mu.exec(response.body)?.[1] ?? response.body,
      "MCP App wire response",
    );
    const app = wire.result?.contents?.[0];
    const bytes = Buffer.byteLength(response.body);
    check(
      response.headers["content-type"]?.startsWith(expectedType) &&
        app?.uri === uri &&
        typeof app.text === "string" &&
        app.text.includes("<html") &&
        bytes <= 1024 * 1024,
      "MCP App response did not contain the expected artifact within budget",
    );
    console.log(
      `MCP App ${label}: ${bytes} response bytes through Web ingress`,
    );
  }
}

async function smoke() {
  configureCompose();
  makeMcpWorkloadCertificates();
  Object.assign(env, {
    NOLIA_IMAGE_TAG: project,
    NOLIA_PREPARATION_DATABASE_PASSWORD: inputKey(),
    NOLIA_API_DATABASE_PASSWORD: inputKey(),
    NOLIA_OAUTH_DATABASE_PASSWORD: inputKey(),
    NOLIA_WORKER_DATABASE_PASSWORD: inputKey(),
    NOLIA_MCP_GATEWAY_DATABASE_PASSWORD: inputKey(),
    NOLIA_API_ENCRYPTION_KEY: inputKey(),
    NOLIA_WEB_INGRESS_SUBNET: smokeSubnet + ".32/28",
    NOLIA_WEB_DYNAMIC_RANGE: smokeSubnet + ".40/29",
    NOLIA_WEB_ADDRESS: smokeSubnet + ".34",
    NOLIA_MCP_INGRESS_SUBNET: smokeSubnet + ".0/28",
    NOLIA_MCP_EXCHANGE_SUBNET: smokeSubnet + ".16/28",
    NOLIA_MCP_WEB_IP: ingressWebIp,
    NOLIA_MCP_GATEWAY_PUBLIC_IP: ingressGatewayIp,
    NOLIA_MCP_GATEWAY_PRIVATE_IP: exchangeGatewayIp,
    NOLIA_MCP_PROTOCOL_PRIVATE_IP: exchangeProtocolIp,
    NOLIA_MCP_GATEWAY_TLS_DIR: gatewayTlsDirectory,
    NOLIA_MCP_PROTOCOL_TLS_DIR: protocolTlsDirectory,
    COMPOSE_PROFILES: "mcp",
  });
  compose(["build", "api", "oauth", "worker", "web", "mcp-gateway", "mcp"]);
  for (const [image, message] of [
    ["mcp-gateway", "mcp_gateway.disabled"],
    ["mcp", "mcp.disabled"],
  ] as const) {
    check(
      dockerValue([
        "run",
        "--rm",
        "--network",
        "none",
        `architecture-web-${image}:${project}`,
      ]) === message,
      "MCP image did not disable cleanly with empty configuration",
    );
  }
  const port = await availableWebPort();
  const issuer = `https://localhost:${port}`;
  Object.assign(env, {
    NOLIA_WEB_PORT: String(port),
    NOLIA_WEB_ORIGIN: issuer,
  });
  compose(["up", "-d", "--no-build", "--no-deps", "web"]);
  const ca = await webTrustRoot();
  const tls = {
    caFile: "/run/mcp-tls/ca.pem",
    certFile: "/run/mcp-tls/cert.pem",
    keyFile: "/run/mcp-tls/key.pem",
  };
  const gatewaySettings = {
    trustedProxyAddress: ingressWebIp,
    publicListen: { address: ingressGatewayIp, port: 3002 },
    privateListen: { address: exchangeGatewayIp, port: 3003 },
    tls,
    peer: {
      identity: protocolIdentity,
      endpoint: `https://${protocolIdentity}:3004/protocol`,
    },
  };
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  Object.assign(env, {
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
    }),
    MCP_GATEWAY_CONFIG: JSON.stringify(gatewaySettings),
    MCP_PROTOCOL_CONFIG: JSON.stringify({
      issuer,
      listen: { address: exchangeProtocolIp, port: 3004 },
      tls,
      origins: [
        {
          identity: gatewayIdentity,
          endpoint: `https://${gatewayIdentity}:3003/consume`,
        },
      ],
    }),
  });
  await waitForRoute(port, "/", ca);
  console.log("Web serves HTTPS before either HTTP backend starts");

  compose([
    "up",
    "-d",
    "--no-build",
    "api",
    "oauth",
    "worker",
    "mailpit",
    "mcp-gateway",
    "mcp",
  ]);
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
    !api.has("DELEGATED_OAUTH_ACCESS_TOKEN_KEYS") &&
      oauth.has("DELEGATED_OAUTH_ACCESS_TOKEN_KEYS"),
    "API or OAuth received incorrect access-token key custody",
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
  await checkMcpContainerIsolation();
  console.log(
    "Discovery, Web consent, Gateway metadata and first-party API share the HTTPS origin",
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
  await journey.checkPreferences(rotated.access, true);
  await journey.setEmailPreference(rotated.access, false);
  await journey.checkPreferences(rotated.access, false);
  await replaceRuntime("api", apiContainer, capabilities);
  console.log(
    "OAuth exchanged the PKCE code and rotated its refresh token while API was stopped",
  );
  await journey.verifySdkOAuth();
  console.log(
    "MCP SDK discovered the retained resource and authorized only its challenged scopes",
  );

  const oauthContainer = container("oauth");
  const currentApiContainer = container("api");
  const gatewayContainer = container("mcp-gateway");
  const protocolContainer = container("mcp");
  compose(["stop", "oauth"]);
  await waitForRoute(port, discovery, ca, [502, 504]);
  await waitForRoute(port, capabilities, ca);
  await waitForRoute(port, "/", ca);
  await waitForRoute(port, consentPage, ca);
  compose(["stop", "api", "mcp", "mcp-gateway", "worker"]);
  await waitForRoute(port, capabilities, ca, [502, 504]);
  await waitForRoute(port, mcpMetadata, ca, [502, 504]);
  compose(["rm", "-f", "mcp", "mcp-gateway"]);
  compose([
    "up",
    "--no-deps",
    "--force-recreate",
    "--exit-code-from",
    "migrate",
    "migrate",
  ]);
  compose(["up", "-d", "--no-build", "--no-deps", "mcp-gateway", "mcp"]);
  check(
    container("mcp-gateway") !== gatewayContainer &&
      container("mcp") !== protocolContainer,
    "MCP pair did not cold-start as independent replacements",
  );
  await waitForResponse(
    () => journey.mcpRequest(rotated.access),
    "Existing token after cold MCP start with API and OAuth stopped",
  );
  await journey.checkMcp(
    rotated.access,
    "MCP tools/call with API and OAuth stopped",
  );
  await journey.checkMcpReception(rotated.access);
  await journey.checkPreferences(rotated.access, false);
  env["MCP_GATEWAY_CONFIG"] = JSON.stringify({
    ...gatewaySettings,
    peer: { ...gatewaySettings.peer, identity: "mcp-other-protocol" },
  });
  await restartGateway();
  const wrongPeer = expectStatus(
    await journey.mcpRequest(rotated.access),
    503,
    "Gateway verification of a peer with a different certificate SAN",
  );
  check(
    !wrongPeer.headers["www-authenticate"],
    "Peer failure returned an OAuth challenge",
  );
  env["MCP_GATEWAY_CONFIG"] = JSON.stringify(gatewaySettings);
  await restartGateway(() => {
    const leaf = join(gatewayTlsDirectory, "cert.pem");
    const previous = readFileSync(leaf);
    issueMcpLeaf(gatewayIdentity, gatewayTlsDirectory);
    check(
      !previous.equals(readFileSync(leaf)),
      "Gateway did not receive a successor leaf",
    );
  });
  await journey.checkPreferences(rotated.access, false);
  await checkMcpAppBudget(port, ca);
  console.log(
    "MCP containers after cold start and leaf rotation (CPU, memory, PIDs):",
  );
  console.log(
    dockerValue([
      "stats",
      "--no-stream",
      "--format",
      "{{.Name}} {{.CPUPerc}} {{.MemUsage}} {{.PIDs}}",
      container("mcp-gateway"),
      container("mcp"),
    ]),
  );
  await replaceRuntime("api", currentApiContainer, capabilities);
  await replaceRuntime("oauth", oauthContainer, discovery);
  compose(["up", "-d", "--no-build", "--no-deps", "worker"]);
  console.log(
    "Recreated MCP runtimes admitted the existing credential while API and OAuth were both stopped",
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

  async function restartGateway(prepare?: () => void) {
    const original = container("mcp-gateway");
    compose(["stop", "mcp-gateway"]);
    prepare?.();
    await replaceRuntime("mcp-gateway", original, mcpMetadata);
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
      for (const path of [
        override,
        envFile,
        workloadCa,
        workloadCaKey,
        ...[gatewayIdentity, protocolIdentity].flatMap((identity) => [
          join(scratch, identity + ".csr"),
          join(scratch, identity + ".ext"),
        ]),
      ]) {
        rmSync(path, { force: true });
      }
      for (const directory of [gatewayTlsDirectory, protocolTlsDirectory]) {
        for (const filename of ["key.pem", "cert.pem", "ca.pem"]) {
          rmSync(join(directory, filename), { force: true });
        }
        if (existsSync(directory)) {
          rmdirSync(directory);
        }
      }
      for (const name of [
        "postgres",
        "api",
        "oauth",
        "worker",
        "migrate",
        "web",
        "mcp-gateway",
        "mcp",
      ]) {
        rmSync(join(scratch, name + ".env"), { force: true });
      }
      rmdirSync(scratch);
    }
  }
});
