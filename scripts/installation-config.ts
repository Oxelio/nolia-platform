import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";

import {
  describe,
  type ManagedSettings,
  validSetup,
} from "../packages/shared/managed-analysis/src/config.ts";
import type { NetworkSettings } from "./installation-network.ts";
import { defaultNetwork, validateNetwork } from "./installation-network.ts";

export type Environment = Record<string, string>;
export type RuntimeEnvironments = Record<
  | "postgres"
  | "api"
  | "oauth"
  | "worker"
  | "migrate"
  | "web"
  | "mcp-gateway"
  | "mcp",
  Environment
>;
export const runtimeNames = [
  "api",
  "oauth",
  "worker",
  "mcp-gateway",
  "mcp",
  "web",
] as const;
export const loginNames = [
  "owner",
  "api",
  "oauth",
  "worker",
  "gateway",
] as const;
export type LoginName = (typeof loginNames)[number];
export interface Settings {
  version: 1;
  project: string;
  context: string;
  mode: "local" | "private";
  hostname?: string;
  managedAnalyzer?: ManagedSettings;
  desiredAnalyzer?: { kind: "ollama"; model: string };
  issuer: boolean;
  mcp: boolean;
  ports: {
    web: number;
    postgres: number;
    redis: number;
    smtp: number;
    mailpit: number;
  };
  database: string;
  users: Record<LoginName, string>;
  volumes: { postgres: string; redis: string; caddy: string };
  channels: ("email" | "slack" | "sms")[];
  mail: Record<"api" | "worker", { host: string; port: number }>;
  network: NetworkSettings;
}
export interface Secrets {
  version: 1;
  passwords: Record<LoginName, string>;
  encryptionKey: string;
  smtp: { username: string; password: string; from: string };
  workerSmtp: { username: string; password: string; from: string };
  slack?: string;
  sms?: string;
  oauth?: {
    accessTokenKeys: string[];
    cookieKeys: string[];
    artifactKeys: string[];
    bindingKeys: string[];
    jwks: { keys: Record<string, string>[] };
  };
  tunnelToken?: string;
}

export function requireCondition(value: unknown, code: string): asserts value {
  if (!value) {
    throw new Error(code);
  }
}
function object(
  value: unknown,
  keys: string[],
  code: string,
): Record<string, unknown> {
  requireCondition(
    value && typeof value === "object" && !Array.isArray(value),
    code,
  );
  requireCondition(
    Object.keys(value).every((key) => keys.includes(key)),
    code,
  );
  return value as Record<string, unknown>;
}
export function textValue(value: unknown): asserts value is string {
  requireCondition(
    typeof value === "string" &&
      value.length > 0 &&
      ![...value].some((character) => {
        const code = character.codePointAt(0) ?? 0;
        return code < 32 || code === 127;
      }),
    "INVALID_TEXT",
  );
}
function identifier(value: unknown) {
  textValue(value);
  requireCondition(
    /^[a-z_][a-z0-9_]{0,62}$/u.test(value) &&
      !value.startsWith("pg_") &&
      !["none", "public"].includes(value),
    "INVALID_DATABASE_IDENTITY",
  );
}
// Use Docker CLI's context-name grammar. The built-in "default" is selectable.
export function dockerContextName(value: unknown): string {
  requireCondition(
    typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.+-]+$/u.test(value),
    "INVALID_DOCKER_CONTEXT",
  );
  return value;
}

// The project is used both as a Docker label value and as a Compose operand.
// Reject invalid names rather than normalizing them to a different project.
export function composeProjectName(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9_-]{0,62}$/u.test(value)) {
    throw new Error("INVALID_PROJECT");
  }
  return value;
}

