import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

import type { Secrets, Settings } from "./installation-config.ts";
import {
  digest,
  equivalentJson,
  newSecrets,
  origin,
  projectEnvironment,
  rawEnvironment,
  requireCondition,
  validateSecrets,
  validateSettings,
} from "./installation-config.ts";
import { installationTool } from "./installation-tools.ts";

export interface Identity {
  version: 2;
  directoryDigest: string;
  storageDigest?: string;
  lifecycle: "pending" | "established";
  settingsDigest: string;
  secretsDigest: string;
  creationStarted?: boolean;
  workloadsDigest?: string;
  caddyExpected?: boolean;
  caddy?: { certificate: string; key: string };
  previousAuthority?: string;
  stoppedRuntimeAuthority?: string;
}
export interface Installation {
  settings: Settings;
  secrets: Secrets;
  identity: Identity;
}

function validatePathSpelling(path: string): void {
  requireCondition(
    path.length > 0 && !/\p{Cc}/u.test(path),
    "UNSAFE_PATH_SYNTAX",
  );
  const windows = process.platform === "win32";
  const root = parse(path).root;
  requireCondition(
    !windows || root === "" || /^[a-z]:[/\\]$/iu.test(root),
    "UNSAFE_PATH_SYNTAX",
  );
  const parts = path.slice(root.length).split(windows ? /[/\\]/u : "/");
  for (const part of parts) {
    requireCondition(part !== "..", "UNSAFE_PARENT_PATH_COMPONENT");
    if (windows && part !== ".") {
      requireCondition(
        !/[<>:"|?*]/u.test(part) &&
          !/[. ]$/u.test(part) &&
          !/^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:\.|$)/iu.test(part),
        "UNSAFE_PATH_SYNTAX",
      );
    }
  }
}
function pathEntry(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    requireCondition(isAbsolute(path), "UNSAFE_PATH_ROOT");
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}
export function safePath(path: string): string {
  validatePathSpelling(path);
  const absolute = resolve(path);
  const root = parse(absolute).root;
  requireCondition(pathEntry(root)?.isDirectory(), "UNSAFE_PATH_ROOT");
  let cursor = root;
  // Inspect ancestors before touching any child. Keep explicit external roots
  // supported for installationPath, which applies the repository boundary.
  for (const component of absolute
    .slice(root.length)
    .split(sep)
    .filter(Boolean)) {
    const next = join(cursor, component);
    requireCondition(
      basename(component) === component && dirname(next) === cursor,
      "UNSAFE_PATH_SYNTAX",
    );
    const entry = pathEntry(next);
    requireCondition(!entry?.isSymbolicLink(), "UNSAFE_PATH_LINK");
    cursor = entry ? realpathSync.native(next) : next;
  }
  return cursor;
}
const aclScript = `
$ErrorActionPreference = 'Stop'
$path = $env:NOLIA_PROTECTED_PATH
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$item = Get-Item -LiteralPath $path -Force
if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'link' }
if ($env:NOLIA_PROTECT_WRITE -eq 'yes') {
  if ($item.PSIsContainer) {
    $acl = [System.Security.AccessControl.DirectorySecurity]::new()
    $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
  } else {
    $acl = [System.Security.AccessControl.FileSecurity]::new()
    $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow')
  }
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule($rule)
  Set-Acl -LiteralPath $path -AclObject $acl
}
$acl = Get-Acl -LiteralPath $path
if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) { throw 'owner' }
$rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
if ($rules.Count -eq 0) { throw 'empty' }
foreach ($rule in $rules) { if ($rule.IdentityReference.Value -ne $sid.Value -or $rule.AccessControlType -ne 'Allow') { throw 'access' } }
`;
export function protection(path: string, write = false): void {
  path = safePath(path);
  const info = lstatSync(path);
  requireCondition(
    info.isDirectory() || (info.isFile() && info.nlink === 1),
    "UNSAFE_FILE_TYPE",
  );
  if (process.platform === "win32") {
    // PowerShell 7's inherited module path can prevent Windows PowerShell from loading its ACL cmdlets.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => name.toUpperCase() !== "PSMODULEPATH",
      ),
    );
    const aclShell = installationTool("powershell");
    const result = spawnSync(
      aclShell,
      ["-NoProfile", "-NonInteractive", "-Command", aclScript],
      {
        env: {
          ...env,
          NOLIA_PROTECTED_PATH: path,
          NOLIA_PROTECT_WRITE: write ? "yes" : "no",
        },
        windowsHide: true,
        stdio: "pipe",
        timeout: 15_000,
      },
    );
    requireCondition(result.status === 0, "WINDOWS_FILE_PROTECTION_FAILED");
  } else {
    if (write) {
      requireCondition(
        info.uid === process.getuid?.(),
        "UNSAFE_FILE_PERMISSIONS",
      );
      chmodSync(path, info.isDirectory() ? 0o700 : 0o600);
    }
    const current = lstatSync(path);
    requireCondition(
      current.uid === process.getuid?.() && (current.mode & 0o077) === 0,
      "UNSAFE_FILE_PERMISSIONS",
    );
  }
}
export function privateDirectory(path: string): void {
  path = safePath(path);
  const entry = pathEntry(path);
  if (!entry) {
    mkdirSync(path, { mode: 0o700 });
    protection(path, true);
  } else {
    requireCondition(entry.isDirectory(), "UNSAFE_DIRECTORY_TYPE");
    protection(path);
  }
}
export function privateWrite(path: string, value: string): void {
  path = safePath(path);
  protection(dirname(path));
  writeFileSync(path, value, { flag: "wx", mode: 0o600, flush: true });
  protection(path, true);
}
export function privateRead(path: string): string {
  path = safePath(path);
  const checked = lstatSync(path);
  requireCondition(checked.isFile(), "UNSAFE_FILE_TYPE");
  protection(path);
  const flags =
    process.platform === "win32"
      ? constants.O_RDONLY
      : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(path, flags);
  try {
    const actual = fstatSync(fd);
    requireCondition(
      actual.isFile() &&
        actual.nlink === 1 &&
        actual.size <= 1024 * 1024 &&
        actual.dev === checked.dev &&
        actual.ino === checked.ino,
      "UNSAFE_FILE_TYPE",
    );
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}
export function readJson(path: string): unknown {
  try {
    return JSON.parse(privateRead(path));
  } catch {
    throw new Error("PROTECTED_INPUT_UNREADABLE");
  }
}
export function atomicJson(path: string, value: unknown): void {
  path = safePath(path);
  const existing = pathEntry(path);
  requireCondition(
    !existing || (existing.isFile() && existing.nlink === 1),
    "UNSAFE_FILE_TYPE",
  );
  const temporary = path + "." + randomUUID();
  privateWrite(temporary, JSON.stringify(value, null, 2) + "\n");
  renameSync(temporary, path);
  // privateWrite flushes the file. On POSIX also persist the replacement
  // directory entry before a later step can change the installation.
  if (process.platform !== "win32") {
    const fd = openSync(
      dirname(path),
      constants.O_RDONLY | constants.O_DIRECTORY,
    );
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}
export function withInstallationLock<T>(directory: string, work: () => T): T {
  directory = safePath(directory);
  protection(directory);
  const lock = join(directory, "operation.lock");
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    throw new Error("INSTALLATION_LOCKED_RECOVER_EXPLICITLY");
  }
  protection(lock, true);
  try {
    return work();
  } finally {
    rmdirSync(lock);
  }
}
export function authorityDirectory(directory: string, id?: string): string {
  const selected =
    id ?? (readJson(join(directory, "authority.json")) as { id: string }).id;
  requireCondition(
    /^[a-f0-9]{64}$/u.test(selected),
    "INVALID_AUTHORITY_POINTER",
  );
  return join(directory, "authorities", selected);
}
export function identityPath(directory: string): string {
  return join(authorityDirectory(directory), "identity.json");
}
// Bind the sole journal to the original local directory, not to an
// interchangeable copy of its settings, secrets or generation.
function directoryDigest(directory: string): string {
  const path = safePath(directory);
  const { dev, ino } = lstatSync(path, { bigint: true });
  return digest({ path, device: String(dev), inode: String(ino) });
}
export function loadInstallation(directory: string, id?: string): Installation {
  protection(directory);
  const persistent = authorityDirectory(directory, id);
  protection(persistent);
  const settings = validateSettings(
    readJson(join(persistent, "settings.json")),
  );
  const secrets = validateSecrets(
    readJson(join(persistent, "secrets.json")),
    settings,
  );
  const identity = readJson(join(persistent, "identity.json")) as Identity;
  requireCondition(
    identity.version === 2 &&
      identity.directoryDigest === directoryDigest(directory),
    "UNKNOWN_OR_MOVED_INSTALLATION_USE_ORIGINAL_OR_ISOLATED_PROJECT",
  );
  requireCondition(
    (identity.storageDigest === undefined ||
      (typeof identity.storageDigest === "string" &&
        /^[a-f0-9]{64}$/u.test(identity.storageDigest))) &&
      ["pending", "established"].includes(identity.lifecycle) &&
      Object.keys(identity).every((key) =>
        [
          "version",
          "lifecycle",
          "directoryDigest",
          "storageDigest",
          "settingsDigest",
          "secretsDigest",
          "creationStarted",
          "workloadsDigest",
          "caddyExpected",
          "caddy",
          "previousAuthority",
          "stoppedRuntimeAuthority",
        ].includes(key),
      ) &&
      (identity.stoppedRuntimeAuthority === undefined ||
        (typeof identity.stoppedRuntimeAuthority === "string" &&
          /^[a-f0-9]{64}$/u.test(identity.stoppedRuntimeAuthority))) &&
      [identity.creationStarted, identity.caddyExpected].every(
        (value) => value === undefined || typeof value === "boolean",
      ),
    "INVALID_IDENTITY_RECORD",
  );
  requireCondition(
    identity.settingsDigest === digest(settings) &&
      identity.secretsDigest === digest(secrets),
    "PERSISTENT_IDENTITY_CONFLICT_RECOVER_BACKUP",
  );
  return { settings, secrets, identity };
}
export function persistInstallation(
  directory: string,
  settings: Settings,
  secrets: Secrets,
  facts: Pick<Identity, "workloadsDigest"> = {},
): Installation {
  validateSettings(settings);
  validateSecrets(secrets, settings);
  requireCondition(
    !existsSync(join(directory, "authority.json")),
    "INSTALLATION_ALREADY_EXISTS",
  );
  const authorities = join(directory, "authorities");
  if (existsSync(authorities)) {
    requireCondition(
      readdirSync(authorities).length === 0,
      "INTERRUPTED_INITIALIZATION_RECOVER_AUTHORITY",
    );
  }
  // A fixed pending directory prevents retries from creating new keys after interruption.
  const pending = join(directory, "pending-initialization");
  requireCondition(
    !existsSync(pending),
    "INTERRUPTED_INITIALIZATION_RECOVER_PENDING",
  );
  privateDirectory(pending);
  const identity: Identity = {
    ...facts,
    version: 2,
    directoryDigest: directoryDigest(directory),
    lifecycle: "pending",
    settingsDigest: digest(settings),
    secretsDigest: digest(secrets),
  };
  privateWrite(
    join(pending, "settings.json"),
    JSON.stringify(settings, null, 2),
  );
  privateWrite(join(pending, "secrets.json"), JSON.stringify(secrets, null, 2));
  privateWrite(
    join(pending, "identity.json"),
    JSON.stringify(identity, null, 2),
  );
  privateDirectory(authorities);
  const id = digest({ settings, secrets });
  renameSync(pending, join(authorities, id));
  atomicJson(join(directory, "authority.json"), { id });
  return { settings, secrets, identity };
}
export function initializeInstallation(
  directory: string,
  settings: Settings,
): Installation {
  requireCondition(
    !existsSync(join(directory, "pending-initialization")),
    "INTERRUPTED_INITIALIZATION_RECOVER_PENDING",
  );
  if (existsSync(join(directory, "authority.json"))) {
    const installation = loadInstallation(directory);
    requireCondition(
      installation.identity.lifecycle === "pending" &&
        digest(settings) === digest(installation.settings),
      "INITIALIZATION_IDENTITY_CONFLICT",
    );
    return installation;
  }
  return persistInstallation(directory, settings, newSecrets());
}
export function reconfigureInstallation(
  directory: string,
  settings: Settings,
  secrets: Secrets,
  workloadsDigest?: string,
): Installation {
  const current = loadInstallation(directory);
  requireCondition(
    !current.identity.previousAuthority,
    "APPLY_OR_RECOVER_PENDING_RECONFIGURATION_FIRST",
  );
  validateSettings(settings);
  validateSecrets(secrets, settings);
  for (const key of [
    "project",
    "context",
    "database",
    "users",
    "volumes",
  ] as const) {
    requireCondition(
      equivalentJson(settings[key], current.settings[key]),
      "INSTALLATION_IDENTITY_CHANGE_REQUIRES_ISOLATED_PROJECT",
    );
  }
  requireCondition(
    equivalentJson(secrets.passwords, current.secrets.passwords) &&
      secrets.encryptionKey === current.secrets.encryptionKey,
    "CREDENTIAL_ROTATION_REQUIRES_CONTROLLED_MIGRATION",
  );
  requireCondition(
    !current.secrets.oauth ||
      equivalentJson(secrets.oauth, current.secrets.oauth),
    "ISSUER_KEY_CHANGE_REQUIRES_CONTROLLED_ROTATION",
  );
  requireCondition(
    !current.secrets.oauth || origin(settings) === origin(current.settings),
    "ACTIVE_ISSUER_CHANGE_REQUIRES_CONTROLLED_CUTOVER",
  );
  const previousAuthority = digest({
    settings: current.settings,
    secrets: current.secrets,
  });
  const id = digest({ settings, secrets });
  requireCondition(id !== previousAuthority, "CONFIGURATION_UNCHANGED");
  const pending = join(directory, "pending-reconfiguration");
  requireCondition(
    !existsSync(pending),
    "INTERRUPTED_RECONFIGURATION_RECOVER_STAGED_AUTHORITY",
  );
  const identity: Identity = {
    ...current.identity,
    ...(workloadsDigest ? { workloadsDigest } : {}),
    previousAuthority,
    settingsDigest: digest(settings),
    secretsDigest: digest(secrets),
  };
  const target = authorityDirectory(directory, id);
  if (existsSync(target)) {
    // Returning to a completed configuration: verify immutable inputs, but
    // carry forward current lifecycle and trust facts, not historical ones.
    const historical = loadInstallation(directory, id);
    requireCondition(
      !historical.identity.previousAuthority &&
        digest({
          settings: historical.settings,
          secrets: historical.secrets,
        }) === id,
      "INTERRUPTED_RECONFIGURATION_RECOVER_STAGED_AUTHORITY",
    );
    atomicJson(join(target, "identity.json"), identity);
  } else {
    privateDirectory(pending);
    privateWrite(join(pending, "settings.json"), JSON.stringify(settings));
    privateWrite(join(pending, "secrets.json"), JSON.stringify(secrets));
    privateWrite(join(pending, "identity.json"), JSON.stringify(identity));
    renameSync(pending, target);
  }
  atomicJson(join(directory, "authority.json"), { id });
  return { settings, secrets, identity };
}
export interface Generation {
  version: 1;
  id: string;
  source: string;
  configuration: string;
  files: Record<string, string>;
}
export function generationDirectory(directory: string, id: string): string {
  requireCondition(/^[a-f0-9]{64}$/u.test(id), "INVALID_GENERATION_ID");
  return join(directory, "generations", id);
}
function assertProjectionName(name: string): void {
  requireCondition(/^[a-z][a-z0-9.-]*$/u.test(name), "INVALID_PROJECTION_NAME");
}
export function publishGeneration(
  directory: string,
  installation: Installation,
  source: string,
  additions: Record<string, string> = {},
): Generation {
  requireCondition(/^[a-f0-9]{40}$/u.test(source), "INVALID_SOURCE_CANDIDATE");
  const { settings, secrets } = installation;
  const configuration = digest({ settings, secrets });
  const files: Record<string, string> = { ...additions };
  for (const [service, env] of Object.entries(
    projectEnvironment(settings, secrets),
  )) {
    files[service + ".env"] = rawEnvironment(env);
  }
  for (const [service, env] of Object.entries(
    projectEnvironment(settings, secrets, true),
  )) {
    files[service + ".native.json"] = JSON.stringify(env);
  }
  const generation: Generation = {
    version: 1,
    id: digest({ configuration, source, files }),
    configuration,
    source,
    files: Object.fromEntries(
      Object.entries(files).map(([name, data]) => [name, digest(data)]),
    ),
  };
  const generations = join(directory, "generations");
  privateDirectory(generations);
  const target = generationDirectory(directory, generation.id);
  if (!existsSync(target)) {
    const staging = join(generations, ".staging-" + randomUUID());
    privateDirectory(staging);
    for (const [name, data] of Object.entries(files)) {
      assertProjectionName(name);
      privateWrite(join(staging, name), data);
    }
    privateWrite(join(staging, "generation.json"), JSON.stringify(generation));
    renameSync(staging, target);
  }
  verifyGeneration(directory, generation, installation, source);
  atomicJson(join(directory, "current.json"), generation);
  return generation;
}
export function verifyGeneration(
  directory: string,
  generation: Generation,
  installation: Installation,
  source: string,
): void {
  requireCondition(
    generation.version === 1 &&
      generation.source === source &&
      generation.configuration ===
        digest({
          settings: installation.settings,
          secrets: installation.secrets,
        }),
    "STALE_GENERATION_PREPARE_REQUIRED",
  );
  const target = generationDirectory(directory, generation.id);
  protection(target);
  for (const [name, expected] of Object.entries(generation.files)) {
    assertProjectionName(name);
    requireCondition(
      digest(privateRead(join(target, name))) === expected,
      "PARTIAL_OR_MODIFIED_GENERATION",
    );
  }
  requireCondition(
    readdirSync(target).length === Object.keys(generation.files).length + 1,
    "UNEXPECTED_GENERATION_FILES",
  );
}
export function installationPath(repository: string, input: string): string {
  const path = safePath(input);
  requireCondition(
    (process.platform === "win32" || !path.includes("\\")) &&
      !["\r", "\n", ",", "$", "'", '"', "#"].some((character) =>
        path.includes(character),
      ),
    "UNSUPPORTED_INSTALLATION_PATH_CHARACTERS",
  );
  const source = safePath(repository);
  const inside = relative(source, path);
  const outside =
    inside.startsWith(".." + sep) || inside === ".." || isAbsolute(inside);
  if (outside) {
    const fromInstallation = relative(path, source);
    requireCondition(
      isAbsolute(input) &&
        (isAbsolute(fromInstallation) ||
          fromInstallation.startsWith(".." + sep)),
      "INSTALLATION_MUST_BE_EXCLUDED_FROM_SOURCE",
    );
  } else {
    requireCondition(
      inside.startsWith(".nolia" + sep),
      "INSTALLATION_MUST_BE_EXCLUDED_FROM_SOURCE",
    );
  }
  return path;
}
