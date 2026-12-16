import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import {
  apps,
  check,
  dependencies,
  type Model,
  same,
  settings,
  verifyModel,
  verifyRuntime,
} from "./isolation.ts";
import { mailbox } from "./mailbox.ts";
import { smoke, until } from "./probe.ts";
import { projectFixture } from "./projection.ts";
import { type Profile, requireSupervisor } from "./supervisor.ts";

const execute = promisify(execFile);
const root = resolve(import.meta.dirname, "../..");
type Command = (args: string[], signal: AbortSignal) => Promise<string>;

function commands(home: string, environment: NodeJS.ProcessEnv): Command {
  return async (args, signal) => {
    signal.throwIfAborted();
    // Docker may start Compose as a plugin process. Keep that entire group
    // under the watchdog, and wait for close before taking cleanup inventory.
    return new Promise<string>((accept, reject) => {
      const child = spawn("docker", args, {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          ...(args[0] === "compose" ? environment : {}),
        },
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      let overflow = false;
      const stop = () => {
        if (child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }
      };
      signal.addEventListener("abort", stop, { once: true });
      const chunks: Buffer[] = [];
      let size = 0;
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) {
          overflow = true;
          stop();
        } else {
          chunks.push(chunk);
        }
      });
      child.once("error", reject);
      child.once("close", (status) => {
        signal.removeEventListener("abort", stop);
        if (overflow || signal.aborted || status !== 0) {
          reject(new Error("Docker operation failed"));
        } else {
          accept(Buffer.concat(chunks).toString().trim());
        }
      });
    });
  };
}

function lines(data: string) {
  return data.split("\n").filter(Boolean);
}

export function resources(docker: Command, project: string) {
  const filter = ["--filter", "label=com.docker.compose.project=" + project];
  const scope = ["--filter", "label=nolia.e2e=" + project];
  const images = apps.map((name) => "architecture-web-" + name + ":" + project);
  const services = [...apps, ...dependencies, "migrate"];
  const expected = [project + "_default", project + "_web-ingress"];
  const tags = [
    "image",
    "ls",
    "--format",
    "{{.Repository}}:{{.Tag}}",
    "--filter",
    "reference=*:" + project,
  ];
  async function classify(signal: AbortSignal) {
    const list = async (args: string[]) => lines(await docker(args, signal));
    const containers = await list([
      "ps",
      "-a",
      "--no-trunc",
      "--format",
      '{{.ID}}|{{.Label "nolia.e2e"}}|{{.Label "com.docker.compose.service"}}',
      ...filter,
    ]);
    const ids: string[] = [];
    for (const row of containers) {
      const [id, owner, service, ...rest] = row.split("|");
      if (
        id &&
        /^[0-9a-f]{64}$/u.test(id) &&
        owner === project &&
        service &&
        services.includes(service) &&
        !rest.length
      ) {
        ids.push(id);
      }
    }
    const networks = [
      "network",
      "ls",
      "--no-trunc",
      "--format",
      "{{.ID}}|{{.Name}}",
      ...filter,
    ];
    const found = await list(networks);
    const labelled = new Set(await list([...networks, ...scope]));
    const names: string[] = [];
    const networkIds: string[] = [];
    for (const row of found) {
      const [id, name] = row.split("|");
      if (
        id &&
        /^[0-9a-f]{64}$/u.test(id) &&
        name &&
        expected.includes(name) &&
        labelled.has(row)
      ) {
        names.push(name);
        networkIds.push(id);
      }
    }
    const refs = await list(tags);
    const marked = new Set(await list([...tags, ...scope]));
    const built = refs.filter((tag) => images.includes(tag) && marked.has(tag));
    const volumes = await list(["volume", "ls", "-q", ...filter]);
    const unknown =
      ids.length !== containers.length ||
      names.length !== found.length ||
      refs.length !== built.length ||
      volumes.length > 0;
    return { ids, names, networkIds, built, unknown };
  }
  async function inventory(signal: AbortSignal) {
    const result = await classify(signal);
    check(!result.unknown);
    return result;
  }
  async function empty(signal: AbortSignal) {
    const { ids, names, built } = await inventory(signal);
    check(!ids.length && !names.length && !built.length);
  }
  async function cleanup(signal: AbortSignal) {
    const { ids, networkIds, built, unknown } = await classify(signal);
    if (unknown) {
      console.error(
        "E2E teardown preserved unknown resources (" + project + ").",
      );
    }
    let failed = false;
    const remove = async (args: string[]) => {
      try {
        await docker(args, signal);
      } catch {
        failed = true;
      }
    };
    for (const id of ids) {
      await remove(["rm", "-f", id]);
    }
    for (const id of networkIds) {
      await remove(["network", "rm", id]);
    }
    for (const tag of built) {
      // Mutable references must still belong to this run at removal time.
      if (lines(await docker([...tags, ...scope], signal)).includes(tag)) {
        await remove(["image", "rm", tag]);
      } else {
        failed = true;
      }
    }
    await empty(signal);
    check(!unknown && !failed);
  }
  return { inventory, empty, cleanup };
}

