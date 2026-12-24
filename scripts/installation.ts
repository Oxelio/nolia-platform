import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import type { Environment, Settings } from "./installation-config.ts";
import {
  cleanEnvironment,
  composeProjectName,
  digest,
  equivalentJson,
  newOAuthSecrets,
  newSecrets,
  newSettings,
  origin,
  requireCondition,
  runtimeNames,
  validateSecrets,
  validateSettings,
} from "./installation-config.ts";
import type { Run } from "./installation-docker.ts";
import {
  assertEffectiveConfiguration,
  assertFresh,
  assertResources,
  capabilities,
  composeTopology,
  containers,
  dockerRunner,
  storageDigest,
  validateModel,
  verifiedDatabase,
  verifyCredentials,
  verifyImages,
  verifyManagedNetwork,
  verifyNetworkAvailability,
  verifyWorkloads,
  withDatabaseLock,
  withStackLock,
} from "./installation-docker.ts";
import { verifyNativeBuild } from "./installation-native.ts";
import {
  caddyIdentity,
  runtimeReadiness,
  verifyCredentialMounts,
} from "./installation-readiness.ts";
import type { Generation, Installation } from "./installation-state.ts";
import {
  atomicJson,
  generationDirectory,
  identityPath,
  initializeInstallation,
  installationPath,
  loadInstallation,
  persistInstallation,
  privateDirectory,
  privateRead,
  privateWrite,
  protection,
  publishGeneration,
  readJson,
  reconfigureInstallation,
  safePath,
  verifyGeneration,
  withInstallationLock,
} from "./installation-state.ts";
import {
  configureInstallationTools,
  installationTool,
} from "./installation-tools.ts";

const repository = fileURLToPath(new URL("../", import.meta.url));
const runtimeServices = new Set([
  "api",
  "oauth",
  "worker",
  "web",
  "mcp-gateway",
  "mcp",
  "cloudflared",
  "ollama",
]);
function sourceCandidate(): string {
  return execFileSync(installationTool("git"), ["rev-parse", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
    windowsHide: true,
  }).trim();
}
function cleanCandidate(): void {
  requireCondition(
    execFileSync(
      installationTool("git"),
      ["status", "--porcelain", "--untracked-files=normal"],
      {
        cwd: repository,
        encoding: "utf8",
        windowsHide: true,
      },
    ).trim() === "",
    "COMMIT_CANDIDATE_BEFORE_MANAGED_BUILD",
  );
}
function topologyFile(environment: Environment): string {
  return (
    Object.entries(environment)
      .map(([name, value]) => name + "='" + value + "'")
      .join("\n") + "\n"
  );
}
export function composeArguments(
  repository: string,
  directory: string,
  settings: Settings,
): string[] {
  return [
    "compose",
    "--project-directory",
    repository,
    "--env-file",
    join(directory, "compose.env"),
    "-p",
    composeProjectName(settings.project),
    "-f",
    join(repository, "docker-compose.yml"),
    ...(settings.mode === "private"
      ? ["-f", join(repository, "compose.private.yml")]
      : []),
    ...(settings.managedAnalyzer
      ? ["-f", join(repository, "compose.managed-analysis.yml")]
      : []),
    ...(settings.managedAnalyzer && settings.managedAnalyzer.backend !== "cpu"
      ? [
          "-f",
          join(
            repository,
            "compose.managed-analysis." +
              settings.managedAnalyzer.backend +
              ".yml",
          ),
        ]
      : []),
    ...(settings.mcp ? ["--profile", "mcp"] : []),
  ];
}
function projections(
  directory: string,
  installation: Installation,
  source: string,
): Generation {
  const { settings } = installation;
  const extras: Record<string, string> = settings.mcp
    ? verifyWorkloads(directory)
    : {};
  if (settings.mode === "private" && installation.secrets.tunnelToken) {
    extras["tunnel-token"] = installation.secrets.tunnelToken;
  }
  if (settings.mcp) {
    requireCondition(
      installation.identity.workloadsDigest ===
        digest(verifyWorkloads(directory)),
      "WORKLOAD_IDENTITY_CHANGE_REQUIRES_CONTROLLED_ROTATION",
    );
  }
  // The generation directory is content addressed; the interpolation file lives in a separate
  // immutable launch bundle because it names the runtime projection directory.
  return publishGeneration(directory, installation, source, extras);
}
function launchBundle(
  directory: string,
  installation: Installation,
  generation: Generation,
): string {
  const generationPath = generationDirectory(directory, generation.id);
  const bundles = join(directory, "launch");
  privateDirectory(bundles);
  const target = join(bundles, generation.id);
  const topology = composeTopology(
    installation.settings,
    generationPath,
    generation.source,
  );
  topology["NOLIA_MCP_GATEWAY_TLS_DIR"] = join(
    directory,
    "workloads",
    "gateway",
  ).replaceAll("\\", "/");
  topology["NOLIA_MCP_PROTOCOL_TLS_DIR"] = join(
    directory,
    "workloads",
    "protocol",
  ).replaceAll("\\", "/");
  topology["NOLIA_TUNNEL_TOKEN_FILE"] = join(
    generationPath,
    "tunnel-token",
  ).replaceAll("\\", "/");
  if (installation.settings.managedAnalyzer) {
    const records = join(directory, "managed-analysis");
    requireCondition(
      existsSync(records) &&
        lstatSync(records).isDirectory() &&
        !lstatSync(records).isSymbolicLink(),
      "PROVISION_MANAGED_ANALYSIS_AUTHORITY_DIRECTORY",
    );
    topology["NOLIA_ANALYSIS_RECORDS_DIR"] = records.replaceAll("\\", "/");
  }
  const interpolation = topologyFile(topology);
  const identity = JSON.stringify({
    source: generation.source,
    generation: generation.id,
  });
  if (!existsSync(target)) {
    const staging = join(bundles, ".staging-" + randomUUID());
    privateDirectory(staging);
    privateWrite(join(staging, "compose.env"), interpolation);
    privateWrite(join(staging, "source.json"), identity);
    renameSync(staging, target);
  }
  requireCondition(
    privateRead(join(target, "compose.env")) === interpolation &&
      privateRead(join(target, "source.json")) === identity,
    "MODIFIED_OR_PARTIAL_LAUNCH_BUNDLE_REPROJECT_FROM_AUTHORITY",
  );
  return target;
}

