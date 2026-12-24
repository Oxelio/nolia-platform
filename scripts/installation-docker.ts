import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import type {
  Environment,
  LoginName,
  Settings,
} from "./installation-config.ts";
import {
  cleanEnvironment,
  composeProjectName,
  digest,
  dockerContextName,
  equivalentJson,
  loginNames,
  origin,
  projectEnvironment,
  requireCondition,
  runtimeNames,
} from "./installation-config.ts";
import { ipv4Number, webDynamicRange } from "./installation-network.ts";
import type { Installation } from "./installation-state.ts";
import { privateRead, protection, safePath } from "./installation-state.ts";
import { installationTool } from "./installation-tools.ts";
import { workloadIdentity } from "./installation-workload.ts";

export type Run = (args: string[], input?: string) => string;
export function dockerRunner(settings: Settings): Run {
  // Bind the selected context to this child only, never to its argument list.
  const env = cleanEnvironment(process.env);
  env["DOCKER_CONTEXT"] = dockerContextName(settings.context);
  return (args, input) => {
    const result = spawnSync(installationTool("docker"), args, {
      env,
      input,
      encoding: "utf8",
      windowsHide: true,
      timeout: args.includes("build") ? 1_200_000 : 120_000,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
    // Docker output can contain entire environments, SQL literals and provider diagnostics.
    if (result.status !== 0) {
      if (args[0] === "exec" && args[6] === "credential-check") {
        throw new Error(
          credentialError(result.status, result.stderr ?? "", args[7]),
        );
      }
      throw new Error(dockerError(result.stderr ?? ""));
    }
    return result.stdout.trim();
  };
}
export function credentialError(
  status: number | null,
  stderr: string,
  user?: string,
): string {
  // psql returns 2 for connection failures, including transport errors. Only
  // a single explicit server denial for this exact user proves rejection.
  const denial =
    /^psql: error: [^\r\n]*FATAL:[ \t]+password authentication failed for user "([a-z_][a-z0-9_]*)"$/u.exec(
      stderr.trim(),
    );
  return status === 2 && user && denial?.[1] === user
    ? "DATABASE_PASSWORD_REJECTED"
    : "DATABASE_AUTHENTICATION_INDETERMINATE";
}
function dockerError(message: string): string {
  if (/pool overlaps/iu.test(message)) {
    return "COMPOSITION_SUBNET_COLLISION_CHOOSE_JOINT_NETWORK_SETTINGS";
  }
  if (/networking: Address already in use/iu.test(message)) {
    return "COMPOSITION_ADDRESS_ALREADY_IN_USE";
  }
  return /address already in use|port is already allocated/iu.test(message)
    ? "HOST_PORT_UNAVAILABLE"
    : "DOCKER_OPERATION_FAILED";
}
function json<T>(value: string): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new Error("INVALID_DOCKER_RESPONSE");
  }
}
export function capabilities(run: Run, context: string): void {
  // Inspect the effective context before contacting its Engine.
  const details = json<
    { Name: string; Endpoints: { docker: { Host: string } } }[]
  >(run(["context", "inspect"]));
  requireCondition(
    details.length === 1 && details[0]?.Name === context,
    "DOCKER_CONTEXT_MISMATCH",
  );
  const endpoint = details[0].Endpoints.docker.Host;
  requireCondition(
    endpoint && /^(?:npipe:|unix:)/u.test(endpoint),
    "REMOTE_CONTEXT_REQUIRES_TARGET_HOST_VERIFICATION",
  );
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
}
interface Container {
  Id: string;
  Name: string;
  State: { Running: boolean; Status: string; Health?: { Status: string } };
  Config: { Env: string[]; Labels: Record<string, string>; Image: string };
  Mounts: { Type: string; Name?: string; Destination: string; RW?: boolean }[];
  HostConfig?: {
    Privileged?: boolean;
    ReadonlyRootfs?: boolean;
    NetworkMode?: string;
    LogConfig?: { Type: string };
    PortBindings?: Record<
      string,
      { HostIp: string; HostPort: string }[] | null
    >;
  };
  NetworkSettings?: {
    Ports?: Record<string, { HostIp: string; HostPort: string }[] | null>;
    Networks?: Record<string, { IPAddress?: string }>;
  };
}
function projectFilter(project: string): string {
  return "label=com.docker.compose.project=" + composeProjectName(project);
}
export function containers(run: Run, project: string): Container[] {
  // Compose build also stamps project/service labels on images and their diagnostic containers.
  const ids = run([
    "ps",
    "-aq",
    "--filter",
    projectFilter(project),
    "--filter",
    "label=com.docker.compose.container-number",
  ])
    .split(/\s+/u)
    .filter(Boolean);
  return ids.length ? json<Container[]>(run(["inspect", ...ids])) : [];
}
export function assertFresh(run: Run, settings: Settings): void {
  requireCondition(
    containers(run, settings.project).length === 0,
    "EXISTING_PROJECT_CHOOSE_ISOLATED_PROJECT_AND_VOLUMES",
  );
  for (const kind of ["network", "volume"]) {
    requireCondition(
      run([kind, "ls", "-q", "--filter", projectFilter(settings.project)]) ===
        "",
      "EXISTING_PROJECT_CHOOSE_ISOLATED_PROJECT_AND_VOLUMES",
    );
  }
  const volumes = new Set(run(["volume", "ls", "-q"]).split(/\s+/u));
  requireCondition(
    Object.values(settings.volumes).every((name) => !volumes.has(name)),
    "EXISTING_VOLUME_CHOOSE_ISOLATED_PROJECT_AND_VOLUMES",
  );
}
export function verifyNetworkAvailability(
  run: Run,
  settings: Settings,
  allowOwnChange = false,
): void {
  const ids = run(["network", "ls", "-q"]).split(/\s+/u).filter(Boolean);
  if (!ids.length) {
    return;
  }
  const records = run([
    "network",
    "inspect",
    "--format",
    '{"ipam":{{json .IPAM.Config}},"labels":{{json .Labels}}}',
    ...ids,
  ]).split("\n");
  const requested = {
    "web-ingress": settings.network.webSubnet,
    "mcp-ingress": settings.network.ingressSubnet,
    "mcp-exchange": settings.network.exchangeSubnet,
  };
  for (const record of records) {
    const current = json<{
      ipam: { Subnet?: string }[] | null;
      labels: Record<string, string> | null;
    }>(record);
    const own =
      current.labels?.["com.docker.compose.project"] === settings.project;
    const name = current.labels?.[
      "com.docker.compose.network"
    ] as keyof typeof requested;
    for (const item of current.ipam ?? []) {
      if (!item.Subnet || item.Subnet.includes(":")) {
        continue;
      }
      const [base, prefix] = item.Subnet.split("/");
      const lower = ipv4Number(base);
      const upper = lower + 2 ** (32 - Number(prefix)) - 1;
      if (
        own &&
        requested[name] &&
        item.Subnet !== requested[name] &&
        !allowOwnChange
      ) {
        throw new Error(
          "PROJECT_NETWORK_CHANGE_REQUIRES_QUIESCENT_DOWN_WITHOUT_VOLUMES",
        );
      }
      for (const subnet of Object.values(requested)) {
        const desired = ipv4Number(subnet.split("/")[0]);
        requireCondition(
          desired > upper ||
            desired + 15 < lower ||
            (own && (allowOwnChange || requested[name] === subnet)),
          "COMPOSITION_SUBNET_COLLISION_CHOOSE_JOINT_NETWORK_SETTINGS",
        );
      }
    }
  }
}
// Observe the existing local Engine and Compose volumes; never write a
// marker into a database, persistent volume or additional Docker resource.
export function storageDigest(run: Run, settings: Settings): string {
  const allVolumes = new Set(run(["volume", "ls", "-q"]).split(/\s+/u));
  const volumeKeys = {
    postgres: "postgres-data",
    redis: "redis-data",
    caddy: "web-caddy-data",
  };
  const volumes = [];
  for (const key of ["postgres", "redis", "caddy"] as const) {
    const name = settings.volumes[key];
    requireCondition(
      allVolumes.has(name),
      "MISSING_PERSISTENT_VOLUME_RECOVER_BACKUP",
    );
    const volume = json<
      {
        Labels: Record<string, string>;
        Driver: string;
        CreatedAt: string;
        Name: string;
      }[]
    >(run(["volume", "inspect", name]))[0];
    requireCondition(
      volume?.Labels?.["com.docker.compose.project"] === settings.project &&
        volume.Labels["com.docker.compose.volume"] === volumeKeys[key] &&
        volume.Name === name &&
        volume.Driver === "local" &&
        typeof volume.CreatedAt === "string" &&
        Number.isFinite(Date.parse(volume.CreatedAt)),
      "FOREIGN_PERSISTENT_VOLUME",
    );
    volumes.push({ name, created: volume.CreatedAt });
  }
  const engine = run(["info", "--format", "{{.ID}}"]);
  requireCondition(
    engine && engine !== "<no value>",
    "UNVERIFIED_DOCKER_ENGINE",
  );
  return digest({ engine, volumes });
}

