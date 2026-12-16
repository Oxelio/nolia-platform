import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { existingWorkloadIdentity } from "./installation-adoption.ts";
import type { Environment, Settings } from "./installation-config.ts";
import {
  cleanEnvironment,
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
  validateModel,
  verifiedDatabase,
  verifyCredentials,
  verifyImages,
  verifyNetworkAvailability,
  verifyWorkloads,
  withDatabaseLock,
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
    settings.project,
    "-f",
    join(repository, "docker-compose.yml"),
    ...(settings.mode === "private"
      ? ["-f", join(repository, "compose.private.yml")]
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
function assertCurrentConfiguration(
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
      ((service === "cloudflared" &&
        installation.settings.mode !== "private") ||
        (["mcp", "mcp-gateway"].includes(service ?? "") &&
          !installation.settings.mcp))
    ) {
      continue;
    }
    try {
      assertEffectiveConfiguration([container], installation);
    } catch (error) {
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
): { backup: string; snapshot: string } {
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
  return { backup: digest(saved), snapshot: path };
}
function adopt(
  run: Run,
  directory: string,
  settings: Settings,
  secrets: Installation["secrets"],
  evidence: { backup: string; snapshot: string },
  build: boolean,
): Installation {
  const candidate: Installation = {
    settings,
    secrets,
    identity: {
      version: 1,
      lifecycle: "established",
      settingsDigest: digest(settings),
      secretsDigest: digest(secrets),
      adoption: evidence,
      caddyExpected: true,
    },
  };
  const current = assertResources(run, candidate);
  assertEffectiveConfiguration(current, candidate);
  const database = current.find(
    (c) => c.Config.Labels["com.docker.compose.service"] === "postgres",
  );
  requireCondition(database, "ADOPTION_REQUIRES_EXISTING_DATABASE_CONTAINER");
  if (!database.State.Running) {
    run(["start", database.Id]);
  }
  verifyCredentials(run, candidate, database.Id);
  const source = sourceCandidate();
  cleanCandidate();
  if (settings.mcp) {
    const staged = verifyWorkloads(directory);
    candidate.identity.workloadsDigest = digest(staged);
    for (const [service, name, identity] of [
      ["mcp-gateway", "gateway", "mcp-gateway-1"],
      ["mcp", "protocol", "mcp-protocol-1"],
    ] as const) {
      const container = current.find(
        (item) => item.Config.Labels["com.docker.compose.service"] === service,
      );
      requireCondition(
        container,
        "ADOPTION_REQUIRES_EFFECTIVE_WORKLOAD_IDENTITY_EVIDENCE",
      );
      requireCondition(
        digest(existingWorkloadIdentity(run, container.Id, identity)) ===
          digest(JSON.parse(staged[name + "-tls.json"] ?? "")),
        "STAGED_WORKLOAD_IDENTITY_DIFFERS_FROM_EXISTING_INSTALLATION",
      );
    }
  }
  if (build) {
    const generation = projections(directory, candidate, source);
    const bundle = launchBundle(directory, candidate, generation);
    const composition = compose(run, bundle, settings);
    validateConfiguration(run, composition, candidate);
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
  const caddy = caddyIdentity(run, candidate, source).identity;
  return persistInstallation(directory, settings, secrets, evidence, {
    caddyExpected: true,
    caddy,
    ...(candidate.identity.workloadsDigest
      ? { workloadsDigest: candidate.identity.workloadsDigest }
      : {}),
  });
}
function parseInvocation(argv: string[]) {
  const { positionals, values } = parseArgs({
    args: argv,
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
  configureInstallationTools(values);
  const [command, runtime] = positionals;
  requireCondition(
    command &&
      [
        "init",
        "adopt",
        "diagnose",
        "project",
        "up",
        "dependencies",
        "update",
        "native",
        "reconfigure",
        "admin",
      ].includes(command),
    "USAGE_INSTALLATION_INIT_ADOPT_DIAGNOSE_PROJECT_UP_DEPENDENCIES_UPDATE_NATIVE",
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

function initializeFromOptions(
  run: Run,
  directory: string,
  settings: Settings,
  values: Options,
): Installation {
  const initialFacts = settings.mcp
    ? { workloadsDigest: digest(verifyWorkloads(directory)) }
    : {};
  if (existsSync(join(directory, "authority.json"))) {
    const installation = loadInstallation(directory);
    requireCondition(
      installation.identity.lifecycle === "pending" &&
        digest(settings) === digest(installation.settings),
      "INITIALIZATION_IDENTITY_CONFLICT",
    );
    return installation;
  }

  assertFresh(run, settings);
  if (values.secrets) {
    return persistInstallation(
      directory,
      settings,
      validateSecrets(readJson(values.secrets), settings),
      undefined,
      initialFacts,
    );
  } else if (settings.issuer) {
    requireCondition(
      !existsSync(join(directory, "authority.json")),
      "USE_EXISTING_PERSISTENT_IDENTITY",
    );
    const secrets = newSecrets();
    secrets.oauth = newOAuthSecrets();
    return persistInstallation(
      directory,
      settings,
      secrets,
      undefined,
      initialFacts,
    );
  }
  return initializeInstallation(directory, settings);
}

function adoptFromOptions(
  run: Run,
  directory: string,
  settings: Settings,
  values: Options,
): Installation {
  requireCondition(
    values.settings && values.secrets,
    "ADOPTION_REQUIRES_EXPLICIT_EFFECTIVE_INPUTS",
  );
  const secrets = validateSecrets(readJson(values.secrets), settings);
  const evidence = snapshotEvidence(
    values.backup,
    values.snapshot,
    settings,
    secrets,
  );
  return adopt(run, directory, settings, secrets, evidence, values.build);
}

function saveInstallation(
  command: string,
  directory: string,
  values: Options,
): void {
  const settings = values.settings
    ? validateSettings(readJson(values.settings))
    : newSettings(values.project ?? "", values.context ?? "");
  const run = dockerRunner(settings);
  capabilities(run, settings.context);
  verifyNetworkAvailability(run, settings);
  const installation =
    command === "init"
      ? initializeFromOptions(run, directory, settings, values)
      : adoptFromOptions(run, directory, settings, values);
  if (settings.mcp) {
    installation.identity.workloadsDigest ??= digest(
      verifyWorkloads(directory),
    );
    atomicJson(identityPath(directory), installation.identity);
  }
  assertResources(run, installation);
  console.log(
    "Installation identity saved; no database preparation or runtime activation performed.",
  );
}

function stageReconfiguration(
  run: Run,
  directory: string,
  installation: Installation,
  values: Options,
): void {
  requireCondition(
    values.settings,
    "EXPLICIT_RECONFIGURATION_SETTINGS_REQUIRED",
  );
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
  const settings = validateSettings(readJson(values.settings));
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
      installation.identity.fresh,
      "ISSUER_HISTORY_UNCERTAIN_RECOVER_AUTHORIZED_IDENTITY",
    );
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
  for (const service of [...dependencies, ...runtimes]) {
    const matches = current.filter(
      (container) =>
        container.Config.Labels["com.docker.compose.service"] === service,
    );
    requireCondition(
      matches.length === 1 &&
        (!runtimes.includes(service) ||
          matches[0]?.Config.Image === `architecture-web-${service}:${source}`),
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
      }
    },
    () => {
      installation.identity.caddyExpected = true;
      atomicJson(identityPath(directory), installation.identity);
    },
  );
  installation.identity.lifecycle = "established";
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
  withDatabaseLock(run, installation.settings, source, () => {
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
    if (command === "up" && existsSync(join(directory, "applied.json"))) {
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
      installation.identity.caddy = runtimeReadiness(
        run,
        installation,
        source,
        startedAt,
      );
      delete installation.identity.previousAuthority;
      atomicJson(identityPath(directory), installation.identity);
    }
    console.log(
      command === "dependencies"
        ? "Dependencies prepared; native projections are ready for isolated debugging."
        : "Trusted HTTPS, runtime startup and Worker progress verified. Client CA enrollment and private connector activation remain explicit operator steps.",
    );
  });
}

export function main(argv = process.argv.slice(2)): void {
  const { command, runtime, subject, directoryInput, values } =
    parseInvocation(argv);
  cleanEnvironment(process.env);
  const directory = installationPath(repository, directoryInput);
  if (["init", "adopt"].includes(command)) {
    if (!existsSync(dirname(directory))) {
      requireCondition(
        dirname(directory) === join(repository, ".nolia"),
        "CREATE_PROTECTED_PARENT_FIRST",
      );
      mkdirSync(dirname(directory), { mode: 0o700 });
      protection(dirname(directory), true);
    }
    privateDirectory(directory);
  }
  withInstallationLock(directory, () => {
    if (command === "init" || command === "adopt") {
      saveInstallation(command, directory, values);
      return;
    }
    const installation = loadInstallation(directory);
    requireCondition(
      command !== "dependencies" || installation.settings.mode === "local",
      "DEPENDENCIES_DEBUG_REQUIRES_LOCAL_MODE",
    );
    console.error(
      "Validating protected installation and Compose configuration.",
    );
    cleanCandidate();
    const source = sourceCandidate();
    const run = dockerRunner(installation.settings);
    capabilities(run, installation.settings.context);
    verifyNetworkAvailability(run, installation.settings);
    assertResources(run, installation);
    assertCurrentConfiguration(run, directory, installation);
    if (command === "reconfigure") {
      stageReconfiguration(run, directory, installation, values);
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