function compose(run: Run, bundle: string, settings: Settings): Run {
  const base = composeArguments(repository, bundle, settings);
  return (args, input) => run([...base, ...args], input);
}
function disabledOptionalService(
  service: string | undefined,
  settings: Settings,
): boolean {
  switch (service) {
    case "ollama":
      return !settings.managedAnalyzer;
    case "cloudflared":
      return settings.mode !== "private";
    case "mcp":
    case "mcp-gateway":
      return !settings.mcp;
    default:
      return false;
  }
}
export function assertCurrentConfiguration(
  run: Run,
  directory: string,
  installation: Installation,
): void {
  const previous = installation.identity.previousAuthority
    ? loadInstallation(directory, installation.identity.previousAuthority)
    : undefined;
  for (const container of containers(run, installation.settings.project)) {
    const service = container.Config.Labels["com.docker.compose.service"];
    if (
      !container.State.Running &&
      disabledOptionalService(service, installation.settings)
    ) {
      continue;
    }
    try {
      assertEffectiveConfiguration([container], installation);
    } catch (error) {
      // Native preparation updates only dependencies. A stopped runtime may
      // still carry the last Compose projection, never a running one.
      if (
        installation.identity.stoppedRuntimeAuthority &&
        !container.State.Running &&
        (runtimeServices.has(service ?? "") || service === "migrate")
      ) {
        assertEffectiveConfiguration(
          [container],
          loadInstallation(
            directory,
            installation.identity.stoppedRuntimeAuthority,
          ),
        );
        continue;
      }
      if (!previous) {
        throw error;
      }
      requireCondition(
        !container.State.Running ||
          ["postgres", "redis", "mailpit"].includes(service ?? ""),
        "QUIESCE_PREVIOUS_CONFIGURATION_BEFORE_UPDATE",
      );
      assertEffectiveConfiguration([container], previous);
    }
  }
}
function stopAffected(run: Run, current: ReturnType<typeof containers>): void {
  const affected = current.filter(
    (c) =>
      c.State.Running &&
      runtimeServices.has(c.Config.Labels["com.docker.compose.service"] ?? ""),
  );
  if (affected.length) {
    run(["stop", ...affected.map((c) => c.Id)]);
  }
}
export function prepareAndStart(
  run: Run,
  composition: Run,
  installation: Installation,
  native: boolean,
  beforeCreate: () => void = () => undefined,
  beforeRuntimeStart: () => void = () => undefined,
): void {
  const current = assertResources(run, installation);
  // Current and explicitly staged prior configuration were checked by the caller.
  beforeCreate();
  composition([
    "up",
    "-d",
    "--wait",
    "--wait-timeout",
    "90",
    "--no-deps",
    "postgres",
  ]);
  verifiedDatabase(run, installation);
  stopAffected(run, current);
  if (!installation.settings.managedAnalyzer || native) {
    // All candidates have exact project/service labels and were checked against this or
    // the immediately previous installation by the caller. Never remove named volumes.
    const disabled = current.filter(
      (c) => c.Config.Labels["com.docker.compose.service"] === "ollama",
    );
    for (const c of disabled) {
      requireCondition(
        /^ollama\/ollama@sha256:[a-f0-9]{64}$/u.test(c.Config.Image) &&
          c.Mounts.some(
            (m) =>
              m.Type === "volume" &&
              m.Destination === "/models" &&
              m.RW === false,
          ),
        "MANAGED_ANALYSIS_UNEXPECTED_STOPPED_CONTAINER",
      );
      run(["rm", c.Id]);
    }
  }
  composition([
    "up",
    "-d",
    "--wait",
    "--wait-timeout",
    "90",
    "--no-deps",
    "redis",
    "mailpit",
  ]);
  // The explicit successful return is the admission gate. --no-deps prevents a second preparation.
  composition(["run", "--rm", "--no-deps", "migrate"]);
  // A fresh database must now have all four runtime logins. Prove the
  // persisted credentials again before either launch path is admitted.
  verifiedDatabase(run, {
    ...installation,
    identity: { ...installation.identity, lifecycle: "established" },
  });
  if (!native) {
    beforeRuntimeStart();
    // Replacing a network can reconnect an old container without its static address.
    // Recreate the quiesced runtime set from the validated model and keep named volumes.
    composition([
      "up",
      "-d",
      "--wait",
      "--wait-timeout",
      "90",
      "--no-deps",
      "--force-recreate",
      "api",
      "oauth",
      "worker",
      "web",
      ...(installation.settings.mcp ? ["mcp-gateway", "mcp"] : []),
      ...(installation.settings.managedAnalyzer ? ["ollama"] : []),
    ]);
  }
  // Private connector activation belongs to the separately authorized cutover, never managed up.
}
function validateConfiguration(
  run: Run,
  composition: Run,
  installation: Installation,
): void {
  validateModel(
    JSON.parse(composition(["config", "--format", "json"])),
    installation,
  );
  assertResources(run, installation);
}
function snapshotEvidence(
  backup: string | undefined,
  snapshot: string | undefined,
  settings: Settings,
  secrets: unknown,
): void {
  requireCondition(
    backup && snapshot,
    "PROTECTED_BACKUP_AND_SNAPSHOT_REQUIRED",
  );
  const saved = readJson(safePath(backup)) as {
    settings?: unknown;
    secrets?: unknown;
  };
  requireCondition(
    equivalentJson(saved.settings, settings) &&
      equivalentJson(saved.secrets, secrets),
    "CONFIGURATION_BACKUP_CONFLICT",
  );
  const path = safePath(snapshot);
  protection(path);
  requireCondition(
    lstatSync(path).isFile() && lstatSync(path).size > 0,
    "EMPTY_SNAPSHOT",
  );
}
const commandOptions: Record<string, string[]> = {
  init: ["context", "project", "settings", "secrets"],
  diagnose: [],
  project: [],
  up: ["build"],
  dependencies: ["build"],
  update: ["build"],
  native: ["build", "inspect"],
  reconfigure: [
    "settings",
    "secrets",
    "backup",
    "snapshot",
    "initialize-issuer",
  ],
  admin: ["build"],
};