function assertContainerMount(
  container: Container,
  settings: Settings,
  service: string,
): void {
  const volumes = {
    postgres: settings.volumes.postgres,
    redis: settings.volumes.redis,
    web: settings.volumes.caddy,
    ollama: composeProjectName(settings.project) + "_ollama_models",
  };
  const destinations = {
    postgres: "/var/lib/postgresql",
    redis: "/data",
    web: "/data",
    ollama: "/models",
  };
  const volume = volumes[service as keyof typeof volumes];
  if (volume) {
    requireCondition(
      container.Mounts.some(
        (m) =>
          m.Type === "volume" &&
          m.Name === volume &&
          m.Destination === destinations[service as keyof typeof destinations],
      ),
      "PERSISTENT_MOUNT_CONFLICT",
    );
  }
}

/** Offline model storage belongs to this installation; never adopt a bind-backed or foreign volume. */
export function verifyModelStore(run: Run, settings: Settings): void {
  if (!settings.managedAnalyzer) {
    return;
  }
  const name = composeProjectName(settings.project) + "_ollama_models";
  const [v] = json<
    {
      Name: string;
      Driver: string;
      Scope: string;
      Options?: Record<string, string> | null;
      Labels?: Record<string, string>;
    }[]
  >(run(["volume", "inspect", name]));
  requireCondition(
    v?.Name === name &&
      v.Driver === "local" &&
      v.Scope === "local" &&
      !Object.keys(v.Options ?? {}).length &&
      v.Labels?.["nolia.managed-analysis.project"] ===
        composeProjectName(settings.project) &&
      v.Labels?.["nolia.managed-analysis.purpose"] === "model-files",
    "MANAGED_ANALYSIS_FOREIGN_MODEL_VOLUME",
  );
}
export function assertResources(
  run: Run,
  installation: Installation,
): Container[] {
  const { settings, identity } = installation;
  verifyModelStore(run, settings);
  if (identity.lifecycle === "pending" && !identity.creationStarted) {
    requireCondition(!identity.storageDigest, "INVALID_IDENTITY_RECORD");
    assertFresh(run, settings);
    return [];
  }
  requireCondition(
    identity.creationStarted &&
      identity.storageDigest &&
      storageDigest(run, settings) === identity.storageDigest,
    "UNKNOWN_STORAGE_RECOVER_OR_CHOOSE_ISOLATED_PROJECT_AND_VOLUMES",
  );
  const current = containers(run, settings.project);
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
        "ollama",
      ].includes(service),
      "UNKNOWN_PROJECT_SERVICE",
    );
    assertContainerMount(container, settings, service);
    requireCondition(
      !container.State.Running ||
        (!(service === "ollama" && !settings.managedAnalyzer) &&
          !(service === "cloudflared" && settings.mode !== "private") &&
          !(["mcp", "mcp-gateway"].includes(service) && !settings.mcp)),
      "OLD_OPTIONAL_WORKLOAD_REQUIRES_EXPLICIT_STOP_AND_CUTOVER",
    );
  }
  return current;
}

