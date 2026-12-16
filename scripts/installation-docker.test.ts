import assert from "node:assert/strict";
import { test } from "node:test";

import { digest, newSecrets, newSettings } from "./installation-config.ts";
import type { Run } from "./installation-docker.ts";
import {
  assertFresh,
  assertResources,
  capabilities,
  containers,
  verifyCredentials,
  verifyImages,
  verifyNetworkAvailability,
} from "./installation-docker.ts";
import type { Installation } from "./installation-state.ts";

function installation(): Installation {
  const settings = newSettings("fixture", "desktop-linux");
  const secrets = newSecrets();
  return {
    settings,
    secrets,
    identity: {
      version: 1,
      lifecycle: "established",
      settingsDigest: digest(settings),
      secretsDigest: digest(secrets),
    },
  };
}
test("project inventory excludes probes labelled by their Compose-built image", () => {
  const run: Run = (args) => {
    assert.deepEqual(args, [
      "ps",
      "-aq",
      "--filter",
      "label=com.docker.compose.project=fixture",
      "--filter",
      "label=com.docker.compose.container-number",
    ]);
    return "";
  };
  assert.deepEqual(containers(run, "fixture"), []);
});
test("global subnet collisions and changed project networks fail before mutation", () => {
  const current = installation();
  const calls: string[][] = [];
  const runner =
    (own: boolean, subnet: string): Run =>
    (args) => {
      calls.push(args);
      return args[1] === "ls"
        ? "network"
        : JSON.stringify({
            ipam: [{ Subnet: subnet }],
            labels: {
              "com.docker.compose.project": own
                ? current.settings.project
                : "another-project",
              "com.docker.compose.network": "web-ingress",
            },
          });
    };
  assert.throws(
    () =>
      verifyNetworkAvailability(
        runner(false, current.settings.network.webSubnet),
        current.settings,
      ),
    /SUBNET_COLLISION/u,
  );
  assert.doesNotThrow(() =>
    verifyNetworkAvailability(
      runner(true, current.settings.network.webSubnet),
      current.settings,
    ),
  );
  assert.throws(
    () =>
      verifyNetworkAvailability(
        runner(true, "10.20.30.0/28"),
        current.settings,
      ),
    /QUIESCENT_DOWN/u,
  );
  assert.doesNotThrow(() =>
    verifyNetworkAvailability(
      runner(true, "10.20.30.0/28"),
      current.settings,
      true,
    ),
  );
  assert.equal(
    calls.every(
      (args) =>
        args[0] === "network" && ["ls", "inspect"].includes(args[1] ?? ""),
    ),
    true,
  );
});
test("preparation credential checks use stdin, reject trust authentication and preserve all existing roles", () => {
  const current = installation();
  const calls: string[][] = [];
  const run: Run = (args, input) => {
    calls.push(args);
    assert.equal(args.includes(current.secrets.passwords.owner), false);
    assert.equal(args[0], "exec");
    assert.match(args[5] ?? "", /-h postgres /u);
    const user = args.at(-3);
    const sql = args.at(-1);
    if (sql?.includes("pg_roles")) {
      return Object.values(current.settings.users).join("\n");
    }
    const login = Object.entries(current.settings.users).find(
      ([, name]) => name === user,
    )?.[0] as keyof typeof current.secrets.passwords;
    if (input !== current.secrets.passwords[login] + "\n") {
      throw new Error("authentication rejected");
    }
    return "1";
  };
  const before = digest(current);
  verifyCredentials(run, current, "database");
  assert.equal(calls.length, 7);
  assert.equal(digest(current), before);
  assert.equal(
    calls.some((args) =>
      args.some((value) => /alter|migrate|create role/iu.test(value)),
    ),
    false,
  );
  assert.throws(
    () => verifyCredentials(() => "1", current, "database"),
    /DOES_NOT_VERIFY_PASSWORD/u,
  );
  assert.throws(
    () =>
      verifyCredentials(
        (args, input) =>
          args.at(-1)?.includes("pg_roles")
            ? current.settings.users.owner
            : run(args, input),
        current,
        "database",
      ),
    /MISSING_PROVISIONED_ROLE/u,
  );
});
test("wrong role credentials and missing persistent storage refuse before reconciliation", () => {
  const current = installation();
  assert.throws(
    () =>
      verifyCredentials(
        () => {
          throw new Error("refused");
        },
        current,
        "database",
      ),
    /refused/u,
  );
  const reads: string[][] = [];
  const run: Run = (args) => {
    reads.push(args);
    return "";
  };
  assert.throws(
    () => assertResources(run, current),
    /MISSING_PERSISTENT_VOLUME/u,
  );
  assert.equal(
    reads.every((args) => args[0] === "volume" && args[1] === "ls"),
    true,
  );
  current.identity.lifecycle = "pending";
  assert.deepEqual(assertResources(run, current), []);
});
test("new initialization rejects labeled or unlabeled colliding volumes", () => {
  const current = installation();
  const run: Run = (args) =>
    args[0] === "volume" && args.length === 3
      ? current.settings.volumes.postgres
      : "";
  assert.throws(
    () => assertFresh(run, current.settings),
    /EXISTING_VOLUME_REQUIRES_ADOPTION/u,
  );
});
test("capability and source checks fail closed", () => {
  const current = installation();
  for (const [engine, compose, endpoint, expected] of [
    ["27.5.0", "2.30.0", "unix:///var/run/docker.sock", "ENGINE"],
    ["28.0.0", "2.29.0", "unix:///var/run/docker.sock", "COMPOSE"],
    ["28.0.0", "2.30.0", "ssh://host", "REMOTE"],
  ]) {
    const run: Run = (args) =>
      args[0] === "version"
        ? JSON.stringify({ Version: engine, Os: "linux" })
        : args[0] === "compose"
          ? String(compose)
          : JSON.stringify([{ Endpoints: { docker: { Host: endpoint } } }]);
    assert.throws(
      () => capabilities(run, current.settings.context),
      new RegExp(String(expected), "u"),
    );
  }
  assert.throws(
    () => verifyImages(() => "different-source", "a".repeat(40)),
    /INCOHERENT_IMAGE/u,
  );
});