function checkOptions(command: string, names: string[]): void {
  const allowed = new Set([
    "dir",
    "git-exe",
    "docker-exe",
    "powershell-exe",
    ...(commandOptions[command] ?? []),
  ]);
  requireCondition(
    new Set(names).size === names.length,
    "DUPLICATE_INSTALLATION_OPTION",
  );
  requireCondition(
    names.every((name) => allowed.has(name)),
    "UNEXPECTED_COMMAND_OPTION",
  );
}

function parseInvocation(argv: string[]) {
  const { positionals, values, tokens } = parseArgs({
    args: argv,
    tokens: true,
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      "git-exe": { type: "string" },
      "docker-exe": { type: "string" },
      "powershell-exe": { type: "string" },
      settings: { type: "string" },
      secrets: { type: "string" },
      project: { type: "string" },
      context: { type: "string" },
      backup: { type: "string" },
      snapshot: { type: "string" },
      build: { type: "boolean", default: false },
      "initialize-issuer": { type: "boolean", default: false },
      inspect: { type: "boolean", default: false },
    },
  });
  const [command, runtime] = positionals;
  requireCondition(
    command && Object.hasOwn(commandOptions, command),
    "USAGE_INSTALLATION_INIT_DIAGNOSE_PROJECT_UP_DEPENDENCIES_UPDATE_NATIVE",
  );
  requireCondition(values.dir, "EXPLICIT_INSTALLATION_DIRECTORY_REQUIRED");
  const extraPositionals: Record<string, number> = { native: 2, admin: 3 };
  const expectedPositionals = extraPositionals[command] ?? 1;
  requireCondition(
    positionals.length === expectedPositionals,
    "UNEXPECTED_COMMAND_ARGUMENTS",
  );
  requireCondition(
    !values.inspect || command === "native",
    "INSPECT_REQUIRES_NATIVE_DEBUG",
  );
  checkOptions(
    command,
    tokens.flatMap((token) => (token.kind === "option" ? [token.name] : [])),
  );
  configureInstallationTools(values);
  for (const key of ["settings", "secrets", "backup", "snapshot"] as const) {
    const path = values[key];
    if (path !== undefined) {
      values[key] = safePath(path);
    }
  }
  return {
    command,
    runtime,
    directoryInput: values.dir,
    subject: positionals[2] ?? "",
    values,
  };
}

