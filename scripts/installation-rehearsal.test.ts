import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmdirSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { composeArguments } from "./installation.ts";
import {
  digest,
  managedVariable,
  newSettings,
  requireCondition,
} from "./installation-config.ts";
import {
  containers,
  operationName,
  verifyNetworkAvailability,
} from "./installation-docker.ts";
import type { Generation, Installation } from "./installation-state.ts";
import {
  atomicJson,
  authorityDirectory,
  loadInstallation,
  privateDirectory,
  privateRead,
  privateWrite,
  protection,
  readJson,
} from "./installation-state.ts";

test(
  "disposable installation preserves populated state through native operation, feature enrollment and adoption",
  {
    skip: process.env["RUN_INSTALLATION_REHEARSAL"] !== "1",
    timeout: 1_800_000,
  },
  async (t) => {
    const repository = resolve(".");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !managedVariable.test(name),
      ),
    );
    const source = spawnSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).stdout.trim();
    const project = "nolia313-" + randomBytes(6).toString("hex");
    const root = join(repository, ".nolia", "rehearsal-" + project);
    privateDirectory(join(repository, ".nolia"));
    privateDirectory(root);
    let directory = join(root, "installation");
    let native: ReturnType<typeof spawn> | undefined;
    const context = spawnSync("docker", ["context", "show"], {
      env,
      encoding: "utf8",
    }).stdout.trim();
    const execute = (
      command: string,
      args: string[],
      input?: string | Buffer,
      allowFailure = false,
    ) => {
      const result = spawnSync(command, args, {
        cwd: repository,
        env,
        input,
        encoding: "utf8",
        windowsHide: true,
        timeout: 1_200_000,
        maxBuffer: 32 * 1024 * 1024,
      });
      if (!allowFailure) {
        assert.equal(
          result.status,
          0,
          "rehearsal command failed: " +
            command +
            " " +
            args.slice(0, 3).join(" ") +
            "; " +
            (result.stderr.match(/^[A-Z][A-Z_]+$/gmu)?.at(-1) ?? "check phase"),
        );
      }
      return result;
    };
    const codec = (key: string) => ({
      seal: (value: string) =>
        execute(
          process.execPath,
          ["apps/api/test/installation-preservation.ts"],
          JSON.stringify({ key, value, operation: "seal" }),
        ).stdout,
      open: (value: string) =>
        execute(
          process.execPath,
          ["apps/api/test/installation-preservation.ts"],
          JSON.stringify({ key, value, operation: "open" }),
        ).stdout,
    });
    const docker = (args: string[], input?: string) =>
      execute("docker", ["--context", context, ...args], input).stdout.trim();
    const cli = (args: string[], allowFailure = false) => {
      console.log("installation rehearsal:", args[0]);
      return execute(
        process.execPath,
        ["scripts/installation.ts", ...args],
        undefined,
        allowFailure,
      );
    };
    const composition = (args: string[]) => {
      const installation = loadInstallation(directory);
      const generation = readJson(
        join(directory, "current.json"),
      ) as Generation;
      return docker([
        ...composeArguments(
          repository,
          join(directory, "launch", generation.id),
          installation.settings,
        ),
        ...args,
      ]);
    };
    const sql = (statement: string, database?: string) => {
      const installation = loadInstallation(directory);
      const container = containers(docker, project).find(
        (item) =>
          item.Config.Labels["com.docker.compose.service"] === "postgres",
      );
      requireCondition(container, "REHEARSAL_DATABASE_MISSING");
      return docker(
        [
          "exec",
          "-i",
          container.Id,
          "sh",
          "-c",
          'IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -X -w -v ON_ERROR_STOP=1 -At -h 127.0.0.1 -U "$1" -d "$2" -c "$3"',
          "rehearsal",
          installation.settings.users.owner,
          database ?? installation.settings.database,
          statement,
        ],
        installation.secrets.passwords.owner + "\n",
      );
    };
    const availablePort = async () => {
      for (let attempt = 0; attempt < 30; attempt++) {
        const port = 20000 + (randomBytes(2).readUInt16BE() % 10000);
        const available = await new Promise<boolean>((done) => {
          const socket = createServer();
          socket.once("error", () => done(false));
          socket.listen(port, "127.0.0.1", () =>
            socket.close(() => done(true)),
          );
        });
        if (available) {
          return port;
        }
      }
      throw new Error("REHEARSAL_PORT_UNAVAILABLE");
    };
    const settings = newSettings(project, context);
    const ports = new Set<number>();
    while (ports.size < 5) {
      ports.add(await availablePort());
    }
    const [web, postgres, redis, smtp, mailpit] = [...ports];
    requireCondition(
      web && postgres && redis && smtp && mailpit,
      "REHEARSAL_PORT_SELECTION_FAILED",
    );
    settings.ports = { web, postgres, redis, smtp, mailpit };
    let networkSelected = false;
    for (let attempt = 0; attempt < 30 && !networkSelected; attempt++) {
      const prefix = "10.237." + randomBytes(1)[0];
      settings.network = {
        webSubnet: prefix + ".0/28",
        webAddress: prefix + ".2",
        ingressSubnet: prefix + ".16/28",
        webMcpAddress: prefix + ".18",
        gatewayPublicAddress: prefix + ".19",
        exchangeSubnet: prefix + ".32/28",
        gatewayPrivateAddress: prefix + ".34",
        protocolAddress: prefix + ".35",
      };
      try {
        verifyNetworkAvailability(docker, settings);
        networkSelected = true;
      } catch {
        /* Try another explicit disposable fixture subnet. */
      }
    }
    requireCondition(networkSelected, "REHEARSAL_NETWORK_UNAVAILABLE");
    const settingsInput = join(root, "settings-input.json");
    privateWrite(settingsInput, JSON.stringify(settings));
    const backup = (installation: Installation, name: string) => {
      const path = join(root, name + ".json");
      privateWrite(
        path,
        JSON.stringify({
          settings: installation.settings,
          secrets: installation.secrets,
        }),
      );
      return path;
    };
    const snapshot = join(root, "snapshot.dump.base64");
    try {
      cli(["init", "--dir", directory, "--settings", settingsInput]);
      const initial = loadInstallation(directory);
      cli(["init", "--dir", directory, "--settings", settingsInput]);
      assert.equal(
        digest(loadInstallation(directory).secrets),
        digest(initial.secrets),
      );
      cli(["up", "--dir", directory, "--build"]);
      const crypto = codec(initial.secrets.encryptionKey);
      const sealed = crypto.seal("synthetic-existing-MFA-secret");
      sql(
        "create table work313_preservation (cipher text not null); insert into work313_preservation values ('" +
          sealed +
          "')",
      );
      const original = loadInstallation(directory);
      const credentialInventory = () =>
        sql(
          "select md5(string_agg(rolname || coalesce(rolpassword, ''), ',' order by rolname)) from pg_authid where rolname like 'architecture%'",
        );
      const credentialsBeforeRestart = credentialInventory();
      composition([
        "stop",
        "api",
        "oauth",
        "worker",
        "web",
        "postgres",
        "redis",
        "mailpit",
      ]);
      cli(["up", "--dir", directory]);
      assert.equal(credentialInventory(), credentialsBeforeRestart);
      assert.equal(sql("select cipher from work313_preservation"), sealed);
      assert.equal(
        digest(loadInstallation(directory).identity.caddy),
        digest(original.identity.caddy),
      );

      // Missing source material must refuse before role reconciliation, without replacing it.
      const credentialsBeforeRefusal = credentialInventory();
      const secretsPath = join(authorityDirectory(directory), "secrets.json");
      const savedSecrets = privateRead(secretsPath);
      atomicJson(secretsPath, {});
      assert.notEqual(cli(["up", "--dir", directory], true).status, 0);
      assert.equal(privateRead(secretsPath).trim(), "{}");
      const { writeFileSync } = await import("node:fs");
      writeFileSync(secretsPath, savedSecrets);
      protection(secretsPath);
      assert.equal(sql("select cipher from work313_preservation"), sealed);
      assert.equal(
        credentialInventory(),
        credentialsBeforeRefusal,
        "failed preflight must not reconcile role passwords",
      );

      cli(["dependencies", "--dir", directory]);
      native = spawn(
        process.execPath,
        [
          "scripts/installation.ts",
          "native",
          "api",
          "--dir",
          directory,
          "--build",
          "--inspect",
        ],
        {
          cwd: repository,
          env,
          detached: process.platform !== "win32",
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let output = "";
      native.stdout?.on("data", (value: Buffer) => {
        output += value.toString();
      });
      native.stderr?.on("data", () => undefined);
      let nativeReady = false;
      const nativeDeadline = Date.now() + 180_000;
      while (
        !nativeReady &&
        Date.now() < nativeDeadline &&
        native.exitCode === null
      ) {
        if (output.includes("Server listening")) {
          nativeReady = await fetch(
            "http://127.0.0.1:3000/v1/iam/capabilities",
          ).then(
            (response) => response.status === 200,
            () => false,
          );
        }
        if (!nativeReady) {
          await delay(500);
        }
      }
      assert.equal(
        nativeReady,
        true,
        "managed native API did not become ready",
      );
      const inspector = await fetch("http://127.0.0.1:9229/json/list");
      assert.equal(inspector.status, 200);
      const targets = (await inspector.json()) as {
        url?: string;
        webSocketDebuggerUrl?: string;
      }[];
      assert.equal(
        targets.some(
          ({ url, webSocketDebuggerUrl }) =>
            url?.endsWith("main.mjs") &&
            webSocketDebuggerUrl?.startsWith("ws://127.0.0.1:9229/"),
        ),
        true,
      );
      assert.equal(
        codec(loadInstallation(directory).secrets.encryptionKey).open(
          sql("select cipher from work313_preservation"),
        ),
        "synthetic-existing-MFA-secret",
      );
      const operation = docker([
        "inspect",
        "--type",
        "container",
        "--format",
        "{{.Id}}",
        operationName(settings),
      ]);
      assert.match(operation, /^[a-f0-9]{64}$/u);
      requireCondition(native.pid, "REHEARSAL_NATIVE_PID_MISSING");
      if (process.platform === "win32") {
        execute("taskkill", ["/PID", String(native.pid), "/T", "/F"]);
      } else {
        process.kill(-native.pid, "SIGTERM");
      }
      await delay(1000);
      native = undefined;
      // The test deliberately killed its own process tree; explicitly recover its known lock.
      // Only release the exact never-started reservation observed for this fixture.
      if (
        docker([
          "ps",
          "-aq",
          "--no-trunc",
          "--filter",
          "id=" + operation,
          "--filter",
          "status=created",
        ]) === operation
      ) {
        docker(["rm", operation]);
      }
      const lock = join(directory, "operation.lock");
      if (existsSync(lock)) {
        rmdirSync(lock);
      }
      cli(["update", "--dir", directory]);

      // Synthetic private configuration never activates a connector or changes an account.
      composition(["stop", "api", "oauth", "worker", "web"]);
      const local = loadInstallation(directory);
      const privateSettings = structuredClone(local.settings);
      privateSettings.mode = "private";
      privateSettings.hostname = "fixture.internal";
      privateSettings.ports.web = 443;
      const privateSecrets = structuredClone(local.secrets);
      privateSecrets.tunnelToken = "synthetic-never-activated-token";
      const requested = join(root, "private-settings.json");
      privateWrite(requested, JSON.stringify(privateSettings));
      const requestedSecrets = join(root, "private-secrets.json");
      privateWrite(requestedSecrets, JSON.stringify(privateSecrets));
      // A real database snapshot, stored under the same protected custody as configuration.
      const database = containers(docker, project).find(
        (item) =>
          item.Config.Labels["com.docker.compose.service"] === "postgres",
      );
      requireCondition(database, "REHEARSAL_DATABASE_MISSING");
      const dump = spawnSync(
        "docker",
        [
          "--context",
          context,
          "exec",
          "-i",
          database.Id,
          "sh",
          "-c",
          'IFS= read -r PGPASSWORD; export PGPASSWORD; exec pg_dump -Fc -h 127.0.0.1 -U "$1" -d "$2"',
          "snapshot",
          local.settings.users.owner,
          local.settings.database,
        ],
        {
          input: local.secrets.passwords.owner + "\n",
          maxBuffer: 32 * 1024 * 1024,
        },
      );
      assert.equal(dump.status, 0);
      privateWrite(snapshot, dump.stdout.toString("base64"));
      sql("create database work313_recovery");
      execute(
        "docker",
        [
          "--context",
          context,
          "exec",
          "-i",
          database.Id,
          "sh",
          "-c",
          'IFS= read -r PGPASSWORD; export PGPASSWORD; exec pg_restore --exit-on-error -h 127.0.0.1 -U "$1" -d "$2"',
          "restore",
          local.settings.users.owner,
          "work313_recovery",
        ],
        Buffer.concat([
          Buffer.from(local.secrets.passwords.owner + "\n"),
          dump.stdout,
        ]),
      );
      assert.equal(
        codec(local.secrets.encryptionKey).open(
          sql("select cipher from work313_preservation", "work313_recovery"),
        ),
        "synthetic-existing-MFA-secret",
      );
      cli([
        "reconfigure",
        "--dir",
        directory,
        "--settings",
        requested,
        "--secrets",
        requestedSecrets,
        "--backup",
        backup(local, "local-backup"),
        "--snapshot",
        snapshot,
      ]);
      cli(["update", "--dir", directory]);
      assert.equal(
        containers(docker, project).some(
          (item) =>
            item.Config.Labels["com.docker.compose.service"] === "cloudflared",
        ),
        false,
      );
      assert.equal(
        digest(loadInstallation(directory).identity.caddy),
        digest(original.identity.caddy),
      );
      composition(["stop", "api", "oauth", "worker", "web"]);
      const privateInstallation = loadInstallation(directory);
      cli([
        "reconfigure",
        "--dir",
        directory,
        "--settings",
        settingsInput,
        "--backup",
        backup(privateInstallation, "private-backup"),
        "--snapshot",
        snapshot,
      ]);
      cli(["update", "--dir", directory]);

      // Explicit, disposable workload enrollment using the existing controlled signing procedure.
      const openssl =
        process.env["OAUTH_SMOKE_OPENSSL"] ??
        (process.platform === "win32"
          ? "C:/Program Files/Git/usr/bin/openssl.exe"
          : "openssl");
      const pki = join(root, "signing");
      privateDirectory(pki);
      execute(openssl, [
        "req",
        "-new",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-noenc",
        "-days",
        "365",
        "-subj",
        "/CN=Disposable installation CA",
        "-addext",
        "basicConstraints=critical,CA:TRUE",
        "-keyout",
        join(pki, "ca-key.pem"),
        "-out",
        join(pki, "ca.pem"),
      ]);
      privateDirectory(join(directory, "workloads"));
      for (const [name, identity] of [
        ["gateway", "mcp-gateway-1"],
        ["protocol", "mcp-protocol-1"],
      ]) {
        const stage = join(directory, "workloads", name ?? "");
        privateDirectory(stage);
        const extensions = join(pki, name + ".ext");
        privateWrite(
          extensions,
          "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth,serverAuth\nsubjectAltName=DNS:" +
            identity +
            "\n",
        );
        execute(openssl, [
          "req",
          "-new",
          "-newkey",
          "ec",
          "-pkeyopt",
          "ec_paramgen_curve:prime256v1",
          "-noenc",
          "-subj",
          "/CN=" + identity,
          "-keyout",
          join(pki, name + "-key.pem"),
          "-out",
          join(pki, name + ".csr"),
        ]);
        execute(openssl, [
          "x509",
          "-req",
          "-in",
          join(pki, name + ".csr"),
          "-CA",
          join(pki, "ca.pem"),
          "-CAkey",
          join(pki, "ca-key.pem"),
          "-set_serial",
          "0x" + randomBytes(16).toString("hex"),
          "-days",
          "90",
          "-extfile",
          extensions,
          "-out",
          join(pki, name + ".pem"),
        ]);
        for (const [source, target] of [
          [join(pki, "ca.pem"), "ca.pem"],
          [join(pki, name + ".pem"), "cert.pem"],
          [join(pki, name + "-key.pem"), "key.pem"],
        ]) {
          privateWrite(
            join(stage, target ?? ""),
            readFileSync(source ?? "", "utf8"),
          );
        }
      }
      composition(["stop", "api", "oauth", "worker", "web"]);
      const disabled = loadInstallation(directory);
      const enabledSettings = structuredClone(disabled.settings);
      enabledSettings.issuer = true;
      enabledSettings.mcp = true;
      const enabledPath = join(root, "enabled-settings.json");
      privateWrite(enabledPath, JSON.stringify(enabledSettings));
      cli([
        "reconfigure",
        "--dir",
        directory,
        "--settings",
        enabledPath,
        "--initialize-issuer",
        "--backup",
        backup(disabled, "disabled-backup"),
        "--snapshot",
        snapshot,
      ]);
      cli(["update", "--dir", directory]);
      const enabled = loadInstallation(directory);
      assert.equal(sql("select cipher from work313_preservation"), sealed);
      composition([
        "stop",
        "api",
        "oauth",
        "worker",
        "web",
        "mcp-gateway",
        "mcp",
      ]);
      const adoptedDirectory = join(root, "adopted");
      privateDirectory(adoptedDirectory);
      privateDirectory(join(adoptedDirectory, "workloads"));
      for (const name of ["gateway", "protocol"]) {
        privateDirectory(join(adoptedDirectory, "workloads", name));
        for (const file of ["ca.pem", "cert.pem", "key.pem"]) {
          privateWrite(
            join(adoptedDirectory, "workloads", name, file),
            privateRead(join(directory, "workloads", name, file)),
          );
        }
      }
      const effectiveSettings = join(root, "effective-settings.json");
      privateWrite(effectiveSettings, JSON.stringify(enabled.settings));
      const effectiveSecrets = join(root, "effective-secrets.json");
      privateWrite(effectiveSecrets, JSON.stringify(enabled.secrets));
      cli([
        "adopt",
        "--dir",
        adoptedDirectory,
        "--settings",
        effectiveSettings,
        "--secrets",
        effectiveSecrets,
        "--backup",
        backup(enabled, "enabled-backup"),
        "--snapshot",
        snapshot,
      ]);
      directory = adoptedDirectory;
      cli(["update", "--dir", directory]);
      const adopted = loadInstallation(directory);
      assert.equal(digest(adopted.secrets), digest(enabled.secrets));
      assert.equal(
        digest(adopted.identity.caddy),
        digest(enabled.identity.caddy),
      );
      assert.equal(
        adopted.identity.workloadsDigest,
        enabled.identity.workloadsDigest,
      );
      assert.equal(
        codec(adopted.secrets.encryptionKey).open(
          sql("select cipher from work313_preservation"),
        ),
        "synthetic-existing-MFA-secret",
      );
      assert.equal(adopted.identity.fresh, false);
      t.diagnostic(
        JSON.stringify({
          source,
          project,
          context,
          root,
          preserved: [
            "database row",
            "MFA ciphertext/key",
            "five credentials",
            "issuer/rings/resource",
            "Caddy CA/key",
            "workload identities",
          ],
          privateConnectorActivated: false,
        }),
      );
    } finally {
      if (native?.pid && native.exitCode === null) {
        if (process.platform === "win32") {
          execute(
            "taskkill",
            ["/PID", String(native.pid), "/T", "/F"],
            undefined,
            true,
          );
        } else {
          try {
            process.kill(-native.pid, "SIGTERM");
          } catch {
            /* Already stopped. */
          }
        }
      }
      // Retain the disposable volumes and protected evidence; never remove installation storage.
      if (existsSync(join(directory, "current.json"))) {
        try {
          composition(["stop"]);
        } catch {
          t.diagnostic(
            "Disposable project stop requires operator inspection: " + project,
          );
        }
      }
    }
  },
);
