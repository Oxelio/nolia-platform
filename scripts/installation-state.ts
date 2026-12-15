import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { Secrets, Settings } from "./installation-config.ts";
import {
  digest,
  newSecrets,
  projectEnvironment,
  rawEnvironment,
  requireCondition,
  validateSecrets,
  validateSettings,
} from "./installation-config.ts";

export interface Identity {
  version: 1;
  lifecycle: "pending" | "established";
  settingsDigest: string;
  secretsDigest: string;
  adoption?: { backup: string; snapshot: string };
}
export interface Installation {
  settings: Settings;
  secrets: Secrets;
  identity: Identity;
}

export function safePath(path: string): string {
  const absolute = resolve(path);
  let cursor = absolute;
  while (true) {
    if (existsSync(cursor)) {
      requireCondition(!lstatSync(cursor).isSymbolicLink(), "UNSAFE_PATH_LINK");
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return absolute;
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
if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or -not $acl.AreAccessRulesProtected) { throw 'owner' }
$rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
if ($rules.Count -eq 0) { throw 'empty' }
foreach ($rule in $rules) { if ($rule.IdentityReference.Value -ne $sid.Value -or $rule.AccessControlType -ne 'Allow') { throw 'access' } }
`;
let aclShell: string | undefined;
export function protection(path: string, write = false): void {
  safePath(path);
  if (process.platform === "win32") {
    // PowerShell 7's inherited module path can prevent Windows PowerShell from loading its ACL cmdlets.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => name.toUpperCase() !== "PSMODULEPATH",
      ),
    );
    aclShell ??=
      spawnSync(
        "pwsh.exe",
        ["-NoProfile", "-NonInteractive", "-Command", "exit 0"],
        { windowsHide: true, stdio: "ignore", timeout: 10_000 },
      ).status === 0
        ? "pwsh.exe"
        : "powershell.exe";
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
    const info = lstatSync(path);
    if (write) {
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
  safePath(path);
  if (!existsSync(path)) {
    mkdirSync(path, { mode: 0o700 });
    protection(path, true);
  } else {
    protection(path);
  }
}
export function privateWrite(path: string, value: string): void {
  safePath(path);
  protection(dirname(path));
  writeFileSync(path, value, { flag: "wx", mode: 0o600, flush: true });
  protection(path, true);
}
export function privateRead(path: string): string {
  safePath(path);
  protection(path);
  requireCondition(
    lstatSync(path).isFile() && lstatSync(path).nlink === 1,
    "UNSAFE_FILE_TYPE",
  );
  return readFileSync(path, "utf8");
}
export function readJson(path: string): unknown {
  try {
    return JSON.parse(privateRead(path));
  } catch {
    throw new Error("PROTECTED_INPUT_UNREADABLE");
  }
}
export function atomicJson(path: string, value: unknown): void {
  const temporary = path + "." + randomUUID();
  privateWrite(temporary, JSON.stringify(value, null, 2) + "\n");
  renameSync(temporary, path);
}
export function withInstallationLock<T>(directory: string, work: () => T): T {
  safePath(directory);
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
export function loadInstallation(directory: string): Installation {
  protection(directory);
  const persistent = join(directory, "persistent");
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
    identity.version === 1 &&
      ["pending", "established"].includes(identity.lifecycle),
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
  adoption?: Identity["adoption"],
): Installation {
  validateSettings(settings);
  validateSecrets(secrets, settings);
  const target = join(directory, "persistent");
  requireCondition(!existsSync(target), "INSTALLATION_ALREADY_EXISTS");
  // A fixed pending directory prevents retries from creating new keys after interruption.
  const pending = join(directory, "pending-initialization");
  requireCondition(
    !existsSync(pending),
    "INTERRUPTED_INITIALIZATION_RECOVER_PENDING",
  );
  privateDirectory(pending);
  const identity: Identity = {
    version: 1,
    lifecycle: adoption ? "established" : "pending",
    settingsDigest: digest(settings),
    secretsDigest: digest(secrets),
    ...(adoption ? { adoption } : {}),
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
  renameSync(pending, target);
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
  if (existsSync(join(directory, "persistent"))) {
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
      requireCondition(/^[a-z0-9.-]+$/u.test(name), "INVALID_PROJECTION_NAME");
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
    requireCondition(/^[a-z0-9.-]+$/u.test(name), "INVALID_PROJECTION_NAME");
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
  const inside = relative(resolve(repository), path);
  if (
    !inside.startsWith(".." + sep) &&
    inside !== ".." &&
    !isAbsolute(inside)
  ) {
    requireCondition(
      inside.startsWith(".nolia" + sep),
      "INSTALLATION_MUST_BE_EXCLUDED_FROM_SOURCE",
    );
  }
  return path;
}