type Options = ReturnType<typeof parseInvocation>["values"];

function assertTarget(
  settings: Settings,
  requested: { project?: string | undefined; context?: string | undefined },
): void {
  requireCondition(
    (requested.project === undefined ||
      requested.project === settings.project) &&
      (requested.context === undefined ||
        requested.context === settings.context),
    "INSTALLATION_TARGET_CONFLICT",
  );
}

function pendingInstallation(
  directory: string,
  settings: Settings,
  supplied: Installation["secrets"] | undefined,
): Installation | undefined {
  if (!existsSync(join(directory, "authority.json"))) {
    return undefined;
  }
  const installation = loadInstallation(directory);
  requireCondition(
    installation.identity.lifecycle === "pending" &&
      !installation.identity.creationStarted &&
      digest(settings) === digest(installation.settings),
    "INITIALIZATION_IDENTITY_CONFLICT",
  );
  requireCondition(
    !supplied || equivalentJson(supplied, installation.secrets),
    "INITIALIZATION_SECRETS_CONFLICT",
  );
  return installation;
}

function initializeFromOptions(
  directory: string,
  settings: Settings,
  supplied: Installation["secrets"] | undefined,
): Installation {
  const initialFacts = settings.mcp
    ? { workloadsDigest: digest(verifyWorkloads(directory)) }
    : {};
  const existing = pendingInstallation(directory, settings, supplied);
  if (existing) {
    requireCondition(
      existing.identity.workloadsDigest === initialFacts.workloadsDigest,
      "INITIALIZATION_IDENTITY_CONFLICT",
    );
    return existing;
  }

  if (supplied) {
    return persistInstallation(directory, settings, supplied, initialFacts);
  }
  if (settings.issuer) {
    requireCondition(
      !existsSync(join(directory, "authority.json")),
      "USE_EXISTING_PERSISTENT_IDENTITY",
    );
    const secrets = newSecrets();
    secrets.oauth = newOAuthSecrets();
    return persistInstallation(directory, settings, secrets, initialFacts);
  }
  return initializeInstallation(directory, settings);
}