export function newSettings(name: string, context: string): Settings {
  const project = composeProjectName(name);
  return validateSettings({
    version: 1,
    project,
    context,
    mode: "local",
    issuer: false,
    mcp: false,
    ports: {
      web: 5173,
      postgres: 5432,
      redis: 6379,
      smtp: 1025,
      mailpit: 8025,
    },
    database: "architecture",
    users: {
      owner: "architecture",
      api: "architecture_api",
      oauth: "architecture_oauth",
      worker: "architecture_worker",
      gateway: "architecture_mcp_gateway",
    },
    volumes: {
      postgres: project + "_postgres-data",
      redis: project + "_redis-data",
      caddy: project + "_web-caddy-data",
    },
    channels: ["email"],
    network: { ...defaultNetwork },
    mail: {
      api: { host: "mailpit", port: 1025 },
      worker: { host: "mailpit", port: 1025 },
    },
  });
}
// A local name[:tag], not a registry, path, command or availability claim.
function validateDesiredAnalyzer(settings: Record<string, unknown>): void {
  if (!Object.hasOwn(settings, "desiredAnalyzer")) {
    return;
  }
  const code = "INVALID_DESIRED_ANALYZER";
  const descriptor = object(
    settings["desiredAnalyzer"],
    ["kind", "model"],
    code,
  );
  const model = descriptor["model"];
  requireCondition(
    descriptor["kind"] === "ollama" &&
      typeof model === "string" &&
      model.length <= 128 &&
      /^[A-Za-z0-9][A-Za-z0-9._-]*(?::[A-Za-z0-9][A-Za-z0-9._-]*)?$/u.test(
        model,
      ),
    code,
  );
}

export function validateSettings(value: unknown): Settings {
  const s = object(
    value,
    [
      "version",
      "project",
      "context",
      "mode",
      "hostname",
      "desiredAnalyzer",
      "managedAnalyzer",
      "issuer",
      "mcp",
      "ports",
      "database",
      "users",
      "volumes",
      "channels",
      "mail",
      "network",
    ],
    "INVALID_SETTINGS",
  );
  requireCondition(s["version"] === 1, "UNSUPPORTED_SETTINGS_VERSION");
  validateDesiredAnalyzer(s);
  if (Object.hasOwn(s, "managedAnalyzer")) {
    requireCondition(
      validSetup(s["managedAnalyzer"]),
      "INVALID_MANAGED_ANALYZER",
    );
  }
  composeProjectName(s["project"]);
  dockerContextName(s["context"]);
  requireCondition(
    s["mode"] === "local" || s["mode"] === "private",
    "INVALID_MODE",
  );
  requireCondition(
    typeof s["issuer"] === "boolean" &&
      typeof s["mcp"] === "boolean" &&
      (!s["mcp"] || s["issuer"]),
    "INVALID_FEATURES",
  );
  if (s["mode"] === "private") {
    requireCondition(
      typeof s["hostname"] === "string" &&
        s["hostname"].length <= 253 &&
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(
          s["hostname"],
        ),
      "INVALID_PRIVATE_HOSTNAME",
    );
  } else {
    requireCondition(
      s["hostname"] === undefined,
      "UNEXPECTED_PRIVATE_HOSTNAME",
    );
  }
  const ports = object(
    s["ports"],
    ["web", "postgres", "redis", "smtp", "mailpit"],
    "INVALID_PORTS",
  );
  for (const name of ["web", "postgres", "redis", "smtp", "mailpit"]) {
    requireCondition(
      Number.isInteger(ports[name]) &&
        Number(ports[name]) > 0 &&
        Number(ports[name]) <= 65535,
      "INVALID_PORTS",
    );
  }
  requireCondition(
    new Set(Object.values(ports)).size === 5 &&
      (s["mode"] !== "private" || ports["web"] === 443),
    "CONFLICTING_PORTS",
  );
  identifier(s["database"]);
  validateNetwork(s["network"]);
  const mail = object(s["mail"], ["api", "worker"], "INVALID_MAIL_PROVIDERS");
  for (const name of ["api", "worker"]) {
    const provider = object(
      mail[name],
      ["host", "port"],
      "INVALID_MAIL_PROVIDER",
    );
    textValue(provider["host"]);
    requireCondition(
      Number.isInteger(provider["port"]) &&
        Number(provider["port"]) > 0 &&
        Number(provider["port"]) <= 65535,
      "INVALID_MAIL_PROVIDER_PORT",
    );
  }
  const users = object(s["users"], [...loginNames], "INVALID_USERS");
  loginNames.forEach((name) => identifier(users[name]));
  requireCondition(new Set(Object.values(users)).size === 5, "DUPLICATE_USERS");
  const volumes = object(
    s["volumes"],
    ["postgres", "redis", "caddy"],
    "INVALID_VOLUMES",
  );
  for (const name of ["postgres", "redis", "caddy"]) {
    requireCondition(
      typeof volumes[name] === "string" &&
        /^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/u.test(volumes[name]),
      "INVALID_VOLUMES",
    );
  }
  requireCondition(
    new Set(Object.values(volumes)).size === 3,
    "DUPLICATE_VOLUMES",
  );
  requireCondition(
    Array.isArray(s["channels"]) &&
      s["channels"].includes("email") &&
      s["channels"].every((v) => ["email", "slack", "sms"].includes(v)) &&
      new Set(s["channels"]).size === s["channels"].length,
    "INVALID_CHANNELS",
  );
  return value as Settings;
}
const randomKey = () => randomBytes(32).toString("base64url");
export function newOAuthSecrets(): NonNullable<Secrets["oauth"]> {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    accessTokenKeys: [randomKey()],
    cookieKeys: [randomKey()],
    artifactKeys: [randomKey()],
    bindingKeys: [randomKey()],
    jwks: {
      keys: [
        {
          ...privateKey.export({ format: "jwk" }),
          kid: randomBytes(16).toString("hex"),
          alg: "ES256",
          use: "sig",
        } as Record<string, string>,
      ],
    },
  };
}
export function newSecrets(): Secrets {
  return {
    version: 1,
    passwords: Object.fromEntries(
      loginNames.map((name) => [name, randomKey()]),
    ) as Record<LoginName, string>,
    encryptionKey: randomKey(),
    workerSmtp: {
      username: "user",
      password: "user",
      from: "no-reply@architecture.local",
    },
    smtp: {
      username: "user",
      password: "user",
      from: "no-reply@architecture.local",
    },
  };
}
export function validateSecrets(value: unknown, settings: Settings): Secrets {
  const s = object(
    value,
    [
      "version",
      "passwords",
      "encryptionKey",
      "smtp",
      "workerSmtp",
      "slack",
      "sms",
      "oauth",
      "tunnelToken",
    ],
    "INVALID_SECRETS",
  );
  requireCondition(s["version"] === 1, "UNSUPPORTED_SECRETS_VERSION");
  const passwords = object(
    s["passwords"],
    [...loginNames],
    "INVALID_PASSWORDS",
  );
  const passwordValues = loginNames.map((name) => {
    const password = passwords[name];
    textValue(password);
    return password.normalize("NFKC");
  });
  requireCondition(
    new Set(passwordValues).size === loginNames.length,
    "DUPLICATE_PASSWORDS",
  );
  const encryptionKey = s["encryptionKey"];
  textValue(encryptionKey);
  requireCondition(encryptionKey.length >= 32, "INVALID_ENCRYPTION_KEY");
  const smtpPasswords = ["smtp", "workerSmtp"].map((field) =>
    smtpPassword(s[field]),
  );
  for (const name of ["slack", "sms"] as const) {
    requireCondition(
      settings.channels.includes(name) === (s[name] !== undefined),
      "INVALID_WEBHOOKS",
    );
    if (s[name] !== undefined) {
      textValue(s[name]);
      requireCondition(
        /^https?:$/u.test(new URL(s[name]).protocol),
        "INVALID_WEBHOOKS",
      );
    }
  }
  if (s["tunnelToken"] !== undefined) {
    textValue(s["tunnelToken"]);
  }
  requireCondition(
    settings.mode !== "private" || s["tunnelToken"] !== undefined,
    "MISSING_TUNNEL_TOKEN",
  );
  requireCondition(
    !settings.issuer || s["oauth"] !== undefined,
    "MISSING_ISSUER_KEYS",
  );
  if (s["oauth"] !== undefined) {
    const otherCredentials = new Set(
      [encryptionKey, ...passwordValues, ...smtpPasswords].map((item) =>
        item.normalize("NFKC"),
      ),
    );
    if (typeof s["tunnelToken"] === "string") {
      otherCredentials.add(s["tunnelToken"].normalize("NFKC"));
    }
    validateIssuerSecrets(s["oauth"], otherCredentials);
  }
  return value as Secrets;
}