function publishedPorts(
  settings: Settings,
  service: string,
): Record<string, number> {
  switch (service) {
    case "postgres":
      return { "5432/tcp": settings.ports.postgres };
    case "redis":
      return { "6379/tcp": settings.ports.redis };
    case "mailpit":
      return {
        "1025/tcp": settings.ports.smtp,
        "8025/tcp": settings.ports.mailpit,
      };
    case "web":
      return settings.mode === "local" ? { "443/tcp": settings.ports.web } : {};
    default:
      return {};
  }
}
/** Inspect the Engine network, not just the intended Compose model: an unrelated peer must not share it. */
export function verifyManagedNetwork(
  run: Run,
  s: Settings,
  current: readonly Pick<Container, "Id" | "Config">[],
): void {
  if (!s.managedAnalyzer) {
    return;
  }
  const name = composeProjectName(s.project) + "_managed-analysis";
  const [net] = json<
    {
      Internal: boolean;
      Name: string;
      Driver: string;
      Labels?: Record<string, string>;
      Options?: Record<string, string>;
      Containers?: Record<string, unknown>;
    }[]
  >(run(["network", "inspect", name]));
  requireCondition(
    net?.Name === name &&
      net.Internal === true &&
      net.Driver === "bridge" &&
      net.Labels?.["com.docker.compose.project"] ===
        composeProjectName(s.project) &&
      net.Labels?.["com.docker.compose.network"] === "managed-analysis" &&
      net.Options?.["com.docker.network.bridge.gateway_mode_ipv4"] ===
        "isolated",
    "MANAGED_ANALYSIS_NON_PRIVATE_NETWORK",
  );
  const peers = ["api", "ollama"].map((service) =>
    current.filter(
      (c) => c.Config.Labels["com.docker.compose.service"] === service,
    ),
  );
  const ids = peers.flatMap((group) => group.map((c) => c.Id));
  const connected = Object.keys(net.Containers ?? {});
  requireCondition(
    peers.every((group) => group.length === 1) &&
      connected.length === 2 &&
      ids.every((id) => connected.includes(id)),
    "MANAGED_ANALYSIS_UNEXPECTED_PEER",
  );
}
function assertManagedContainer(
  c: Container,
  s: Settings,
  name: string,
  env: Record<string, string>,
) {
  const net = composeProjectName(s.project) + "_managed-analysis";
  if (!s.managedAnalyzer || !c.State.Running) {
    return;
  }
  const networks = Object.keys(c.NetworkSettings?.Networks ?? {});
  if (name === "api") {
    requireCondition(
      networks.includes(net) &&
        c.Mounts.some(
          (m) =>
            m.Type === "bind" &&
            m.Destination === "/run/nolia-managed-analysis" &&
            m.RW === false,
        ),
      "MANAGED_ANALYSIS_AUTHORITY_MOUNT",
    );
    return;
  }
  if (name !== "ollama") {
    requireCondition(
      !networks.includes(net),
      "MANAGED_ANALYSIS_UNEXPECTED_PEER",
    );
    return;
  }
  requireCondition(
    networks.length === 1 &&
      networks[0] === net &&
      c.Config.Image === "ollama/ollama@" + s.managedAnalyzer.imageDigest,
    "MANAGED_ANALYSIS_IMAGE_OR_NETWORK",
  );
  requireCondition(
    c.HostConfig?.Privileged === false &&
      c.HostConfig.ReadonlyRootfs === true &&
      c.HostConfig.LogConfig?.Type === "none" &&
      c.HostConfig.NetworkMode !== "host" &&
      env["OLLAMA_NO_CLOUD"] === "1" &&
      !Object.entries(env).some(
        ([k, v]) => !!v && /^(?:https?|all)_proxy$/i.test(k),
      ),
    "MANAGED_ANALYSIS_UNSAFE_RUNTIME",
  );
  requireCondition(
    c.Mounts.every(
      (m) =>
        m.Type === "tmpfs" ||
        (m.Type === "volume" && m.Destination === "/models" && m.RW === false),
    ),
    "MANAGED_ANALYSIS_MODEL_STORAGE",
  );
}
export function assertEffectiveConfiguration(
  current: Container[],
  installation: Installation,
): void {
  const equivalent = (
    name: string,
    actual: string | undefined,
    expected: string | undefined,
  ) => {
    if (actual === expected || (!actual && !expected)) {
      return true;
    }
    if (name === "MCP_CONFIG" && !expected && actual) {
      try {
        const config = JSON.parse(actual);
        return config.enabled === false && Object.keys(config).length === 1;
      } catch {
        return false;
      }
    }
    if (
      actual &&
      expected &&
      (name.endsWith("_CONFIG") || name === "DELEGATED_OAUTH_ACCESS_TOKEN_KEYS")
    ) {
      try {
        return equivalentJson(JSON.parse(actual), JSON.parse(expected));
      } catch {
        return false;
      }
    }
    return false;
  };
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
    assertManagedContainer(container, installation.settings, service, actual);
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
        equivalent(name, actual[name], value),
        "EFFECTIVE_CONFIGURATION_CONFLICT_RECOVER_OPERATOR_STATE",
      );
    }
    for (const name of [
      "MCP_CONFIG",
      "MCP_PROTOCOL_CONFIG",
      "NOLIA_MANAGED_DESCRIPTOR",
      "DELEGATED_OAUTH_ISSUER",
      "DELEGATED_OAUTH_CONFIG",
      "DELEGATED_OAUTH_ACCESS_TOKEN_KEYS",
    ]) {
      requireCondition(
        equivalent(
          name,
          actual[name],
          expected[service as keyof typeof expected]?.[name],
        ),
        "ACTIVE_IDENTITY_OR_FEATURE_CONFLICT",
      );
    }
    const expectedPorts = publishedPorts(installation.settings, service);
    const bindings =
      (container.State.Running
        ? container.NetworkSettings?.Ports
        : container.HostConfig?.PortBindings) ??
      container.HostConfig?.PortBindings ??
      {};
    requireCondition(
      Object.values(bindings).flatMap((values) => values ?? []).length ===
        Object.keys(expectedPorts).length,
      "PUBLISHED_PORT_OR_EXPOSURE_CONFLICT",
    );
    for (const [port, expected] of Object.entries(expectedPorts)) {
      requireCondition(
        bindings[port]?.length === 1 &&
          bindings[port]?.[0]?.HostIp === "127.0.0.1" &&
          bindings[port]?.[0]?.HostPort === String(expected),
        "PUBLISHED_PORT_OR_EXPOSURE_CONFLICT",
      );
    }
  }
}
export function verifiedDatabase(run: Run, installation: Installation): void {
  const matches = assertResources(run, installation).filter(
    (item) => item.Config.Labels["com.docker.compose.service"] === "postgres",
  );
  const db = matches[0];
  requireCondition(
    matches.length === 1 &&
      db?.Id &&
      db.Config.Labels["com.docker.compose.project"] ===
        installation.settings.project &&
      db.State.Running &&
      db.State.Status === "running" &&
      (!db.State.Health || db.State.Health.Status === "healthy") &&
      db.NetworkSettings?.Ports?.["5432/tcp"]?.length === 1,
    "EXPECTED_ONE_RUNNING_PROJECT_DATABASE",
  );
  // Do not admit a staged previous configuration or a merely requested
  // binding: native processes use the active host publication.
  assertEffectiveConfiguration([db], installation);
  verifyCredentials(run, installation, db.Id);
}

