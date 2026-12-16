import assert from "node:assert/strict";
import { test } from "node:test";

import { lifecycle, resources } from "./fixture.ts";
import { type Model, settings, verifyRuntime } from "./isolation.ts";
import { mailbox, newMailbox } from "./mailbox.ts";
import { until } from "./probe.ts";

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

test("cleanup removes only recorded IDs, networks and tags and checks again", async () => {
  const removed = new Set<string>();
  const owned = resources(async (args) => {
    if (args.includes("rm")) {
      const id = args.at(-1) ?? "";
      removed.add(id);
      return "";
    }
    const value =
      args[0] === "ps"
        ? "owned"
        : args[0] === "network"
          ? project + "_default"
          : args[0] === "image"
            ? "architecture-web-api:" + project
            : "";
    return removed.has(value) ? "" : value;
  }, project);
  await owned.cleanup(AbortSignal.timeout(1000));
  assert.deepEqual(
    [...removed],
    ["owned", project + "_default", "architecture-web-api:" + project],
  );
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