function smtpPassword(value: unknown): string {
  const smtp = object(value, ["username", "password", "from"], "INVALID_SMTP");
  textValue(smtp["username"]);
  textValue(smtp["from"]);
  const password = smtp["password"];
  textValue(password);
  return password;
}

function validateIssuerSecrets(
  value: unknown,
  otherCredentials: ReadonlySet<string>,
): void {
  const oauth = object(
    value,
    ["accessTokenKeys", "cookieKeys", "artifactKeys", "bindingKeys", "jwks"],
    "INVALID_ISSUER_KEYS",
  );
  const rings = [
    "accessTokenKeys",
    "cookieKeys",
    "artifactKeys",
    "bindingKeys",
  ].flatMap((name) => {
    const ring = oauth[name];
    requireCondition(
      Array.isArray(ring) &&
        ring.length >= 1 &&
        ring.length <= 2 &&
        ring.every(
          (v) =>
            typeof v === "string" &&
            /^[A-Za-z0-9_-]{43}$/u.test(v) &&
            Buffer.from(v, "base64url").toString("base64url") === v,
        ),
      "INVALID_ISSUER_KEYS",
    );
    return ring;
  });
  requireCondition(
    new Set(rings).size === rings.length,
    "DEPENDENT_ISSUER_KEYS",
  );
  requireCondition(
    rings.every((value) => !otherCredentials.has(value)),
    "CROSS_RUNTIME_KEY_REUSE",
  );
  const jwks = object(oauth["jwks"], ["keys"], "INVALID_JWKS");
  requireCondition(
    Array.isArray(jwks["keys"]) &&
      jwks["keys"].length >= 1 &&
      jwks["keys"].length <= 2,
    "INVALID_JWKS",
  );
  const kids = new Set<string>();
  for (const raw of jwks["keys"]) {
    const key = object(
      raw,
      ["kty", "crv", "kid", "alg", "use", "x", "y", "d"],
      "INVALID_JWKS",
    );
    for (const name of ["x", "y", "d", "kid"]) {
      textValue(key[name]);
    }
    const privateScalar = key["d"];
    const kid = key["kid"];
    textValue(privateScalar);
    textValue(kid);
    requireCondition(
      key["kty"] === "EC" &&
        key["crv"] === "P-256" &&
        key["alg"] === "ES256" &&
        key["use"] === "sig" &&
        !kids.has(kid),
      "INVALID_JWKS",
    );
    kids.add(kid);
    requireCondition(
      !rings.includes(privateScalar) && !otherCredentials.has(privateScalar),
      "CROSS_RUNTIME_SIGNING_KEY_REUSE",
    );
    createPrivateKey({ key: raw, format: "jwk" });
  }
}
export function origin(settings: Settings): string {
  if (settings.mode === "private") {
    return "https://" + settings.hostname;
  }
  const portSuffix = settings.ports.web === 443 ? "" : ":" + settings.ports.web;
  return "https://localhost" + portSuffix;
}
export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeJson);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, normalizeJson(child)]),
    );
  }
  return value;
}
export function equivalentJson(left: unknown, right: unknown): boolean {
  return (
    JSON.stringify(normalizeJson(left)) === JSON.stringify(normalizeJson(right))
  );
}