export function operationName(settings: Settings): string {
  return "nolia-operation-" + digest(settings.volumes.postgres);
}

function withReservation(
  run: Run,
  name: string,
  source: string,
  work: () => void,
): void {
  // Docker reserves names atomically on one Engine, even across context
  // aliases, different operator directories and separate CLI processes.
  // Never start this container, mount storage or supply credentials.
  let id: string;
  try {
    id = run([
      "create",
      "--pull=never",
      "--network",
      "none",
      "--name",
      name,
      "--entrypoint",
      "/bin/false",
      "architecture-web-api:" + source,
    ]);
  } catch {
    throw new Error("DATABASE_OPERATION_LOCK_UNAVAILABLE");
  }
  requireCondition(
    /^[a-f0-9]{64}$/u.test(id),
    "DATABASE_OPERATION_LOCK_UNVERIFIED",
  );
  try {
    work();
  } finally {
    run(["rm", id]);
  }
}

export function withDatabaseLock(
  run: Run,
  settings: Settings,
  source: string,
  work: () => void,
): void {
  withReservation(run, operationName(settings), source, () => {
    // Compose run one-offs need not have a container-number label. A client
    // timeout can leave the preceding migration running after releasing a lock.
    requireCondition(
      run([
        "ps",
        "-q",
        "--filter",
        projectFilter(settings.project),
        "--filter",
        "label=com.docker.compose.service=migrate",
      ]) === "",
      "ACTIVE_MIGRATION_REQUIRES_OPERATOR_INSPECTION",
    );
    work();
  });
}

