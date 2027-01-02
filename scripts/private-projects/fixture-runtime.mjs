/** Bound disposable command and file authority for the private-project qualification. */
import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
const win = process.platform === "win32";
export const repositoryRoot = realpathSync(
  fileURLToPath(new URL("../../", import.meta.url)),
);
export const providerFile = join(
  repositoryRoot,
  "deployment/private-projects/compose.yml",
);
export const fixtureFile = join(
  repositoryRoot,
  "scripts/private-projects/fixture-compose.yml",
);
export function fixtureName(raw) {
  if (
    typeof raw !== "string" ||
    raw.trim() !== raw ||
    !/^nolia239-[a-z0-9][a-z0-9-]{0,40}$/u.test(raw)
  )
    throw new Error("Invalid disposable project identifier");
  return raw;
}
export function fixtureDirectory(project) {
  const name = fixtureName(project);
  return join(realpathSync(tmpdir()), name);
}
export function requireFixtureDirectory(project) {
  const dir = fixtureDirectory(project);
  if (
    typeof process.env.NOLIA_PROJECT_SECRETS !== "string" ||
    resolve(process.env.NOLIA_PROJECT_SECRETS) !== dir ||
    realpathSync(dir) !== dir ||
    !lstatSync(dir).isDirectory()
  )
    throw new Error("Expected the dedicated protected fixture directory");
  if (!win) {
    const stat = lstatSync(dir);
    if (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)
      throw new Error("Fixture directory is not private");
  }
  return dir;
}
const material = {
  installation: /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/u,
  "pg-admin": /^[a-f\d]{64}$/u,
  "pg-app": /^[a-f\d]{64}$/u,
  "credential-key": /^[A-Za-z\d+/]{43}=$/u,
  "forge-secret": /^[a-f\d]{96}$/u,
  "forge-internal": /^[a-f\d]{128}$/u,
  provisioner: /^[A-Za-z\d_-]{43}aA9!$/u,
  "org-id": /^[1-9]\d{0,14}$/u,
};
function secretFile(dir, key, optional = false) {
  if (!Object.hasOwn(material, key))
    throw new Error("Unknown fixture material");
  const file = join(dir, key);
  try {
    const stat = lstatSync(file);
    if (
      !stat.isFile() ||
      realpathSync(file) !== file ||
      (!win && (stat.mode & 0o077) !== 0)
    )
      throw new Error("Expected a protected regular fixture file");
  } catch (error) {
    if (optional && error?.code === "ENOENT") {
      return null;
    }
    throw error;
  }
  return file;
}
export function readSecret(project, key, optional = false) {
  const dir = requireFixtureDirectory(project);
  const file = secretFile(dir, key, optional);
  if (file === null) return null;
  const value = readFileSync(file, "utf8").trim();
  if (!material[key].test(value)) throw new Error("Invalid fixture material");
  return value;
}
export function containerId(raw) {
  if (
    typeof raw !== "string" ||
    raw.trim() !== raw ||
    !/^[a-f\d]{12,64}$/u.test(raw)
  )
    throw new Error("Invalid disposable container identity");
  return raw;
}
function fixedEnvironment(project) {
  // Keep the installed client and its standard plugin path, not inherited caller PATH,
  // Docker host/context overrides, or arbitrary Compose variable overrides.
  const e = {
    PATH: win
      ? String.raw`C:\WINDOWS\system32;C:\Program Files\Docker\Docker\resources\bin`
      : "/usr/bin:/bin:/usr/sbin:/sbin",
  };
  if (win) {
    e.SystemRoot = String.raw`C:\WINDOWS`;
    e.WINDIR = e.SystemRoot;
  }
  e.DOCKER_HOST = win
    ? "npipe:////./pipe/docker_engine"
    : "unix:///var/run/docker.sock";
  if (project) {
    e.NOLIA_PROJECT_SECRETS = requireFixtureDirectory(project);
    e.NOLIA239_FIXTURE_NAME = fixtureName(project);
  }
  return e;
}
export function runFixed(command, args, options = {}) {
  const binaries = win
    ? {
        docker: String.raw`C:\Program Files\Docker\Docker\resources\bin\docker.exe`,
        compose: String.raw`C:\Program Files\Docker\Docker\resources\bin\docker-compose.exe`,
        whoami: String.raw`C:\WINDOWS\system32\whoami.exe`,
        icacls: String.raw`C:\WINDOWS\system32\icacls.exe`,
      }
    : {
        docker: "/usr/bin/docker",
        compose: [
          "/usr/libexec/docker/cli-plugins/docker-compose",
          "/usr/lib/docker/cli-plugins/docker-compose",
          "/usr/bin/docker-compose",
        ].find((p) => existsSync(p)),
      };
  const executable = Object.hasOwn(binaries, command)
    ? binaries[command]
    : undefined;
  if (
    !executable ||
    !Array.isArray(args) ||
    args.some((a) => typeof a !== "string" || /[\0\r\n]/u.test(a))
  )
    throw new Error("Invalid fixed fixture command");
  const env = fixedEnvironment(options.project);
  if (options.image) {
    if (
      !/^architecture-web-worker:nolia239-[a-z\d-]{1,41}$/u.test(options.image)
    )
      throw new Error("Invalid candidate image");
    env.NOLIA239_WORKER_IMAGE = options.image;
  }
  const actualArgs =
    command === "docker"
      ? [
          "--host",
          win
            ? "npipe:////./pipe/docker_engine"
            : "unix:///var/run/docker.sock",
          ...args,
        ]
      : args;
  try {
    const result = execFileSync(executable, actualArgs, {
      cwd: repositoryRoot,
      env,
      encoding: "utf8",
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      input: options.input,
      maxBuffer: 3e6,
    });
    return options.preserveWhitespace ? result : result.trim();
  } catch (error) {
    const status = Number.isInteger(error?.status)
      ? String(error.status)
      : "unavailable";
    throw new Error(
      "Fixed local " + command + " command failed (" + status + ")",
    );
  }
}
function boundedCompose(name, args) {
  if (args[0] !== "-p" || args[1] !== name) {
    throw new Error("Invalid fixture Compose project");
  }
  const files = new Set([
    providerFile,
    fixtureFile,
    join(repositoryRoot, "compose.private-projects-worker-fixture.yml"),
    join(repositoryRoot, "compose.private-projects.yml"),
  ]);
  const checked = ["-p", name];
  let i = 2;
  while (args[i] === "-f") {
    const path = resolve(repositoryRoot, args[i + 1] ?? "");
    if (!files.has(path) || checked.includes(path)) {
      throw new Error("Invalid private fixture Compose file");
    }
    checked.push("-f", path);
    i += 2;
  }
  const action = args[i];
  if (
    checked.length === 2 ||
    !["up", "down", "ps", "port", "config", "rm", "stop"].includes(action) ||
    args
      .slice(i + 1)
      .some((x) =>
        /^(-p|-f|--project-name|--file|--env-file|--project-directory)(=|$)/u.test(
          x,
        ),
      )
  ) {
    throw new Error("Invalid private fixture Compose action");
  }
  return [...checked, ...args.slice(i)];
}
function boundedImage(name, args) {
  const tag = "architecture-web-worker:" + name;
  const list = (owned) => [
    "image",
    "ls",
    "--filter",
    "reference=" + tag,
    ...(owned
      ? ["--filter", "label=nolia.private-project-fixture=" + name]
      : []),
    "--format",
    "{{.Repository}}:{{.Tag}}",
  ];
  const actual = JSON.stringify(args);
  if (
    ![list(false), list(true), ["image", "rm", tag]].some(
      (valid) => JSON.stringify(valid) === actual,
    )
  ) {
    throw new Error("Invalid disposable image action");
  }
  return args;
}
function boundedDocker(name, args) {
  const action = args[0];
  if (action === "image") return boundedImage(name, args);
  if (
    ![
      "inspect",
      "exec",
      "stop",
      "start",
      "logs",
      "run",
      "build",
      "network",
      "volume",
    ].includes(action)
  ) {
    throw new Error("Invalid disposable Docker action");
  }
  if (
    action === "build" &&
    JSON.stringify(args) !==
      JSON.stringify([
        "build",
        "--quiet",
        "--file",
        "apps/worker/Dockerfile",
        "--tag",
        "architecture-web-worker:" + name,
        "--label",
        "nolia.private-project-fixture=" + name,
        ".",
      ])
  ) {
    throw new Error("Invalid candidate image build");
  }
  if (
    ["network", "volume"].includes(action) &&
    args[1] === "rm" &&
    !(
      action === "network"
        ? [name + "_default"]
        : [name + "_project-worker-secrets", name + "_project-reader"]
    ).includes(args[2])
  ) {
    throw new Error("Invalid disposable resource");
  }
  if (["start", "stop"].includes(action)) {
    containerId(args[1]);
  }
  return args;
}
export function docker(project, args, options = {}) {
  const name = fixtureName(project);
  return args[0] === "compose"
    ? runFixed("compose", boundedCompose(name, args.slice(1)), {
        ...options,
        project: name,
      })
    : runFixed("docker", boundedDocker(name, args), {
        ...options,
        project: name,
      });
}
export function compose(project, args, options = {}) {
  return docker(
    project,
    [
      "compose",
      "-p",
      fixtureName(project),
      "-f",
      providerFile,
      ...(options.testDatabase ? ["-f", fixtureFile] : []),
      ...args,
    ],
    options,
  );
}
export const byName = (a, b) => a.localeCompare(b, "en");
