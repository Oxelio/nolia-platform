import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";

import {
  applyPreparation,
  assertCurrentConfiguration,
  composeArguments,
  main,
  requirePrepared,
  startupPath,
} from "./installation.ts";
import {
  newOAuthSecrets,
  newSecrets,
  newSettings,
  projectEnvironment,
  rawEnvironment,
} from "./installation-config.ts";
import type { Run } from "./installation-docker.ts";
import {
  assertResources,
  composeTopology,
  storageDigest,
  validateModel,
  verifiedDatabase,
} from "./installation-docker.ts";
import type { Installation } from "./installation-state.ts";
import {
  atomicJson,
  identityPath,
  loadInstallation,
  persistInstallation,
  privateDirectory,
  publishGeneration,
  readJson,
  reconfigureInstallation,
} from "./installation-state.ts";

function noDocker(): never {
  assert.fail("Rejected input must not reach Docker");
}

test("installation commands reject ignored and repeated options before selecting a runner", () => {
  for (const args of [
    ["up", "--project", "other"],
    ["update", "--context", "other"],
    ["dependencies", "--settings", "settings.json"],
    ["diagnose", "--build"],
    ["project", "--secrets", "secrets.json"],
    ["reconfigure", "--context", "other"],
    ["native", "api", "--snapshot", "snapshot"],
    ["admin", "id", "example", "--backup", "backup"],
    ["init", "--initialize-issuer"],
  ]) {
    assert.throws(
      () => main([...args, "--dir", "unused"], noDocker),
      /UNEXPECTED_COMMAND_OPTION/u,
    );
  }
  assert.throws(
    () =>
      main(
        ["init", "--dir", "unused", "--project", "first", "--project=second"],
        noDocker,
      ),
    /DUPLICATE_INSTALLATION_OPTION/u,
  );
});

function emptyEngine(): Run {
  return ([command]) => {
    switch (command) {
      case "context":
        return JSON.stringify([
          {
            Name: "default",
            Endpoints: { docker: { Host: "unix:///fixture" } },
          },
        ]);
      case "version":
        return JSON.stringify({ Os: "linux", Version: "28.0" });
      case "compose":
        return "2.30.0";
      case "ps":
      case "network":
      case "volume":
        return "";
      default:
        assert.fail("Unexpected Docker operation");
    }
  };
}