function mailEndpoint(
  settings: Settings,
  owner: "api" | "worker",
  native: boolean,
) {
  const mail = settings.mail[owner];
  return native && mail.host === "mailpit"
    ? { host: "127.0.0.1", port: settings.ports.smtp }
    : mail;
}
function nativeDatabaseEndpoint(settings: Settings) {
  return { host: "127.0.0.1", port: String(settings.ports.postgres) };
}
function composeDatabaseEndpoint() {
  return { host: "postgres", port: "5432" };
}
function managedProjection(
  settings: Settings,
  webOrigin: string,
  native: boolean,
): Environment {
  if (native) {
    return {};
  }
  const d = describe(
    settings.managedAnalyzer,
    settings.project,
    webOrigin,
    settings.desiredAnalyzer?.model,
  );
  return d
    ? {
        NOLIA_MANAGED_DESCRIPTOR: Buffer.from(
          JSON.stringify(d),
          "utf8",
        ).toString("base64url"),
      }
    : {};
}
function projectWebEnvironment(
  settings: Settings,
  webOrigin: string,
  native: boolean,
): Environment {
  return {
    ...managedProjection(settings, webOrigin, native),
    ...(!native && settings.desiredAnalyzer
      ? {
          NOLIA_DESIRED_ANALYZER_KIND: settings.desiredAnalyzer.kind,
          NOLIA_DESIRED_ANALYZER_MODEL: settings.desiredAnalyzer.model,
        }
      : {}),
    NOLIA_WEB_MODE: settings.mode,
    NOLIA_WEB_PORT: String(settings.ports.web),
    NOLIA_WEB_ORIGIN: webOrigin,
    NOLIA_LOCAL_SWAGGER: String(settings.mode === "local"),
    ...(settings.hostname ? { NOLIA_PRIVATE_HOSTNAME: settings.hostname } : {}),
  };
}