function saveInstallation(
  directory: string,
  values: Options,
  createRunner: typeof dockerRunner,
): void {
  const settings = values.settings
    ? validateSettings(readJson(values.settings))
    : newSettings(values.project ?? "", values.context ?? "");
  assertTarget(settings, values);
  const supplied = values.secrets
    ? validateSecrets(readJson(values.secrets), settings)
    : undefined;
  // Refuse conflicting retries before contacting Docker. Recheck under the
  // installation lock before using or publishing an authority.
  pendingInstallation(directory, settings, supplied);
  const run = createRunner(settings);
  capabilities(run, settings.context);
  assertFresh(run, settings);
  verifyNetworkAvailability(run, settings);
  if (!existsSync(dirname(directory))) {
    requireCondition(
      dirname(directory) === join(repository, ".nolia"),
      "CREATE_PROTECTED_PARENT_FIRST",
    );
    mkdirSync(dirname(directory), { mode: 0o700 });
    protection(dirname(directory), true);
  }
  privateDirectory(directory);
  withInstallationLock(directory, () => {
    assertFresh(run, settings);
    const installation = initializeFromOptions(directory, settings, supplied);
    assertResources(run, installation);
  });
  console.log(
    "Installation identity saved; no database preparation or runtime activation performed.",
  );
}

function reconfigurationSettings(
  command: string,
  current: Settings,
  values: Options,
): Settings | undefined {
  if (command !== "reconfigure") {
    return undefined;
  }
  requireCondition(
    values.settings,
    "EXPLICIT_RECONFIGURATION_SETTINGS_REQUIRED",
  );
  const settings = validateSettings(readJson(values.settings));
  assertTarget(current, settings);
  return settings;
}

function stageReconfiguration(
  run: Run,
  directory: string,
  installation: Installation,
  settings: Settings,
  values: Options,
): void {
  const current = containers(run, installation.settings.project);
  requireCondition(
    !current.some(
      (container) =>
        container.State.Running &&
        runtimeServices.has(
          container.Config.Labels["com.docker.compose.service"] ?? "",
        ),
    ),
    "STOP_RUNTIME_SET_FOR_RECONFIGURATION",
  );
  const secrets = values.secrets
    ? (readJson(values.secrets) as Installation["secrets"])
    : structuredClone(installation.secrets);
  snapshotEvidence(
    values.backup,
    values.snapshot,
    installation.settings,
    installation.secrets,
  );
  if (!installation.secrets.oauth && settings.issuer) {
    requireCondition(
      values["initialize-issuer"],
      "EXPLICIT_FIRST_ISSUER_INITIALIZATION_REQUIRED",
    );
    secrets.oauth ??= newOAuthSecrets();
  }
  validateSecrets(secrets, settings);
  verifyNetworkAvailability(run, settings, true);
  const database = current.find(
    (container) =>
      container.Config.Labels["com.docker.compose.service"] === "postgres",
  );
  requireCondition(
    database?.State.Running,
    "START_VERIFIED_DATABASE_BEFORE_RECONFIGURATION",
  );
  verifyCredentials(run, installation, database.Id);
  const workloads = settings.mcp
    ? digest(verifyWorkloads(directory))
    : installation.identity.workloadsDigest;
  requireCondition(
    !installation.identity.workloadsDigest ||
      workloads === installation.identity.workloadsDigest,
    "WORKLOAD_IDENTITY_CHANGE_REQUIRES_CONTROLLED_ROTATION",
  );
  reconfigureInstallation(directory, settings, secrets, workloads);
  console.log(
    "Configuration staged atomically; use managed update or dependencies after reviewing the prepared model. No issuer, credential or CA replacement performed.",
  );
}