export function withStackLock(
  run: Run,
  installation: Installation,
  source: string,
  work: () => void,
): void {
  const { identity, settings } = installation;
  withDatabaseLock(run, settings, source, () => {
    if (identity.lifecycle !== "pending" || identity.creationStarted) {
      work();
      return;
    }
    // Different PostgreSQL names can still share a project, volume or subnet.
    withReservation(run, "nolia-first-creation", source, () => {
      assertFresh(run, settings);
      verifyNetworkAvailability(run, settings);
      work();
    });
  });
}

function authenticate(
  run: Run,
  settings: Settings,
  id: string,
  login: LoginName,
  password: string,
  sql = "select 1",
): string {
  // Use the Compose service address: the official image trusts loopback by default.
  // The password travels over stdin, never Docker's argv or diagnostic output.
  return run(
    [
      "exec",
      "-i",
      id,
      "sh",
      "-c",
      'IFS= read -r PGPASSWORD; export PGPASSWORD; export LC_ALL=C; exec psql -X -w -v ON_ERROR_STOP=1 -At -h postgres -U "$1" -d "$2" -c "$3"',
      "credential-check",
      settings.users[login],
      settings.database,
      sql,
    ],
    password + "\n",
  );
}
function verifyLogin(
  run: Run,
  installation: Installation,
  databaseId: string,
  login: LoginName,
): void {
  const { settings, secrets } = installation;
  requireCondition(
    authenticate(run, settings, databaseId, login, secrets.passwords[login]) ===
      "1",
    "DATABASE_AUTHENTICATION_INDETERMINATE",
  );
  // Host rules can differ by role. A successful connection alone is not
  // proof that PostgreSQL checked this role's stored password.
  try {
    authenticate(
      run,
      settings,
      databaseId,
      login,
      randomBytes(32).toString("base64url"),
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "DATABASE_PASSWORD_REJECTED"
    ) {
      return;
    }
    throw error;
  }
  throw new Error("DATABASE_AUTHENTICATION_DOES_NOT_VERIFY_PASSWORD");
}
export function verifyCredentials(
  run: Run,
  installation: Installation,
  databaseId: string,
): void {
  const { settings, secrets, identity } = installation;
  verifyLogin(run, installation, databaseId, "owner");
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
    if (roles.has(settings.users[login])) {
      verifyLogin(run, installation, databaseId, login);
    } else {
      requireCondition(
        identity.lifecycle === "pending" &&
          identity.creationStarted &&
          identity.storageDigest,
        "MISSING_PROVISIONED_ROLE_REQUIRES_AUTHORIZED_RECOVERY",
      );
    }
  }
}
export function verifyWorkloads(directory: string): Record<string, string> {
  const result: Record<string, string> = {};
  const keys = new Set<string>();
  let trust: string | undefined;
  for (const [name, identity] of [
    ["gateway", "mcp-gateway-1"],
    ["protocol", "mcp-protocol-1"],
  ] as const) {
    const root = safePath(join(directory, "workloads", name));
    protection(root);
    requireCondition(
      readdirSync(root)
        .sort((a, b) => a.localeCompare(b, "en"))
        .join(",") === "ca.pem,cert.pem,key.pem",
      "WORKLOAD_DIRECTORY_MUST_CONTAIN_ONLY_ITS_CREDENTIALS",
    );
    const current = workloadIdentity(
      privateRead(join(root, "ca.pem")),
      privateRead(join(root, "cert.pem")),
      privateRead(join(root, "key.pem")),
      identity,
    );
    requireCondition(!keys.has(current.key), "DUPLICATE_WORKLOAD_KEYS");
    keys.add(current.key);
    requireCondition(!trust || trust === current.ca, "WORKLOAD_CA_MISMATCH");
    trust = current.ca;
    result[name + "-tls.json"] = JSON.stringify(current);
  }
  return result;
}
export function composeTopology(
  settings: Settings,
  directory: string,
  source: string,
): Environment {
  requireCondition(
    !["\r", "\n", ",", "$", "'", '"', "#"].some((character) =>
      directory.includes(character),
    ),
    "UNSUPPORTED_INSTALLATION_PATH_CHARACTERS",
  );
  const uid = process.platform === "win32" ? 65532 : process.getuid?.();
  const gid = process.platform === "win32" ? 65532 : process.getgid?.();
  requireCondition(uid && gid, "RUN_INSTALLATION_AS_NONROOT_OPERATOR");
  return {
    NOLIA_CREDENTIAL_UID: String(uid),
    NOLIA_CREDENTIAL_GID: String(gid),
    NOLIA_WEB_INGRESS_SUBNET: settings.network.webSubnet,
    NOLIA_WEB_DYNAMIC_RANGE: webDynamicRange(settings.network),
    NOLIA_WEB_ADDRESS: settings.network.webAddress,
    NOLIA_MCP_INGRESS_SUBNET: settings.network.ingressSubnet,
    NOLIA_MCP_WEB_IP: settings.network.webMcpAddress,
    NOLIA_MCP_GATEWAY_PUBLIC_IP: settings.network.gatewayPublicAddress,
    NOLIA_MCP_EXCHANGE_SUBNET: settings.network.exchangeSubnet,
    NOLIA_MCP_GATEWAY_PRIVATE_IP: settings.network.gatewayPrivateAddress,
    NOLIA_MCP_PROTOCOL_PRIVATE_IP: settings.network.protocolAddress,
    ...(settings.managedAnalyzer
      ? {
          NOLIA_ANALYSIS_IMAGE:
            "ollama/ollama@" + settings.managedAnalyzer.imageDigest,
          NOLIA_ANALYSIS_VOLUME:
            composeProjectName(settings.project) + "_ollama_models",
        }
      : {}),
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
interface ComposeModel {
  volumes?: Record<string, { name?: string; external?: boolean }>;
  networks?: Record<
    string,
    { ipam?: { config?: { subnet?: string; ip_range?: string }[] } }
  >;
  services: Record<
    string,
    {
      environment?: Environment;
      ports?: {
        host_ip?: string;
        target?: number;
        published?: string;
        protocol?: string;
      }[];
      networks?: Record<string, unknown>;
    }
  >;
}
export function validateModel(
  model: unknown,
  installation: Installation,
): void {
  const config = model as ComposeModel;
  const network = installation.settings.network;
  const ingress = config.networks?.["web-ingress"]?.ipam?.config;
  requireCondition(
    ingress?.length === 1 &&
      ingress[0]?.subnet === network.webSubnet &&
      ingress[0].ip_range === webDynamicRange(network),
    "COMPOSE_WEB_ADDRESS_RESERVATION_CONFLICT",
  );
  const expected = projectEnvironment(
    installation.settings,
    installation.secrets,
  );
  for (const [logical, name] of [
    ["postgres-data", installation.settings.volumes.postgres],
    ["redis-data", installation.settings.volumes.redis],
    ["web-caddy-data", installation.settings.volumes.caddy],
  ]) {
    requireCondition(
      config.volumes?.[logical ?? ""]?.name === name,
      "COMPOSE_PERSISTENT_VOLUME_IDENTITY_CONFLICT",
    );
  }
  assertManagedModel(config, installation.settings);
  assertModelPorts(config, installation.settings);
  assertModelNetworks(config, installation.settings);
  assertModelEnvironments(config, installation.settings, expected);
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

function assertManagedModel(config: ComposeModel, settings: Settings): void {
  const managed = settings.managedAnalyzer;
  if (!managed) {
    return;
  }
  const service = config.services["ollama"] as
    Record<string, unknown> | undefined;
  const net = config.networks?.["managed-analysis"] as
    { internal?: boolean } | undefined;
  const env = config.services["ollama"]?.environment;
  const volumes = service?.["volumes"] as
    | { type?: string; source?: string; target?: string; read_only?: boolean }[]
    | undefined;
  const bindings = (
    config.services["api"] as {
      volumes?: { type?: string; target?: string; read_only?: boolean }[];
    }
  ).volumes;
  requireCondition(
    net?.internal === true &&
      service?.["image"] === "ollama/ollama@" + managed.imageDigest &&
      service["pull_policy"] === "never" &&
      service["read_only"] === true,
    "MANAGED_ANALYSIS_IMAGE_OR_NETWORK",
  );
  requireCondition(
    !service["privileged"] &&
      !service["network_mode"] &&
      env?.["OLLAMA_NO_CLOUD"] === "1" &&
      !Object.keys(env).some((n) => /proxy/i.test(n)),
    "MANAGED_ANALYSIS_UNSAFE_RUNTIME",
  );
  requireCondition(
    volumes?.length === 1 &&
      volumes[0]?.type === "volume" &&
      volumes[0]?.source === "managed-models" &&
      volumes[0]?.target === "/models" &&
      volumes[0]?.read_only === true &&
      config.volumes?.["managed-models"]?.external === true &&
      config.volumes?.["managed-models"]?.name ===
        composeProjectName(settings.project) + "_ollama_models",
    "MANAGED_ANALYSIS_MODEL_STORAGE",
  );
  requireCondition(
    bindings?.some(
      (m) =>
        m.type === "bind" &&
        m.target === "/run/nolia-managed-analysis" &&
        m.read_only === true,
    ),
    "MANAGED_ANALYSIS_AUTHORITY_MOUNT",
  );
}
function assertModelPorts(config: ComposeModel, settings: Settings): void {
  for (const [service, value] of Object.entries(config.services)) {
    const expected = publishedPorts(settings, service);
    requireCondition(
      (value.ports?.length ?? 0) === Object.keys(expected).length,
      "COMPOSE_PUBLISHED_PORT_OR_EXPOSURE_CONFLICT",
    );
    for (const port of value.ports ?? []) {
      requireCondition(
        port.host_ip === "127.0.0.1" &&
          String(port.published) ===
            String(
              expected[String(port.target) + "/" + (port.protocol ?? "tcp")],
            ),
        "COMPOSE_PUBLISHED_PORT_OR_EXPOSURE_CONFLICT",
      );
    }
  }
}
function assertModelNetworks(config: ComposeModel, settings: Settings): void {
  const expectedNetworks: Record<string, string[]> = {
    postgres: ["default", "mcp-database"],
    redis: ["default"],
    mailpit: ["default"],
    api: [
      "default",
      "web-ingress",
      ...(settings.managedAnalyzer ? ["managed-analysis"] : []),
    ],
    ...(settings.managedAnalyzer ? { ollama: ["managed-analysis"] } : {}),
    oauth: ["default", "web-ingress"],
    worker: ["default"],
    migrate: ["default"],
    web: [
      "web-ingress",
      "mcp-ingress",
      ...(settings.mode === "private" ? ["tunnel-ingress"] : []),
    ],
    ...(settings.mcp
      ? {
          "mcp-gateway": ["mcp-ingress", "mcp-exchange", "mcp-database"],
          mcp: ["mcp-exchange"],
        }
      : {}),
    ...(settings.mode === "private" ? { cloudflared: ["tunnel-ingress"] } : {}),
  };
  requireCondition(
    Object.keys(config.services).length ===
      Object.keys(expectedNetworks).length,
    "UNEXPECTED_COMPOSE_SERVICE",
  );
  for (const [name, networks] of Object.entries(expectedNetworks)) {
    requireCondition(
      equivalentJson(
        Object.keys(config.services[name]?.networks ?? {}).sort((a, b) =>
          a.localeCompare(b, "en"),
        ),
        [...networks].sort((a, b) => a.localeCompare(b, "en")),
      ),
      "COMPOSE_RUNTIME_NETWORK_BOUNDARY_CONFLICT",
    );
  }
}
function assertModelEnvironments(
  config: ComposeModel,
  settings: Settings,
  expected: ReturnType<typeof projectEnvironment>,
): void {
  for (const [service, env] of Object.entries(expected)) {
    if (["mcp", "mcp-gateway"].includes(service) && !settings.mcp) {
      requireCondition(!config.services[service], "DISABLED_WORKLOAD_IN_MODEL");
      continue;
    }
    requireCondition(config.services[service], "MISSING_COMPOSE_SERVICE");
    requireCondition(
      Object.keys(config.services[service]?.environment ?? {}).length ===
        Object.keys(env).length,
      "UNEXPECTED_RUNTIME_ENVIRONMENT_MATERIAL",
    );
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
}