// Installation tooling has no runtime authority. Each process still validates its own contract.
export function projectEnvironment(
  settings: Settings,
  secrets: Secrets,
  native = false,
): RuntimeEnvironments {
  validateSettings(settings);
  validateSecrets(secrets, settings);
  const webOrigin = origin(settings);
  const { host, port } = native
    ? nativeDatabaseEndpoint(settings)
    : composeDatabaseEndpoint();
  const apiMail = mailEndpoint(settings, "api", native);
  const workerMail = mailEndpoint(settings, "worker", native);
  const db = (prefix: string, login: LoginName) =>
    Object.fromEntries(
      Object.entries({
        HOST: host,
        PORT: port,
        NAME: settings.database,
        USER: settings.users[login],
        PASSWORD: secrets.passwords[login],
      }).map(([name, value]) => [prefix + name, value]),
    );
  const redis = {
    REDIS_HOST: native ? "127.0.0.1" : "redis",
    REDIS_PORT: String(native ? settings.ports.redis : 6379),
  };
  const smtp = {
    SMTP_HOST: apiMail.host,
    SMTP_PORT: String(apiMail.port),
    SMTP_USERNAME: secrets.smtp.username,
    SMTP_PASSWORD: secrets.smtp.password,
    SMTP_FROM_ADDRESS: secrets.smtp.from,
  };
  const api: Environment = {
    ...managedProjection(settings, webOrigin, native),
    ...db("DATABASE_", "api"),
    ...redis,
    ...smtp,
    WEB_ORIGIN: webOrigin,
    SECURITY_ENCRYPTION_KEY: secrets.encryptionKey,
    SMTP_VERIFY_URL: webOrigin + "/verify",
    SMTP_RECOVERY_URL: webOrigin + "/recovery",
    SMTP_DELETION_CANCELLATION_URL: webOrigin + "/cancel-deletion",
    NODE_ENV: native ? "development" : "production",
    COOKIE_SECURE: native ? "false" : "true",
    NOLIA_LOCAL_SWAGGER: String(!native && settings.mode === "local"),
  };
  const oauth: Environment = {
    ...db("OAUTH_DATABASE_", "oauth"),
    OAUTH_REDIS_HOST: redis["REDIS_HOST"] as string,
    OAUTH_REDIS_PORT: redis["REDIS_PORT"] as string,
    WEB_ORIGIN: webOrigin,
    NODE_ENV: api["NODE_ENV"] as string,
    ...(native ? { OAUTH_LISTEN_ADDRESS: "127.0.0.1" } : {}),
  };
  if (!native) {
    api["TRUSTED_WEB_ADDRESS"] = settings.network.webAddress;
    oauth["TRUSTED_WEB_ADDRESS"] = settings.network.webAddress;
  }
  // Native issuer is isolated local debugging; never a supported ingress path.
  else if (settings.issuer) {
    oauth["TRUSTED_WEB_ADDRESS"] = "127.0.0.1";
  }
  const worker: Environment = {
    ...db("WORKER_DATABASE_", "worker"),
    ...Object.fromEntries(
      Object.entries(smtp).map(([key, value]) => ["WORKER_" + key, value]),
    ),
    WORKER_NOTIFICATION_CHANNELS: settings.channels.join(","),
    WORKER_SMTP_HOST: workerMail.host,
    WORKER_SMTP_PORT: String(workerMail.port),
    WORKER_SMTP_USERNAME: secrets.workerSmtp.username,
    WORKER_SMTP_PASSWORD: secrets.workerSmtp.password,
    WORKER_SMTP_FROM_ADDRESS: secrets.workerSmtp.from,
  };
  for (const channel of ["slack", "sms"] as const) {
    if (secrets[channel]) {
      worker["WORKER_" + channel.toUpperCase() + "_WEBHOOK_URL"] =
        secrets[channel];
    }
  }
  const migrate: Environment = {
    DATABASE_HOST: host,
    DATABASE_PORT: port,
    DATABASE_NAME: settings.database,
    PREPARATION_DATABASE_USER: settings.users.owner,
    PREPARATION_DATABASE_PASSWORD: secrets.passwords.owner,
    OAUTH_ALLOW_PROTOCOL_RESET: "false",
  };
  for (const [login, prefix] of [
    ["api", "API"],
    ["oauth", "OAUTH"],
    ["worker", "WORKER"],
    ["gateway", "MCP_GATEWAY"],
  ] as const) {
    migrate[prefix + "_DATABASE_USER"] = settings.users[login];
    migrate[prefix + "_DATABASE_PASSWORD"] = secrets.passwords[login];
  }
  const result: RuntimeEnvironments = {
    postgres: {
      POSTGRES_DB: settings.database,
      POSTGRES_USER: settings.users.owner,
      POSTGRES_PASSWORD: secrets.passwords.owner,
    },
    api,
    oauth,
    worker,
    migrate,
    web: projectWebEnvironment(settings, webOrigin, native),
    "mcp-gateway": {},
    mcp: {},
  };
  if (secrets.oauth) {
    projectDelegatedFeatures(
      result,
      settings,
      secrets.oauth,
      webOrigin,
      db("MCP_GATEWAY_DATABASE_", "gateway"),
    );
  }
  return result;
}