function runAdmin(
  directory: string,
  generation: Generation,
  runtime: string | undefined,
  subject: string,
): void {
  requireCondition(
    runtime === "email" || runtime === "id",
    "ADMIN_REQUIRES_EMAIL_OR_ID",
  );
  const env = readJson(
    join(generationDirectory(directory, generation.id), "api.native.json"),
  ) as Environment;
  const script =
    runtime === "email" ? "promote-admin.ts" : "promote-admin-by-id.ts";
  const child = spawnSync(
    process.execPath,
    [
      join(repository, "apps", "api", "node_modules", "tsx", "dist", "cli.mjs"),
      join(repository, "apps", "api", "src", "scripts", script),
      subject,
    ],
    {
      cwd: repository,
      env: {
        ...cleanEnvironment(process.env, env),
        NOLIA_MANAGED_ENV: "1",
      },
      stdio: "inherit",
      windowsHide: true,
    },
  );
  requireCondition(child.status === 0, "ADMINISTRATION_COMMAND_FAILED");
}

function runNative(
  run: Run,
  directory: string,
  installation: Installation,
  generation: Generation,
  runtime: string | undefined,
  inspect: boolean,
): void {
  requireCondition(
    runtime &&
      ["api", "oauth", "worker"].includes(runtime) &&
      installation.settings.mode === "local",
    "NATIVE_DEBUG_REQUIRES_LOCAL_API_OAUTH_OR_WORKER",
  );
  requireCondition(
    !containers(run, installation.settings.project).some(
      (c) =>
        c.State.Running &&
        runtimeServices.has(
          c.Config.Labels["com.docker.compose.service"] ?? "",
        ),
    ),
    "STOP_CONTAINER_RUNTIMES_BEFORE_NATIVE_DEBUG",
  );
  const env = readJson(
    join(
      generationDirectory(directory, generation.id),
      runtime + ".native.json",
    ),
  ) as Environment;
  const child = spawnSync(
    process.execPath,
    [
      ...(inspect ? ["--inspect=127.0.0.1:9229"] : []),
      join(
        repository,
        "apps",
        runtime,
        "dist",
        runtime === "worker" ? "main.js" : "main.mjs",
      ),
    ],
    {
      cwd: repository,
      env: {
        ...cleanEnvironment(process.env, env),
        NOLIA_MANAGED_ENV: "1",
      },
      stdio: "inherit",
      windowsHide: true,
    },
  );
  requireCondition(child.status === 0, "NATIVE_RUNTIME_FAILED");
}

export function requirePrepared(
  directory: string,
  generation: Generation,
  command: "up" | "native" | "admin",
): void {
  const applied = readJson(join(directory, "applied.json")) as {
    generation?: string;
    source?: string;
    state?: string;
    mode?: string;
  };
  requireCondition(
    applied.state === "prepared" &&
      applied.source === generation.source &&
      applied.generation === generation.id &&
      ((applied.mode === "compose" && command !== "native") ||
        (applied.mode === "native" && command !== "up")),
    "SUCCESSFUL_PREPARATION_REQUIRED_USE_UPDATE_OR_DEPENDENCIES",
  );
}

// Absence is not a request to migrate. Re-check the actual Engine under
// its reservation as well as before writing projections or building images.
export function startupPath(
  run: Run,
  directory: string,
  installation: Installation,
): "initialize" | "resume" {
  const { identity, settings } = installation;
  const journal = lstatSync(safePath(join(directory, "applied.json")), {
    throwIfNoEntry: false,
  });
  if (journal) {
    requireCondition(
      journal.isFile() && identity.lifecycle === "established",
      "INTERRUPTED_PREPARATION_RECOVER_EXPLICITLY",
    );
    return "resume";
  }
  requireCondition(
    identity.lifecycle === "pending" &&
      identity.storageDigest === undefined &&
      identity.creationStarted === undefined &&
      identity.previousAuthority === undefined &&
      identity.stoppedRuntimeAuthority === undefined &&
      identity.caddy === undefined &&
      identity.caddyExpected === undefined,
    "MISSING_PREPARATION_JOURNAL_RECOVER_EXPLICITLY",
  );
  assertFresh(run, settings);
  return "initialize";
}

