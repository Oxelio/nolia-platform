import { spawnSync } from "node:child_process";
import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  X509Certificate,
} from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import type {
  Environment,
  LoginName,
  Settings,
} from "./installation-config.ts";
import {
  cleanEnvironment,
  digest,
  loginNames,
  origin,
  projectEnvironment,
  requireCondition,
  runtimeNames,
} from "./installation-config.ts";
import type { Installation } from "./installation-state.ts";
import { privateRead, safePath } from "./installation-state.ts";

export type Run = (args: string[], input?: string) => string;
export function dockerRunner(settings: Settings): Run {
  const env = cleanEnvironment(process.env);
  return (args, input) => {
    const result = spawnSync(
      "docker",
      ["--context", settings.context, ...args],
      {
        env,
        input,
        encoding: "utf8",
        windowsHide: true,
        timeout: args.includes("build") ? 1_200_000 : 120_000,
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    // Docker output can contain entire environments, SQL literals and provider diagnostics.
    requireCondition(
      result.status === 0,
      "DOCKER_OPERATION_FAILED_CHECK_PROTECTED_OPERATOR_DIAGNOSTICS",
    );
    return result.stdout.trim();
  };
}
function json<T>(value: string): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new Error("INVALID_DOCKER_RESPONSE");
  }
}
export function capabilities(run: Run, context: string): void {
  const engine = json<{ Version: string; Os: string }>(
    run(["version", "--format", "{{json .Server}}"]),
  );
  requireCondition(
    engine.Os === "linux" && Number(engine.Version.split(".")[0]) >= 28,
    "REQUIRES_LINUX_ENGINE_28",
  );
  const version = run(["compose", "version", "--short"])
    .replace(/^v/u, "")
    .split(".")
    .map(Number);
  requireCondition(
    (version[0] ?? 0) > 2 || (version[0] === 2 && (version[1] ?? 0) >= 30),
    "REQUIRES_COMPOSE_2_30",
  );
  const details = json<{ Endpoints: { docker: { Host: string } } }[]>(
    run(["context", "inspect", context]),
  );
  const endpoint = details[0]?.Endpoints.docker.Host;
  requireCondition(
    endpoint && /^(?:npipe:|unix:)/u.test(endpoint),
    "REMOTE_CONTEXT_REQUIRES_TARGET_HOST_VERIFICATION",
  );
}
interface Container {
  Id: string;
  Name: string;
  State: { Running: boolean; Status: string };
  Config: { Env: string[]; Labels: Record<string, string>; Image: string };
  Mounts: { Type: string; Name?: string; Destination: string }[];
}
export function containers(run: Run, project: string): Container[] {
  const ids = run([
    "ps",
    "-aq",
    "--filter",
    "label=com.docker.compose.project=" + project,
  ])
    .split(/\s+/u)
    .filter(Boolean);
  return ids.length ? json<Container[]>(run(["inspect", ...ids])) : [];
}
export function assertFresh(run: Run, settings: Settings): void {
  requireCondition(
    containers(run, settings.project).length === 0,
    "EXISTING_PROJECT_REQUIRES_ADOPTION",
  );
  for (const kind of ["network", "volume"]) {
    requireCondition(
      run([
        kind,
        "ls",
        "-q",
        "--filter",
        "label=com.docker.compose.project=" + settings.project,
      ]) === "",
      "EXISTING_PROJECT_REQUIRES_ADOPTION",
    );
  }
  const volumes = new Set(run(["volume", "ls", "-q"]).split(/\s+/u));
  requireCondition(
    Object.values(settings.volumes).every((name) => !volumes.has(name)),
    "EXISTING_VOLUME_REQUIRES_ADOPTION",
  );
}
export function assertResources(
  run: Run,
  installation: Installation,
): Container[] {
  const { settings, identity } = installation;
  const allVolumes = new Set(run(["volume", "ls", "-q"]).split(/\s+/u));
  const volumeKeys = {
    postgres: "postgres-data",
    redis: "redis-data",
    caddy: "web-caddy-data",
  };
  for (const [key, name] of Object.entries(settings.volumes)) {
    if (!allVolumes.has(name)) {
      requireCondition(
        identity.lifecycle === "pending" && !identity.creationStarted,
        "MISSING_PERSISTENT_VOLUME_RECOVER_BACKUP",
      );
      continue;
    }
    const volume = json<{ Labels: Record<string, string> }[]>(
      run(["volume", "inspect", name]),
    )[0];
    requireCondition(
      volume?.Labels?.["com.docker.compose.project"] === settings.project &&
        volume.Labels["com.docker.compose.volume"] ===
          volumeKeys[key as keyof typeof volumeKeys],
      "FOREIGN_PERSISTENT_VOLUME",
    );
  }
  const current = containers(run, settings.project);
  const destinations = {
    postgres: "/var/lib/postgresql",
    redis: "/data",
    web: "/data",
  };
  for (const container of current) {
    const service = container.Config.Labels["com.docker.compose.service"] ?? "";
    requireCondition(
      [
        ...runtimeNames,
        "postgres",
        "redis",
        "mailpit",
        "migrate",
        "cloudflared",
      ].includes(service),
      "UNKNOWN_PROJECT_SERVICE",
    );
    const volume =
      service === "postgres"
        ? settings.volumes.postgres
        : service === "redis"
          ? settings.volumes.redis
          : service === "web"
            ? settings.volumes.caddy
            : undefined;
    if (volume) {
      requireCondition(
        container.Mounts.some(
          (m) =>
            m.Type === "volume" &&
            m.Name === volume &&
            m.Destination ===
              destinations[service as keyof typeof destinations],
        ),
        "PERSISTENT_MOUNT_CONFLICT",
      );
    }
    requireCondition(
      !container.State.Running ||
        (!(service === "cloudflared" && settings.mode !== "private") &&
          !(["mcp", "mcp-gateway"].includes(service) && !settings.mcp)),
      "OLD_OPTIONAL_WORKLOAD_REQUIRES_EXPLICIT_STOP_AND_CUTOVER",
    );
  }
  return current;
}
export function assertEffectiveConfiguration(
  current: Container[],
  installation: Installation,
): void {
  const expected = projectEnvironment(
    installation.settings,
    installation.secrets,
  );
  for (const container of current) {
    const service = container.Config.Labels["com.docker.compose.service"] ?? "";
    const actual = Object.fromEntries(
      container.Config.Env.map((value) => {
        const at = value.indexOf("=");
        return [value.slice(0, at), value.slice(at + 1)];
      }),
    );
    for (const [name, value] of Object.entries(
      expected[service as keyof typeof expected] ?? {},
    )) {
      // Old optional controls may have been absent; identities, origins and credentials may not.
      if (
        [
          "NODE_ENV",
          "COOKIE_SECURE",
          "NOLIA_LOCAL_SWAGGER",
          "OAUTH_ALLOW_PROTOCOL_RESET",
        ].includes(name)
      ) {
        continue;
      }
      requireCondition(
        actual[name] === value,
        "EFFECTIVE_CONFIGURATION_CONFLICT_RECOVER_OPERATOR_STATE",
      );
    }
    for (const name of [
      "MCP_CONFIG",
      "MCP_PROTOCOL_CONFIG",
      "DELEGATED_OAUTH_ISSUER",
      "DELEGATED_OAUTH_CONFIG",
      "DELEGATED_OAUTH_ACCESS_TOKEN_KEYS",
    ]) {
      requireCondition(
        actual[name] === expected[service as keyof typeof expected]?.[name] ||
          (!actual[name] &&
            !expected[service as keyof typeof expected]?.[name]),
        "ACTIVE_IDENTITY_OR_FEATURE_CONFLICT",
      );
    }
  }
}
function authenticate(
  run: Run,
  settings: Settings,
  id: string,
  login: LoginName,
  password: string,
  sql = "select 1",
): string {
  // The password travels over stdin, never Docker's argv or diagnostic output.
  return run(
    [
      "exec",
      "-i",
      id,
      "sh",
      "-c",
      'IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -X -w -v ON_ERROR_STOP=1 -At -h 127.0.0.1 -U "$1" -d "$2" -c "$3"',
      "credential-check",
      settings.users[login],
      settings.database,
      sql,
    ],
    password + "\n",
  );
}
export function verifyCredentials(
  run: Run,
  installation: Installation,
  databaseId: string,
): void {
  const { settings, secrets, identity } = installation;
  requireCondition(
    authenticate(
      run,
      settings,
      databaseId,
      "owner",
      secrets.passwords.owner,
    ) === "1",
    "OWNER_AUTHENTICATION_FAILED",
  );
  // A trust rule would otherwise make a successful login meaningless evidence.
  let rejected = false;
  try {
    authenticate(
      run,
      settings,
      databaseId,
      "owner",
      randomBytes(32).toString("base64url"),
    );
  } catch {
    rejected = true;
  }
  requireCondition(
    rejected,
    "DATABASE_AUTHENTICATION_DOES_NOT_VERIFY_PASSWORD",
  );
  const roles = new Set(
    authenticate(
      run,
      settings,
      databaseId,
      "owner",
      secrets.passwords.owner,
      "select rolname from pg_catalog.pg_roles",
    ).split("\n"),
  );
  for (const login of loginNames.filter((name) => name !== "owner")) {
    requireCondition(
      roles.has(settings.users[login]) || identity.lifecycle === "pending",
      "MISSING_PROVISIONED_ROLE_REQUIRES_AUTHORIZED_RECOVERY",
    );
    if (roles.has(settings.users[login])) {
      requireCondition(
        authenticate(
          run,
          settings,
          databaseId,
          login,
          secrets.passwords[login],
        ) === "1",
        "RUNTIME_AUTHENTICATION_FAILED",
      );
    }
  }
}
export function verifyWorkloads(directory: string): Record<string, string> {
  const result: Record<string, string> = {};
  let caFingerprint: string | undefined;
  const publicKeys = new Set<string>();
  for (const [name, identity] of [
    ["gateway", "mcp-gateway-1"],
    ["protocol", "mcp-protocol-1"],
  ]) {
    const root = safePath(join(directory, "workloads", name ?? ""));
    const ca = new X509Certificate(privateRead(join(root, "ca.pem")));
    const cert = new X509Certificate(privateRead(join(root, "cert.pem")));
    const key = createPrivateKey(privateRead(join(root, "key.pem")));
    requireCondition(
      ca.ca &&
        ca.verify(ca.publicKey) &&
        cert.verify(ca.publicKey) &&
        cert.checkHost(identity ?? "") === identity &&
        cert.checkPrivateKey(key),
      "INVALID_WORKLOAD_IDENTITY_OR_CHAIN",
    );
    for (const current of [ca, cert]) {
      requireCondition(
        Date.parse(current.validFrom) <= Date.now() &&
          Date.parse(current.validTo) > Date.now() + 7 * 86400_000,
        "WORKLOAD_CERTIFICATE_EXPIRED_OR_EXPIRING",
      );
    }
    requireCondition(
      !existsSync(join(root, "ca-key.pem")),
      "CA_SIGNING_KEY_IN_WORKLOAD_DIRECTORY",
    );
    const publicKey = createPublicKey(key)
      .export({ type: "spki", format: "pem" })
      .toString();
    requireCondition(!publicKeys.has(publicKey), "DUPLICATE_WORKLOAD_KEYS");
    publicKeys.add(publicKey);
    requireCondition(
      !caFingerprint || caFingerprint === ca.fingerprint256,
      "WORKLOAD_CA_MISMATCH",
    );
    caFingerprint = ca.fingerprint256;
    result[name + "-tls.json"] = JSON.stringify({
      ca: ca.fingerprint256,
      leaf: cert.fingerprint256,
      key: digest(publicKey),
    });
  }
  return result;
}
export function composeTopology(
  settings: Settings,
  directory: string,
  source: string,
): Environment {
  requireCondition(
    !/[\r\n$'"#]/u.test(directory),
    "UNSUPPORTED_INSTALLATION_PATH_CHARACTERS",
  );
  const uid = process.platform === "win32" ? 65532 : process.getuid?.();
  const gid = process.platform === "win32" ? 65532 : process.getgid?.();
  requireCondition(uid && gid, "RUN_INSTALLATION_AS_NONROOT_OPERATOR");
  return {
    NOLIA_CREDENTIAL_UID: String(uid),
    NOLIA_CREDENTIAL_GID: String(gid),
    NOLIA_WEB_INGRESS_SUBNET: settings.network.webSubnet,
    NOLIA_WEB_ADDRESS: settings.network.webAddress,
    NOLIA_MCP_INGRESS_SUBNET: settings.network.ingressSubnet,
    NOLIA_MCP_WEB_IP: settings.network.webMcpAddress,
    NOLIA_MCP_GATEWAY_PUBLIC_IP: settings.network.gatewayPublicAddress,
    NOLIA_MCP_EXCHANGE_SUBNET: settings.network.exchangeSubnet,
    NOLIA_MCP_GATEWAY_PRIVATE_IP: settings.network.gatewayPrivateAddress,
    NOLIA_MCP_PROTOCOL_PRIVATE_IP: settings.network.protocolAddress,
    NOLIA_GENERATION_DIR: directory.replaceAll("\\", "/"),
    NOLIA_IMAGE_TAG: source,
    NOLIA_POSTGRES_PORT: String(settings.ports.postgres),
    NOLIA_REDIS_PORT: String(settings.ports.redis),
    NOLIA_SMTP_PORT: String(settings.ports.smtp),
    NOLIA_MAILPIT_PORT: String(settings.ports.mailpit),
    NOLIA_WEB_PORT: String(settings.ports.web),
    NOLIA_POSTGRES_VOLUME: settings.volumes.postgres,
    NOLIA_REDIS_VOLUME: settings.volumes.redis,
    NOLIA_CADDY_VOLUME: settings.volumes.caddy,
    ...(settings.hostname ? { NOLIA_PRIVATE_HOSTNAME: settings.hostname } : {}),
  };
}
export function verifyImages(run: Run, source: string): void {
  for (const name of runtimeNames) {
    const label = run([
      "image",
      "inspect",
      "architecture-web-" + name + ":" + source,
      "--format",
      '{{index .Config.Labels "org.opencontainers.image.revision"}}',
    ]);
    requireCondition(label === source, "INCOHERENT_IMAGE_SOURCE_CANDIDATE");
  }
}
export function validateModel(
  model: unknown,
  installation: Installation,
): void {
  const config = model as {
    services: Record<
      string,
      {
        environment?: Environment;
        ports?: unknown[];
        networks?: Record<string, unknown>;
      }
    >;
  };
  const expected = projectEnvironment(
    installation.settings,
    installation.secrets,
  );
  for (const [service, env] of Object.entries(expected)) {
    if (
      ["mcp", "mcp-gateway"].includes(service) &&
      !installation.settings.mcp
    ) {
      requireCondition(!config.services[service], "DISABLED_WORKLOAD_IN_MODEL");
      continue;
    }
    requireCondition(config.services[service], "MISSING_COMPOSE_SERVICE");
    for (const [name, value] of Object.entries(env)) {
      requireCondition(
        String(config.services[service]?.environment?.[name]).replaceAll(
          "$$",
          "$",
        ) === value,
        "COMPOSE_ENVIRONMENT_ROUND_TRIP_FAILED",
      );
    }
    if (["api", "oauth", "worker", "mcp", "mcp-gateway"].includes(service)) {
      requireCondition(
        !config.services[service]?.ports?.length,
        "UNEXPECTED_RUNTIME_PUBLICATION",
      );
    }
  }
  if (installation.settings.mode === "private") {
    requireCondition(
      !config.services["web"]?.ports?.length && config.services["cloudflared"],
      "PRIVATE_EXPOSURE_CONFLICT",
    );
  }
  requireCondition(
    origin(installation.settings).startsWith("https://"),
    "INVALID_ORIGIN",
  );
}