// Keep the ephemeral port reserved from allocation to teardown. This is a
// byte tunnel only: SNI, Host, TLS and forwarding all terminate at Caddy.
function ingress(home: string) {
  let web: string | undefined;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    if (!web) {
      socket.destroy();
      return;
    }
    const child = spawn(
      "docker",
      ["exec", "-i", web, "busybox", "nc", "127.0.0.1", "443"],
      {
        env: { PATH: process.env.PATH, HOME: home },
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    sockets.add(socket);
    const finish = () => socket.destroy();
    child.once("error", finish);
    child.once("close", finish);
    child.stdin.on("error", finish);
    child.stdout.on("error", finish);
    socket.on("error", finish);
    socket.once("close", () => {
      sockets.delete(socket);
      child.kill("SIGKILL");
    });
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
  });
  server.maxConnections = 64;
  return {
    listen: () =>
      new Promise<number>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          if (!address || typeof address === "string") {
            return reject(new Error("No port"));
          }
          resolve(address.port);
        });
      }),
    attach: (id: string) => {
      web = id;
    },
    close: () => {
      server.close();
      for (const socket of sockets) {
        socket.destroy();
      }
    },
  };
}

export async function trust(home: string, ca: string, signal: AbortSignal) {
  const path = join(home, "ca.crt");
  writeFileSync(path, ca, { flag: "wx", mode: 0o600 });
  const env = { PATH: process.env.PATH, HOME: home };
  // Current and legacy Chromium NSS locations. Never modify user/system trust.
  for (const dir of [".local/share/pki/nssdb", ".pki/nssdb"]) {
    const db = join(home, dir);
    mkdirSync(db, { recursive: true, mode: 0o700 });
    for (const args of [
      ["-N", "--empty-password"],
      ["-A", "-n", "nolia", "-t", "C,,", "-i", path],
    ]) {
      await execute("certutil", ["-d", "sql:" + db, ...args], {
        env,
        signal,
        timeout: 5000,
        killSignal: "SIGKILL",
      });
    }
  }
}

export interface Fixture {
  profile: Profile;
  origin: string;
  home: string;
  api: string;
  signal: AbortSignal;
}

export async function lifecycle<T>(
  signal: AbortSignal,
  prepare: () => Promise<void>,
  run: () => Promise<T>,
  cleanup: (signal: AbortSignal) => Promise<void>,
) {
  try {
    await prepare();
    signal.throwIfAborted();
    const result = await run();
    signal.throwIfAborted();
    return result;
  } finally {
    await cleanup(AbortSignal.timeout(90_000));
  }
}