function resumeInstallation(
  run: Run,
  composition: Run,
  directory: string,
  installation: Installation,
  generation: Generation,
  source: string,
): void {
  requirePrepared(directory, generation, "up");
  const current = containers(run, installation.settings.project);
  const dependencies = ["postgres", "redis", "mailpit"];
  const runtimes = ["api", "oauth", "worker", "web"];
  if (installation.settings.mcp) {
    runtimes.push("mcp-gateway", "mcp");
  }
  if (installation.settings.managedAnalyzer) {
    runtimes.push("ollama");
  }
  for (const service of [...dependencies, ...runtimes]) {
    const matches = current.filter(
      (container) =>
        container.Config.Labels["com.docker.compose.service"] === service,
    );
    requireCondition(
      matches.length === 1 &&
        (!runtimes.includes(service) ||
          matches[0]?.Config.Image ===
            (service === "ollama"
              ? "ollama/ollama@" +
                installation.settings.managedAnalyzer?.imageDigest
              : `architecture-web-${service}:${source}`)),
      "EXPLICIT_UPDATE_REQUIRED",
    );
  }
  // Compose start traverses service dependencies and can run preparation again.
  for (const services of [dependencies, runtimes]) {
    composition([
      "up",
      "-d",
      "--wait",
      "--wait-timeout",
      "90",
      "--no-deps",
      "--no-recreate",
      "--no-build",
      ...services,
    ]);
  }
}

export function applyPreparation(
  run: Run,
  composition: Run,
  directory: string,
  installation: Installation,
  generation: Generation,
  source: string,
  command: string,
): void {
  console.log("Checking persistent credentials and preparing the runtime set.");
  // Revoke the previous admission even on a retry of the same generation.
  // Leave the journal invalid on a crash, failed migration or partial start.
  const admission = {
    generation: generation.id,
    source,
    mode: command === "dependencies" ? "native" : "compose",
  };
  atomicJson(join(directory, "applied.json"), {
    ...admission,
    state: "preparing",
  });
  prepareAndStart(
    run,
    composition,
    installation,
    command === "dependencies",
    () => {
      if (
        !installation.identity.creationStarted &&
        installation.identity.lifecycle === "pending"
      ) {
        installation.identity.creationStarted = true;
        atomicJson(identityPath(directory), installation.identity);
        composition([
          "create",
          "--no-build",
          "postgres",
          "redis",
          "mailpit",
          "web",
        ]);
        // A failed/interrupted create has no binding. Never claim whatever
        // happens to exist on a later invocation.
        installation.identity.storageDigest = storageDigest(
          run,
          installation.settings,
        );
        atomicJson(identityPath(directory), installation.identity);
      }
    },
    () => {
      installation.identity.caddyExpected = true;
      atomicJson(identityPath(directory), installation.identity);
    },
  );
  verifyGeneration(directory, generation, installation, source);
  installation.identity.lifecycle = "established";
  if (command === "dependencies" && installation.identity.previousAuthority) {
    installation.identity.stoppedRuntimeAuthority ??=
      installation.identity.previousAuthority;
    if (
      installation.identity.stoppedRuntimeAuthority === generation.configuration
    ) {
      delete installation.identity.stoppedRuntimeAuthority;
    }
    delete installation.identity.previousAuthority;
  }
  atomicJson(identityPath(directory), installation.identity);
  atomicJson(join(directory, "applied.json"), {
    ...admission,
    state: "prepared",
  });
}

