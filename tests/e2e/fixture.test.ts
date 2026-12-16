import assert from "node:assert/strict";
import { test } from "node:test";

import { lifecycle, resources } from "./fixture.ts";
import { type Model, settings, verifyRuntime } from "./isolation.ts";
import { mailbox, newMailbox } from "./mailbox.ts";
import { until } from "./probe.ts";
import { supervised } from "./supervisor.ts";

const project = "nolia-e2e-" + "a".repeat(24);

test("per-run secrets and mail are unique and restricted", async () => {
  const a = settings(project, 5100);
  const b = settings(project, 5100);
  const keys = Object.entries(a).filter(
    ([k]) => k.endsWith("PASSWORD") || k.endsWith("KEY"),
  );
  assert.equal(keys.length, 7);
  assert.equal(new Set(keys.map(([, v]) => v)).size, 7);
  for (const [, value] of keys) {
    assert.ok(!Object.values(b).includes(value));
  }
  assert.notEqual(newMailbox(), newMailbox());
  await assert.rejects(
    mailbox("a".repeat(64), "/tmp")("not-a-fixture@example.com", "test"),
    /fixture address/u,
  );
});

test("cleanup refuses foreign resources even if Compose project matches", async () => {
  const calls: string[][] = [];
  const owned = resources(async (args) => {
    calls.push(args);
    if (args[0] === "ps" && !args.includes("label=nolia.e2e=" + project)) {
      return "foreign";
    }
    return "";
  }, project);
  await assert.rejects(owned.cleanup(AbortSignal.timeout(1000)));
  assert.ok(calls.every((c) => !c.includes("rm")));
});

const containerId = "1".repeat(64);
const networkId = "2".repeat(64);
const tag = "architecture-web-api:" + project;

for (const mixed of [false, true]) {
  test(
    "cleanup rechecks inventory and preserves unknown resources: mixed=" +
      mixed,
    async () => {
      const removed: string[] = [];
      const owned = resources(async (args) => {
        if (args.includes("rm")) {
          removed.push(args.at(-1) ?? "");
          return "";
        }
        const marked = args.includes("label=nolia.e2e=" + project);
        const rows = (items: string[]) =>
          items
            .filter((row) => !removed.includes(row.split("|")[0] ?? ""))
            .join("\n");
        if (args[0] === "ps") {
          assert.ok(args.some((a) => a.includes("com.docker.compose.service")));
          return rows([
            containerId + "|" + project + "|web",
            ...(mixed
              ? [
                  "3".repeat(64) + "||api",
                  "4".repeat(64) + "|" + project + "|unexpected",
                ]
              : []),
          ]);
        }
        if (args[0] === "network") {
          return rows([
            networkId + "|" + project + "_default",
            ...(mixed
              ? [
                  "5".repeat(64) + "|" + project + "_other",
                  ...(marked
                    ? []
                    : ["6".repeat(64) + "|" + project + "_web-ingress"]),
                ]
              : []),
          ]);
        }
        if (args[0] === "image") {
          return rows([
            tag,
            ...(mixed
              ? [
                  "other:" + project,
                  ...(marked ? [] : ["architecture-web-web:" + project]),
                ]
              : []),
          ]);
        }
        return mixed ? "unexpected-volume" : "";
      }, project);
      const cleanup = owned.cleanup(AbortSignal.timeout(1000));
      if (mixed) {
        await assert.rejects(cleanup, /mismatch/u);
      } else {
        await cleanup;
      }
      assert.deepEqual(removed, [containerId, networkId, tag]);
    },
  );
}

test("a missing supervisor cannot certify profile removal", async () => {
  const profile = { drained: true };
  await assert.rejects(
    supervised(
      [process.execPath, "-v"],
      { PATH: "/missing-fixture-tools" },
      1000,
      AbortSignal.timeout(2000),
      profile,
    ),
    /supervisor/u,
  );
  assert.equal(profile.drained, false);
});