export async function withFixture<T>(run: (fixture: Fixture) => Promise<T>) {
  check(process.platform === "linux" && process.getuid?.() !== 0);
  await requireSupervisor(AbortSignal.timeout(6000));
  const profile = { drained: true };
  const project = "nolia-e2e-" + randomBytes(12).toString("hex");
  const home = mkdtempSync(join(tmpdir(), project + "-"));
  const tunnel = ingress(home);
  const controller = new AbortController();
  const stop = () => controller.abort();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(27 * 60_000),
  ]);
  const setup = AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]);
  let stage = "setup";
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const port = await tunnel.listen();
    const env = settings(project, port);
    const interpolation = projectFixture(home, env);
    const docker = commands(home, interpolation);
    const owned = resources(docker, project);
    const empty = join(home, "empty.env");
    writeFileSync(empty, "", { mode: 0o600 });
    const compose = (...args: string[]) =>
      docker(
        [
          "compose",
          "--env-file",
          empty,
          "-p",
          project,
          "-f",
          "docker-compose.yml",
          "-f",
          "tests/e2e/compose.yml",
          ...args,
        ],
        setup,
      );
    const model = JSON.parse(
      await compose("config", "--format", "json"),
    ) as Model;
    verifyModel(model, env, root);
    await owned.empty(setup);
    console.log("E2E fixture " + project);
    let api = "";
    const result = await lifecycle(
      signal,
      async () => {
        stage = "build";
        await compose("pull", ...dependencies);
        await compose("build", ...apps);
        stage = "startup";
        await compose(
          "up",
          "-d",
          "--no-build",
          "--pull",
          "never",
          "--wait",
          "--wait-timeout",
          "120",
        );
        rmSync(interpolation.NOLIA_GENERATION_DIR, { recursive: true });
        stage = "isolation";
        const { ids, names, built } = await owned.inventory(setup);
        same(names, [project + "_default", project + "_web-ingress"]);
        same(
          built,
          apps.map((a) => "architecture-web-" + a + ":" + project),
        );
        for (const name of names) {
          const data = await docker(
            [
              "network",
              "inspect",
              "--format",
              '{{.Internal}} {{index .Options "com.docker.network.bridge.gateway_mode_ipv4"}}',
              name,
            ],
            setup,
          );
          check(data === "true isolated");
        }
        const services = verifyRuntime(
          model,
          JSON.parse(await docker(["inspect", ...ids], setup)),
        );
        check(services.api && services.web && services.worker);
        api = services.api;
        const web = services.web;
        tunnel.attach(web);
        stage = "readiness";
        const ready = AbortSignal.any([setup, AbortSignal.timeout(90_000)]);
        const ca = await until(ready, () =>
          docker(
            ["exec", web, "cat", "/data/caddy/pki/authorities/local/root.crt"],
            ready,
          ),
        );
        await trust(home, ca, ready);
        writeFileSync(join(home, "origin"), env.NOLIA_WEB_ORIGIN, {
          flag: "wx",
          mode: 0o600,
        });
        await smoke(env.NOLIA_WEB_ORIGIN, ca, mailbox(api, home), ready);
        // Same public policy as the 200 via Caddy, now without a trusted
        // ingress hop. No credentials, forwarding headers or published port.
        const denied = await docker(
          [
            "exec",
            services.worker,
            "/nodejs/bin/node",
            "-e",
            'fetch("http://api:3000/v1/iam/password-policy",{redirect:"error",signal:AbortSignal.timeout(4000)}).then(r=>console.log(r.status))',
          ],
          ready,
        );
        check(denied === "403");
      },
      async () => {
        stage = "runner";
        return run({
          origin: env.NOLIA_WEB_ORIGIN,
          api,
          home,
          signal,
          profile,
        });
      },
      async (cleanup) => {
        tunnel.close();
        try {
          await owned.cleanup(cleanup);
          check(profile.drained);
        } catch {
          stage = "teardown";
          throw new Error("Owned cleanup failed");
        }
      },
    );
    signal.throwIfAborted();
    return result;
  } catch {
    const reason =
      stage === "teardown"
        ? stage
        : controller.signal.aborted
          ? "interrupted"
          : signal.aborted || (stage !== "runner" && setup.aborted)
            ? "timeout"
            : stage;
    throw new Error("E2E " + reason + " failed (" + project + ").");
  } finally {
    tunnel.close();
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    if (profile.drained) {
      rmSync(home, { recursive: true, force: true });
    }
  }
}