test("explicit targets must match the settings and the pending installation before Docker", () => {
  const scratch = mkdtempSync(join(tmpdir(), "nolia-target-"));
  try {
    const directory = join(scratch, "installation");
    privateDirectory(directory);
    const input = join(directory, "input.json");
    const settings = newSettings("fixture", "default");
    atomicJson(input, settings);
    const options = ["--dir", directory, "--settings", input];
    for (const key of ["project", "context"]) {
      assert.throws(
        () => main(["init", ...options, "--" + key, "other"], noDocker),
        /INSTALLATION_TARGET_CONFLICT/u,
      );
    }
    const saved = persistInstallation(directory, settings, newSecrets());
    for (const key of ["project", "context"]) {
      atomicJson(input, { ...settings, [key]: "other" });
      assert.throws(
        () => main(["init", ...options], noDocker),
        /INITIALIZATION_IDENTITY_CONFLICT/u,
      );
      assert.throws(
        () => main(["reconfigure", ...options], noDocker),
        /INSTALLATION_TARGET_CONFLICT/u,
      );
    }
    assert.deepEqual(loadInstallation(directory), saved);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("pending init accepts equivalent or omitted secrets without replacing the saved authority", () => {
  const scratch = mkdtempSync(join(tmpdir(), "nolia-retry-"));
  try {
    const directory = join(scratch, "installation");
    privateDirectory(directory);
    const settings = join(directory, "input.json");
    const input = join(directory, "supplied.json");
    const secrets = newSecrets();
    atomicJson(settings, newSettings("fixture", "default"));
    atomicJson(input, secrets);
    const init = [
      "init",
      "--dir",
      directory,
      "--settings",
      settings,
      "--context",
      "default",
      "--project",
      "fixture",
    ];
    const supplied = [...init, "--secrets", input];
    main(supplied, emptyEngine);
    const saved = loadInstallation(directory);
    assert.deepEqual(saved.secrets, secrets);
    atomicJson(input, Object.fromEntries(Object.entries(secrets).toReversed()));
    main(supplied, emptyEngine);
    main(init, emptyEngine);
    atomicJson(input, newSecrets());
    assert.throws(() => main(supplied, noDocker), {
      message: "INITIALIZATION_SECRETS_CONFLICT",
    });
    assert.deepEqual(loadInstallation(directory), saved);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("Compose accepts only validated project names as the project operand", () => {
  const settings = newSettings("local_1-dev", "default");
  const args = composeArguments("repo", "bundle", settings);
  assert.equal(args[args.indexOf("-p") + 1], settings.project);
  assert.throws(
    () =>
      composeArguments("repo", "bundle", { ...settings, project: "Fixture" }),
    /INVALID_PROJECT/u,
  );
});

test("automatic startup requires a pristine pending identity and empty Engine inventory", () => {
  const scratch = mkdtempSync(join(tmpdir(), "nolia-startup-"));
  try {
    const directory = join(scratch, "installation");
    privateDirectory(directory);
    const settings = newSettings("fixture", "default");
    const fresh = persistInstallation(directory, settings, newSecrets());
    let resources = "";
    const read: Run = (args) => {
      assert.ok(args[0] === "ps" || args[1] === "ls");
      return args[0] === "volume" ? resources : "";
    };
    assert.equal(startupPath(read, directory, fresh), "initialize");
    resources = settings.volumes.postgres;
    assert.throws(
      () => startupPath(read, directory, fresh),
      /CHOOSE_ISOLATED/u,
    );
    // Explicit update and native preparation share this preflight. A
    // pending second directory may not claim even matching project labels.
    assert.throws(() => assertResources(read, fresh), /CHOOSE_ISOLATED/u);
    resources = "";
    for (const facts of [
      { lifecycle: "established" as const },
      { storageDigest: "a".repeat(64) },
      { creationStarted: true },
      { caddyExpected: true },
      { previousAuthority: "b".repeat(64) },
    ]) {
      assert.throws(
        () =>
          startupPath(read, directory, {
            ...fresh,
            identity: { ...fresh.identity, ...facts },
          }),
        /MISSING_PREPARATION_JOURNAL/u,
      );
    }
    atomicJson(join(directory, "applied.json"), { state: "preparing" });
    assert.throws(() => startupPath(read, directory, fresh), /INTERRUPTED/u);
    fresh.identity.lifecycle = "established";
    assert.equal(startupPath(read, directory, fresh), "resume");
    const generation = publishGeneration(directory, fresh, "a".repeat(40));
    assert.throws(
      () => requirePrepared(directory, generation, "up"),
      /SUCCESSFUL_PREPARATION/u,
    );
  } finally {
    assert.match(relative(tmpdir(), scratch), /^nolia-startup-[^/\\]+$/u);
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("first create binds only its own storage before startup and fails closed on interruption", () => {
  const scratch = mkdtempSync(join(tmpdir(), "nolia-create-"));
  try {
    const settings = newSettings("fixture", "default");
    const source = "c".repeat(40);
    for (const interrupted of [true, false]) {
      const directory = join(scratch, interrupted ? "interrupted" : "created");
      privateDirectory(directory);
      const installation = persistInstallation(
        directory,
        settings,
        newSecrets(),
      );
      const generation = publishGeneration(directory, installation, source);
      let created = false;
      const run: Run = (args) => {
        if (args[0] === "ps" || args[0] === "network") {
          return "";
        }
        if (args[0] === "info") {
          return "synthetic-engine";
        }
        assert.equal(args[0], "volume");
        if (args[1] === "ls") {
          return created ? Object.values(settings.volumes).join("\n") : "";
        }
        assert.equal(args[1], "inspect");
        const name = args[2] ?? "";
        return JSON.stringify([
          {
            Name: name,
            CreatedAt: "2026-01-01T10:00:00Z",
            Driver: "local",
            Labels: {
              "com.docker.compose.project": settings.project,
              "com.docker.compose.volume": name.slice(
                settings.project.length + 1,
              ),
            },
          },
        ]);
      };
      const composition: Run = (args) => {
        const { identity } = loadInstallation(directory);
        assert.equal(identity.creationStarted, true);
        if (args[0] === "create") {
          assert.equal(identity.storageDigest, undefined);
          created = true;
          if (interrupted) {
            throw new Error("CREATE_INTERRUPTED");
          }
          return "";
        }
        assert.equal(args[0], "up");
        assert.equal(args.at(-1), "postgres");
        assert.equal(identity.storageDigest, storageDigest(run, settings));
        throw new Error("STOP_BEFORE_DATABASE_START");
      };
      assert.throws(
        () =>
          applyPreparation(
            run,
            composition,
            directory,
            installation,
            generation,
            source,
            "dependencies",
          ),
        interrupted ? /CREATE_INTERRUPTED/u : /STOP_BEFORE_DATABASE_START/u,
      );
      const saved = loadInstallation(directory);
      assert.throws(() => startupPath(run, directory, saved), /INTERRUPTED/u);
      if (interrupted) {
        assert.throws(() => assertResources(run, saved), /UNKNOWN_STORAGE/u);
      } else {
        assert.deepEqual(assertResources(run, saved), []);
      }
      assert.throws(
        () => requirePrepared(directory, generation, "native"),
        /SUCCESSFUL_PREPARATION/u,
      );
    }
  } finally {
    assert.match(relative(tmpdir(), scratch), /^nolia-create-[^/\\]+$/u);
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("preparation failure blocks runtime startup, with credentials checked before quiescence", () => {
  const settings = newSettings("fixture", "default");
  const secrets = newSecrets();
  const installation: Installation = {
    settings,
    secrets,
    identity: {
      version: 2,
      directoryDigest: "fixture",
      lifecycle: "established",
      settingsDigest: "",
      secretsDigest: "",
    },
  };
  const calls: string[][] = [];
  let databaseCreated = false;
  let engine = "engine";
  let createdAt = "2026-01-01T10:00:00Z";
  let running = true;
  let duplicate = false;
  let healthy = true;
  let roleMissing = false;
  let published = settings.ports.postgres;
  let volume = settings.volumes.postgres;
  let migrationFails = true;
  const database = () => ({
    Id: "database",
    State: {
      Running: running,
      Status: running ? "running" : "exited",
      Health: { Status: healthy ? "healthy" : "unhealthy" },
    },
    Config: {
      Env: Object.entries(projectEnvironment(settings, secrets).postgres).map(
        ([name, value]) => name + "=" + value,
      ),
      Labels: {
        "com.docker.compose.project": settings.project,
        "com.docker.compose.service": "postgres",
      },
    },
    Mounts: [
      { Type: "volume", Name: volume, Destination: "/var/lib/postgresql" },
    ],
    NetworkSettings: {
      Ports: {
        "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: String(published) }],
      },
    },
  });
  const run: Run = (args, input) => {
    calls.push(args);
    if (args[0] === "info") {
      return engine;
    }
    if (args[0] === "volume" && args[1] === "ls") {
      return Object.values(settings.volumes).join("\n");
    }
    if (args[0] === "volume" && args[1] === "inspect") {
      return JSON.stringify([
        {
          Name: args[2],
          CreatedAt: createdAt,
          Driver: "local",
          Labels: {
            "com.docker.compose.project": settings.project,
            "com.docker.compose.volume": args[2]?.endsWith("postgres-data")
              ? "postgres-data"
              : args[2]?.endsWith("redis-data")
                ? "redis-data"
                : "web-caddy-data",
          },
        },
      ]);
    }
    if (args[0] === "ps") {
      return databaseCreated ? "database" : "";
    }
    if (args[0] === "inspect") {
      return JSON.stringify(
        duplicate ? [database(), database()] : [database()],
      );
    }
    if (args[0] === "exec") {
      if (args.at(-1)?.includes("pg_roles")) {
        return roleMissing
          ? settings.users.owner
          : Object.values(settings.users).join("\n");
      }
      if (
        Object.values(secrets.passwords).some(
          (password) => password + "\n" === input,
        )
      ) {
        return "1";
      }
      throw new Error("DATABASE_PASSWORD_REJECTED");
    }
    throw new Error("unexpected read");
  };
  const composition: Run = (args) => {
    calls.push(args);
    if (args.at(-1) === "postgres") {
      databaseCreated = true;
    }
    if (args[0] === "run" && migrationFails) {
      throw new Error("PREPARATION_FAILED");
    }
    return "";
  };
  installation.identity.creationStarted = true;
  assert.throws(() => assertResources(run, installation), /UNKNOWN_STORAGE/u);
  installation.identity.storageDigest = storageDigest(run, settings);
  engine = "different-engine";
  assert.throws(() => assertResources(run, installation), /UNKNOWN_STORAGE/u);
  engine = "engine";
  createdAt = "2026-01-01T11:00:00Z";
  assert.throws(() => assertResources(run, installation), /UNKNOWN_STORAGE/u);
  createdAt = "2026-01-01T10:00:00Z";
  // No host process may receive credentials on ambiguous or stale publication.
  assert.throws(
    () => verifiedDatabase(run, installation),
    /RUNNING_PROJECT_DATABASE/u,
  );
  databaseCreated = true;
  duplicate = true;
  assert.throws(
    () => verifiedDatabase(run, installation),
    /RUNNING_PROJECT_DATABASE/u,
  );
  duplicate = false;
  running = false;
  assert.throws(
    () => verifiedDatabase(run, installation),
    /RUNNING_PROJECT_DATABASE/u,
  );
  running = true;
  healthy = false;
  assert.throws(
    () => verifiedDatabase(run, installation),
    /RUNNING_PROJECT_DATABASE/u,
  );
  healthy = true;
  published++;
  assert.throws(() => verifiedDatabase(run, installation), /PUBLISHED_PORT/u);
  published--;
  volume = "wrong-volume";
  assert.throws(() => verifiedDatabase(run, installation), /MOUNT_CONFLICT/u);
  volume = settings.volumes.postgres;
  assert.equal(
    calls.some((args) => args[0] === "exec"),
    false,
  );

  const scratch = mkdtempSync(join(tmpdir(), "nolia-admission-"));
  try {
    const directory = join(scratch, "installation");
    privateDirectory(directory);
    const saved = persistInstallation(directory, settings, secrets);
    saved.identity.lifecycle = "established";
    saved.identity.creationStarted = true;
    saved.identity.storageDigest = installation.identity.storageDigest;
    atomicJson(identityPath(directory), saved.identity);
    const source = "a".repeat(40);
    const generation = publishGeneration(directory, saved, source);
    const path = join(directory, "applied.json");
    atomicJson(path, {
      state: "prepared",
      generation: generation.id,
      source,
      mode: "compose",
    });
    requirePrepared(directory, generation, "up");
    const copy = join(scratch, "copy");
    privateDirectory(copy);
    persistInstallation(copy, settings, secrets);
    atomicJson(identityPath(copy), saved.identity);
    atomicJson(join(copy, "applied.json"), readJson(path));
    assert.throws(() => loadInstallation(copy), /UNKNOWN_OR_MOVED/u);
    const prepare = (command: string) =>
      applyPreparation(
        run,
        (args, input) => {
          assert.equal(
            (readJson(path) as { state: string }).state,
            "preparing",
          );
          return composition(args, input);
        },
        directory,
        saved,
        generation,
        source,
        command,
      );
    assert.throws(() => prepare("update"), /PREPARATION_FAILED/u);
    assert.equal(
      calls.some((args) => args[0] === "up" && args.includes("api")),
      false,
    );
    assert.equal(calls.filter((args) => args[0] === "exec").length, 11);
    assert.equal(calls.filter((args) => args[0] === "run").length, 1);
    // The copy still has the old prepared journal. It cannot authorize
    // restart, native or admin after this failed same-generation retry.
    assert.throws(() => loadInstallation(copy), /UNKNOWN_OR_MOVED/u);
    for (const command of ["up", "native", "admin"] as const) {
      assert.throws(
        () => requirePrepared(directory, generation, command),
        /SUCCESSFUL_PREPARATION/u,
      );
    }
    migrationFails = false;
    roleMissing = true;
    saved.identity.lifecycle = "pending";
    saved.identity.creationStarted = true;
    assert.throws(() => prepare("dependencies"), /MISSING_PROVISIONED_ROLE/u);
    assert.throws(
      () => requirePrepared(directory, generation, "native"),
      /SUCCESSFUL_PREPARATION/u,
    );
    roleMissing = false;
    prepare("dependencies");
    requirePrepared(directory, generation, "native");
    requirePrepared(directory, generation, "admin");
    assert.throws(
      () => requirePrepared(directory, generation, "up"),
      /SUCCESSFUL_PREPARATION/u,
    );
    // Native A -> B -> A never starts Web. Its original, stopped A
    // projection is not a pending reconfiguration and cannot admit a restart.
    const callsBefore = calls.length;
    const requested = structuredClone(settings);
    requested.ports.web++;
    const web = {
      State: { Running: false },
      Config: {
        Labels: { "com.docker.compose.service": "web" },
        Env: Object.entries(projectEnvironment(settings, secrets).web).map(
          ([name, value]) => name + "=" + value,
        ),
      },
      HostConfig: {
        PortBindings: {
          "443/tcp": [
            { HostIp: "127.0.0.1", HostPort: String(settings.ports.web) },
          ],
        },
      },
    };
    const inventory: Run = (args) =>
      args[0] === "ps" ? "web" : JSON.stringify([web]);
    for (const target of [requested, settings]) {
      const next = reconfigureInstallation(directory, target, secrets);
      const nativeGeneration = publishGeneration(directory, next, source);
      assertCurrentConfiguration(inventory, directory, next);
      applyPreparation(
        run,
        composition,
        directory,
        next,
        nativeGeneration,
        source,
        "dependencies",
      );
      const loaded = loadInstallation(directory);
      assert.equal(loaded.identity.previousAuthority, undefined);
      assert.equal(loaded.identity.caddyExpected, undefined);
      assertCurrentConfiguration(inventory, directory, loaded);
      requirePrepared(directory, nativeGeneration, "native");
      assert.throws(
        () => requirePrepared(directory, nativeGeneration, "up"),
        /SUCCESSFUL_PREPARATION/u,
      );
      if (target === requested) {
        web.State.Running = true;
        assert.throws(() =>
          assertCurrentConfiguration(inventory, directory, loaded),
        );
        web.State.Running = false;
      }
    }
    assert.equal(
      calls.slice(callsBefore).some((args) => args.includes("web")),
      false,
    );
    assert.deepEqual(loadInstallation(directory).secrets, secrets);
    prepare("update");
    requirePrepared(directory, generation, "up");
    requirePrepared(directory, generation, "admin");
    assert.throws(
      () => requirePrepared(directory, generation, "native"),
      /SUCCESSFUL_PREPARATION/u,
    );
  } finally {
    assert.match(relative(tmpdir(), scratch), /^nolia-admission-[^/\\]+$/u);
    rmSync(scratch, { recursive: true, force: true });
  }
});

const dockerEnabled = process.env["TEST_INSTALLATION_DOCKER"] === "1";
test(
  "actual Compose models and raw environment round trips",
  { skip: !dockerEnabled, timeout: 120_000 },
  () => {
    const scratch = mkdtempSync(join(tmpdir(), "nolia-compose-model-"));
    const project = "nolia-model-" + Date.now();
    try {
      for (const [mode, port, issuer, mcp] of [
        ["local", 443, false, false],
        ["local", 5443, true, false],
        ["local", 5173, true, true],
        ["private", 443, true, true],
      ] as const) {
        const settings = newSettings(project, "default");
        settings.mode = mode;
        settings.ports.web = port;
        settings.issuer = issuer;
        settings.mcp = mcp;
        const secrets = newSecrets();
        if (issuer) {
          secrets.oauth = newOAuthSecrets();
        }
        if (mode === "private") {
          settings.hostname = "nolia-web.internal";
          secrets.tunnelToken = "synthetic-token";
        }
        // These are synthetic inputs, independent of every real installation.
        secrets.passwords.api = " $='\"#\\ end ";
        const installation: Installation = {
          settings,
          secrets,
          identity: {
            version: 2,
            directoryDigest: "fixture",
            lifecycle: "pending",
            settingsDigest: "",
            secretsDigest: "",
          },
        };
        for (const [name, env] of Object.entries(
          projectEnvironment(settings, secrets),
        )) {
          writeFileSync(join(scratch, name + ".env"), rawEnvironment(env));
        }
        const topology = composeTopology(settings, scratch, "a".repeat(40));
        topology["NOLIA_MCP_GATEWAY_TLS_DIR"] = scratch.replaceAll("\\", "/");
        topology["NOLIA_MCP_PROTOCOL_TLS_DIR"] = scratch.replaceAll("\\", "/");
        topology["NOLIA_TUNNEL_TOKEN_FILE"] = join(
          scratch,
          "tunnel-token",
        ).replaceAll("\\", "/");
        writeFileSync(
          join(scratch, "compose.env"),
          Object.entries(topology)
            .map(([name, value]) => name + "='" + value + "'")
            .join("\n"),
        );
        writeFileSync(join(scratch, "tunnel-token"), "synthetic-token");
        const result = spawnSync(
          "docker",
          [
            ...composeArguments(resolve("."), scratch, settings),
            "config",
            "--format",
            "json",
          ],
          { encoding: "utf8", timeout: 30_000 },
        );
        assert.equal(
          result.status,
          0,
          "merged model must validate without printing its environment",
        );
        validateModel(JSON.parse(result.stdout), installation);
        const services = JSON.parse(result.stdout).services as Record<
          string,
          { ports?: unknown[]; networks?: Record<string, unknown> }
        >;
        assert.equal(Boolean(services["mcp"]), mcp);
        if (mcp) {
          assert.deepEqual(Object.keys(services["mcp"]?.networks ?? {}), [
            "mcp-exchange",
          ]);
        }
        if (mode === "private") {
          assert.equal(services["web"]?.ports?.length ?? 0, 0);
        }
      }
      const raw = join(scratch, "raw");
      mkdirSync(raw);
      const cases = {
        SPACES: " leading trailing ",
        DOLLARS: "${UNSET}$ONE$$two",
        QUOTES: "a'\"b",
        BACKSLASHES: "x\\y\\'z\\\\",
        JSON: JSON.stringify({ keys: ["$one", "a#b"] }),
      };
      writeFileSync(join(raw, "runtime.env"), rawEnvironment(cases));
      writeFileSync(
        join(raw, "compose.yml"),
        "services:\n  fixture:\n    image: node:26.8.1-alpine3.24\n    network_mode: none\n    user: '65532:65532'\n    read_only: true\n    env_file:\n      - path: runtime.env\n        format: raw\n",
      );
      const result = spawnSync(
        "docker",
        [
          "compose",
          "-p",
          project,
          "-f",
          join(raw, "compose.yml"),
          "run",
          "--rm",
          "--no-deps",
          "-T",
          "fixture",
          "node",
          "-e",
          "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{process.exit(Object.entries(JSON.parse(s)).every(([k,v])=>process.env[k]===v)?0:1)});",
        ],
        { input: JSON.stringify(cases), encoding: "utf8", timeout: 30_000 },
      );
      assert.equal(
        result.status,
        0,
        "actual raw env runtime values must match exactly",
      );
      writeFileSync(join(scratch, "empty.env"), "");
      for (const filename of [
        "compose.iam-test.yml",
        "compose.manual-oauth.yml",
        "compose.o2-mailpit-test.yml",
      ]) {
        const fixture = spawnSync(
          "docker",
          [
            "compose",
            "--env-file",
            join(scratch, "empty.env"),
            "-f",
            filename,
            "config",
            "--format",
            "json",
          ],
          { encoding: "utf8", timeout: 30_000 },
        );
        assert.equal(
          fixture.status,
          0,
          "isolated fixture needs no managed configuration",
        );
        assert.equal(fixture.stdout.includes(scratch), false);
      }
    } finally {
      assert.match(
        relative(tmpdir(), scratch),
        /^nolia-compose-model-[^/\\]+$/u,
      );
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test("managed overlay is opt-in and hardware selection is explicit", () => {
  const s = newSettings("fixture", "default");
  assert.ok(
    !composeArguments("/candidate", "/bundle", s).some((x) =>
      x.includes("managed-analysis"),
    ),
  );
  for (const backend of ["cpu", "amd", "nvidia"] as const) {
    s.managedAnalyzer = {
      backend,
      issuer: "issuer",
      generation: "g1",
      publicKey: "k".repeat(43),
      imageDigest: "sha256:" + "a".repeat(64),
      modelDigest: "sha256:" + "b".repeat(64),
    };
    const a = composeArguments("/candidate", "/bundle", s);
    assert.ok(a.includes(join("/candidate", "compose.managed-analysis.yml")));
    assert.equal(
      a.filter((x) => x.includes("managed-analysis.")).length,
      backend === "cpu" ? 1 : 2,
    );
  }
  delete s.managedAnalyzer;
  assert.ok(
    !composeArguments("/candidate", "/bundle", s).some((x) =>
      x.includes("managed-analysis"),
    ),
  );
});

test(
  "managed Web projection rejects invalid descriptors without writing an index",
  { skip: process.platform === "win32" },
  () => {
    const temp = mkdtempSync(join(tmpdir(), "nolia-managed-index-"));
    const assets = join(temp, "assets"),
      output = join(temp, "site");
    const marker = 'name="nolia-managed-analysis" content=""';
    const script = resolve(
      import.meta.dirname,
      "../apps/web/project-managed-index.sh",
    );
    const project = (descriptor: string) =>
      spawnSync("/bin/sh", [script, descriptor, assets, output]);
    try {
      mkdirSync(assets);
      writeFileSync(join(assets, "index.html"), marker);
      for (const bad of [
        "",
        "a/b",
        "a=",
        "a$b",
        "ié",
        "ab\ncd",
        "a".repeat(4097),
      ]) {
        assert.equal(project(bad).status, 1);
        assert.equal(existsSync(output), false);
      }
      const valid = "Aa0_-".padEnd(4096, "z");
      assert.equal(project(valid).status, 0);
      assert.equal(
        readFileSync(join(output, "index.html"), "utf8"),
        'name="nolia-managed-analysis" content="' + valid + '"',
      );
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  },
);