test("cleanup continues after a removal failure and fails the run", async () => {
  const calls: string[] = [];
  const owned = resources(async (args) => {
    if (args.includes("rm")) {
      calls.push(args.at(-1) ?? "");
      if (args[0] === "rm") {
        throw new Error("synthetic");
      }
      return "";
    }
    if (args[0] === "ps" && !calls.length) {
      return containerId + "|" + project + "|web";
    }
    if (args[0] === "network" && !calls.length) {
      return networkId + "|" + project + "_default";
    }
    return "";
  }, project);
  await assert.rejects(owned.cleanup(AbortSignal.timeout(1000)));
  assert.deepEqual(calls, [containerId, networkId]);
});

for (const outcome of [
  "success",
  "setup",
  "timeout",
  "interrupted",
  "scenario",
  "teardown",
]) {
  test("fixture lifecycle: " + outcome, async () => {
    const controller = new AbortController();
    const events: string[] = [];
    const result = lifecycle(
      controller.signal,
      async () => {
        events.push("prepare");
        if (outcome === "setup") {
          throw new Error("setup");
        }
        if (outcome === "timeout") {
          await until(AbortSignal.timeout(10), async () => {
            throw new Error("not ready");
          });
        }
      },
      async () => {
        events.push("run");
        if (outcome === "interrupted") {
          controller.abort();
        }
        if (outcome === "scenario") {
          throw new Error("scenario");
        }
        return 1;
      },
      async (signal) => {
        events.push("cleanup");
        assert.ok(!signal.aborted);
        if (outcome === "teardown") {
          throw new Error("teardown");
        }
      },
    );
    if (outcome === "success") {
      assert.equal(await result, 1);
    } else {
      await assert.rejects(result);
    }
    assert.deepEqual(
      events,
      outcome === "setup" || outcome === "timeout"
        ? ["prepare", "cleanup"]
        : ["prepare", "run", "cleanup"],
    );
  });
}

test("runtime rejects published ports, wrong networks, mounts and migration failure", () => {
  const names = [
    "postgres",
    "redis",
    "mailpit",
    "api",
    "oauth",
    "web",
    "migrate",
    "worker",
  ];
  const model = {
    name: project,
    services: Object.fromEntries(
      names.map((name) => [
        name,
        {
          image: name,
          networks: { "web-ingress": { ipv4_address: "10.1.1.2" } },
        },
      ]),
    ),
  } as unknown as Model;
  const containers = names.map((name, index) => {
    const paths =
      name === "postgres"
        ? ["/var/lib/postgresql"]
        : name === "redis"
          ? ["/data"]
          : name === "web"
            ? ["/config", "/data"]
            : ["/tmp"];
    const links =
      name === "web"
        ? ["web-ingress"]
        : name === "api" || name === "oauth"
          ? ["default", "web-ingress"]
          : ["default"];
    return {
      Id: String(index).repeat(64),
      Config: {
        Labels: {
          "com.docker.compose.service": name,
          "com.docker.compose.project": project,
          "nolia.e2e": project,
        },
        Image: name,
        Env: [],
      },
      HostConfig: {
        LogConfig: { Type: "none" },
        Privileged: false,
        PortBindings: {},
        Tmpfs: Object.fromEntries(paths.map((path) => [path, ""])),
      },
      NetworkSettings: {
        Networks: Object.fromEntries(
          links.map((link) => [
            project + "_" + link,
            { IPAddress: "10.1.1.2" },
          ]),
        ),
      },
      Mounts: [] as { Type: string; Destination: string }[],
      State: { Status: name === "migrate" ? "exited" : "running", ExitCode: 0 },
    };
  });
  verifyRuntime(model, containers);
  for (const mutate of [
    (c: typeof containers) => {
      c[0]?.Mounts.push({ Type: "bind", Destination: "/tmp" });
    },
    (c: typeof containers) => {
      Object.assign(c[1]?.HostConfig.PortBindings ?? {}, { "6379/tcp": [] });
    },
    (c: typeof containers) => {
      Object.assign(c[2]?.NetworkSettings.Networks ?? {}, { other: {} });
    },
    (c: typeof containers) => {
      Object.assign(c[6]?.State ?? {}, { ExitCode: 1 });
    },
  ]) {
    const candidate = structuredClone(containers);
    mutate(candidate);
    assert.throws(() => verifyRuntime(model, candidate), /mismatch/u);
  }
});
