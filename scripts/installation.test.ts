import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";

import {
  applyPreparation,
  composeArguments,
  requirePrepared,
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
  composeTopology,
  validateModel,
  verifiedDatabase,
} from "./installation-docker.ts";
import type { Installation } from "./installation-state.ts";
import {
  atomicJson,
  persistInstallation,
  privateDirectory,
  publishGeneration,
  readJson,
} from "./installation-state.ts";

test("preparation failure blocks runtime startup, with credentials checked before quiescence", () => {
  const settings = newSettings("fixture", "default");
  const secrets = newSecrets();
  const installation: Installation = {
    settings,
    secrets,
    identity: {
      version: 1,
      lifecycle: "established",
      settingsDigest: "",
      secretsDigest: "",
    },
  };
  const calls: string[][] = [];
  let databaseCreated = false;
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
    if (args[0] === "volume" && args[1] === "ls") {
      return Object.values(settings.volumes).join("\n");
    }
    if (args[0] === "volume" && args[1] === "inspect") {
      return JSON.stringify([
        {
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
    const saved = persistInstallation(directory, settings, secrets, {
      backup: "fixture",
      snapshot: "fixture",
    });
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
    for (const command of ["up", "native", "admin"] as const) {
      assert.throws(
        () => requirePrepared(directory, generation, command),
        /SUCCESSFUL_PREPARATION/u,
      );
    }
    migrationFails = false;
    roleMissing = true;
    saved.identity.lifecycle = "pending";
    saved.identity.fresh = true;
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
            version: 1,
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