function projectDelegatedFeatures(
  result: RuntimeEnvironments,
  settings: Settings,
  issuer: NonNullable<Secrets["oauth"]>,
  webOrigin: string,
  gatewayDatabase: Environment,
): void {
  const { api, oauth } = result;
  if (settings.issuer) {
    const { accessTokenKeys, ...privateSettings } = issuer;
    api["DELEGATED_OAUTH_ISSUER"] = webOrigin;
    oauth["DELEGATED_OAUTH_ISSUER"] = webOrigin;
    oauth["DELEGATED_OAUTH_ACCESS_TOKEN_KEYS"] =
      JSON.stringify(accessTokenKeys);
    oauth["DELEGATED_OAUTH_CONFIG"] = JSON.stringify(privateSettings);
  }
  if (settings.mcp) {
    const mcp = JSON.stringify({ enabled: true, resource: webOrigin + "/mcp" });
    api["MCP_CONFIG"] = mcp;
    oauth["MCP_CONFIG"] = mcp;
    const tls = {
      caFile: "/run/mcp-tls/ca.pem",
      certFile: "/run/mcp-tls/cert.pem",
      keyFile: "/run/mcp-tls/key.pem",
    };
    result["mcp-gateway"] = {
      ...gatewayDatabase,
      NODE_ENV: "production",
      MCP_CONFIG: mcp,
      DELEGATED_OAUTH_ISSUER: webOrigin,
      DELEGATED_OAUTH_ACCESS_TOKEN_KEYS: JSON.stringify(issuer.accessTokenKeys),
      MCP_GATEWAY_CONFIG: JSON.stringify({
        trustedProxyAddress: settings.network.webMcpAddress,
        publicListen: {
          address: settings.network.gatewayPublicAddress,
          port: 3002,
        },
        privateListen: {
          address: settings.network.gatewayPrivateAddress,
          port: 3003,
        },
        tls,
        peer: {
          identity: "mcp-protocol-1",
          endpoint: "https://mcp-protocol-1:3004/protocol",
        },
      }),
    };
    result["mcp"] = {
      NODE_ENV: "production",
      MCP_PROTOCOL_CONFIG: JSON.stringify({
        issuer: webOrigin,
        listen: { address: settings.network.protocolAddress, port: 3004 },
        tls,
        origins: [
          {
            identity: "mcp-gateway-1",
            endpoint: "https://mcp-gateway-1:3003/consume",
          },
        ],
      }),
    };
  }
}
export function rawEnvironment(env: Environment): string {
  return (
    Object.entries(env)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => {
        requireCondition(/^[A-Z][A-Z0-9_]*$/u.test(key), "INVALID_ENV_NAME");
        textValue(value);
        return key + "=" + value;
      })
      .join("\n") + "\n"
  );
}
const managedPrefixes = [
  "NOLIA_",
  "COMPOSE_",
  "DELEGATED_",
  "MCP_",
  "DATABASE_",
  "PREPARATION_",
  "API_DATABASE_",
  "OAUTH_",
  "WORKER_",
  "REDIS_",
  "SMTP_",
  "CLOUDFLARE_",
  "PG",
];
const managedNames = new Set([
  "SECURITY_ENCRYPTION_KEY",
  "WEB_ORIGIN",
  "TRUSTED_WEB_ADDRESS",
  "COOKIE_SECURE",
  "NODE_ENV",
  "NODE_OPTIONS",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_API_VERSION",
  "DOCKER_TLS_VERIFY",
]);
export const managedVariable = {
  test(name: string): boolean {
    const upper = name.toUpperCase();
    return (
      managedNames.has(upper) ||
      managedPrefixes.some((prefix) => upper.startsWith(prefix))
    );
  },
};
export function cleanEnvironment(
  env: NodeJS.ProcessEnv,
  expected: Environment = {},
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (managedVariable.test(name)) {
      requireCondition(
        value === expected[name.toUpperCase()],
        "AMBIENT_CONFIGURATION_CONFLICT",
      );
    } else {
      result[name] = value;
    }
  }
  return { ...result, ...expected };
}