function runStack(
  run: Run,
  composition: Run,
  directory: string,
  installation: Installation,
  generation: Generation,
  source: string,
  { command, build }: { command: string; build: boolean },
): void {
  if (build) {
    console.log("Building all six coordinated source images.");
    composition([
      "--parallel",
      "1",
      "--profile",
      "mcp",
      "build",
      ...runtimeNames,
    ]);
  }
  verifyImages(run, source);
  withStackLock(run, installation, source, () => {
    assertResources(run, installation);
    assertCurrentConfiguration(run, directory, installation);
    verifyCredentialMounts(run, directory, installation, source);
    if (installation.identity.caddy || installation.identity.caddyExpected) {
      const trust = caddyIdentity(run, installation, source);
      installation.identity.caddy ??= trust.identity;
      if (installation.settings.mcp) {
        const workload = verifyWorkloads(directory);
        requireCondition(
          Object.values(workload).every(
            (entry) =>
              !JSON.parse(entry).caFingerprints.includes(
                trust.identity.certificate,
              ),
          ),
          "WEB_AND_WORKLOAD_CA_MUST_BE_DISTINCT",
        );
      }
    }
    const startedAt = new Date().toISOString();
    if (
      command === "up" &&
      startupPath(run, directory, installation) === "resume"
    ) {
      resumeInstallation(
        run,
        composition,
        directory,
        installation,
        generation,
        source,
      );
    } else {
      applyPreparation(
        run,
        composition,
        directory,
        installation,
        generation,
        source,
        command,
      );
    }
    verifyGeneration(directory, generation, installation, source);
    if (command !== "dependencies") {
      console.log(
        "Checking trusted HTTPS, runtime readiness and Worker progress.",
      );
      if (installation.settings.managedAnalyzer) {
        const current = containers(run, installation.settings.project);
        assertEffectiveConfiguration(current, installation);
        verifyManagedNetwork(run, installation.settings, current);
      }
      installation.identity.caddy = runtimeReadiness(
        run,
        installation,
        source,
        startedAt,
      );
      delete installation.identity.previousAuthority;
      delete installation.identity.stoppedRuntimeAuthority;
      atomicJson(identityPath(directory), installation.identity);
    }
    console.log(
      command === "dependencies"
        ? "Dependencies prepared; native projections are ready for isolated debugging."
        : "Trusted HTTPS, runtime startup and Worker progress verified. Client CA enrollment and private connector activation remain explicit operator steps.",
    );
  });
}

export function main(
  argv = process.argv.slice(2),
  createRunner = dockerRunner,
): void {
  const { command, runtime, subject, directoryInput, values } =
    parseInvocation(argv);
  cleanEnvironment(process.env);
  const directory = installationPath(repository, directoryInput);
  if (command === "init") {
    saveInstallation(directory, values, createRunner);
    return;
  }
  withInstallationLock(directory, () => {
    const installation = loadInstallation(directory);
    const requested = reconfigurationSettings(
      command,
      installation.settings,
      values,
    );
    requireCondition(
      command !== "dependencies" || installation.settings.mode === "local",
      "DEPENDENCIES_DEBUG_REQUIRES_LOCAL_MODE",
    );
    console.error(
      "Validating protected installation and Compose configuration.",
    );
    cleanCandidate();
    const source = sourceCandidate();
    const run = createRunner(installation.settings);
    capabilities(run, installation.settings.context);
    verifyNetworkAvailability(run, installation.settings);
    assertResources(run, installation);
    assertCurrentConfiguration(run, directory, installation);
    if (command === "up") {
      startupPath(run, directory, installation);
    }
    if (requested) {
      stageReconfiguration(run, directory, installation, requested, values);
      return;
    }
    const generation = projections(directory, installation, source);
    const bundle = launchBundle(directory, installation, generation);
    const composition = compose(run, bundle, installation.settings);
    validateConfiguration(run, composition, installation);
    assertCurrentConfiguration(run, directory, installation);
    if (command === "diagnose" || command === "project") {
      console.log(
        JSON.stringify({
          project: installation.settings.project,
          context: installation.settings.context,
          generation: generation.id,
          source,
          lifecycle: installation.identity.lifecycle,
          origin: origin(installation.settings),
          composeBundle: bundle,
          composeArguments: [
            "docker",
            "--context",
            installation.settings.context,
            ...composeArguments(repository, bundle, installation.settings),
          ],
          credentials: "redacted",
          readiness:
            "configuration only; runtime and TLS readiness not established",
        }),
      );
      return;
    }
    cleanCandidate();
    if (command === "admin" || command === "native") {
      requirePrepared(directory, generation, command);
      withDatabaseLock(run, installation.settings, source, () => {
        verifiedDatabase(run, installation);
        verifyNativeBuild(repository, directory, source, values.build);
        if (values.build) {
          verifiedDatabase(run, installation);
        }
        if (command === "admin") {
          runAdmin(directory, generation, runtime, subject);
        } else {
          runNative(
            run,
            directory,
            installation,
            generation,
            runtime,
            values.inspect,
          );
        }
      });
      return;
    }
    runStack(run, composition, directory, installation, generation, source, {
      command,
      build: values.build,
    });
  });
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    const message =
      error instanceof Error && /^[A-Z][A-Z0-9_]+$/u.test(error.message)
        ? error.message
        : "INSTALLATION_OPERATION_FAILED";
    console.error(message);
    process.exitCode = 1;
  }
}
