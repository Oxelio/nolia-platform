import assert from "node:assert/strict";
import { test } from "node:test";

import {
  digest,
  newSecrets,
  newSettings,
  validateSettings,
} from "./installation-config.ts";
import type { Run } from "./installation-docker.ts";
import {
  assertFresh,
  assertResources,
  capabilities,
  credentialError,
  dockerRunner,
  verifyCredentials,
  verifyImages,
  verifyManagedNetwork,
  verifyModelStore,
  verifyNetworkAvailability,
  withDatabaseLock,
  withStackLock,
} from "./installation-docker.ts";
import type { Installation } from "./installation-state.ts";

function installation(): Installation {
  const settings = newSettings("fixture", "desktop-linux");
  const secrets = newSecrets();
  return {
    settings,
    secrets,
    identity: {
      version: 2,
      directoryDigest: digest("fixture"),
      creationStarted: true,
      storageDigest: digest("storage"),
      lifecycle: "established",
      settingsDigest: digest(settings),
      secretsDigest: digest(secrets),
    },
  };
}
test("fresh inventory uses one validated project across all three Docker filters", () => {
  for (const project of ["0", "local_1-dev", "a".repeat(63)]) {
    const settings = newSettings(project, "default");
    const calls: string[][] = [];
    assertFresh((args) => {
      calls.push(args);
      return "";
    }, settings);
    // Exclude probes carrying only the image project label.
    const filter = "label=com.docker.compose.project=" + project;
    assert.deepEqual(calls, [
      [
        "ps",
        "-aq",
        "--filter",
        filter,
        "--filter",
        "label=com.docker.compose.container-number",
      ],
      ["network", "ls", "-q", "--filter", filter],
      ["volume", "ls", "-q", "--filter", filter],
      ["volume", "ls", "-q"],
    ]);
  }
});

test("invalid project names fail before any Docker inventory request", () => {
  const settings = newSettings("fixture", "default");
  const run: Run = () => assert.fail("unexpected Docker request");
  for (const project of ["", "Fixture", "a".repeat(64)]) {
    assert.throws(() => newSettings(project, "default"), /INVALID_PROJECT/u);
    assert.throws(
      () => validateSettings({ ...settings, project }),
      /INVALID_PROJECT/u,
    );
    assert.throws(
      () => assertFresh(run, { ...settings, project }),
      /INVALID_PROJECT/u,
    );
  }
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
      throw new Error("DATABASE_PASSWORD_REJECTED");
    }
    return "1";
  };
  const before = digest(current);
  verifyCredentials(run, current, "database");
  assert.equal(calls.length, 11);
  assert.equal(digest(current), before);
  for (const login of Object.values(current.settings.users)) {
    assert.throws(
      () =>
        verifyCredentials(
          (args, input) =>
            args.at(-3) === login && args.at(-1) === "select 1"
              ? "1"
              : run(args, input),
          current,
          "database",
        ),
      /DOES_NOT_VERIFY_PASSWORD/u,
    );
    assert.throws(
      () =>
        verifyCredentials(
          (args, input) => {
            if (
              args.at(-3) === login &&
              !Object.values(current.secrets.passwords).some(
                (value) => value + "\n" === input,
              )
            ) {
              throw new Error("DATABASE_AUTHENTICATION_INDETERMINATE");
            }
            return run(args, input);
          },
          current,
          "database",
        ),
      /INDETERMINATE/u,
    );
  }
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
  delete current.identity.creationStarted;
  delete current.identity.storageDigest;
  assert.deepEqual(assertResources(run, current), []);
});
test("only explicit psql password denial for the selected login proves rejection", () => {
  const denial =
    'psql: error: connection to server at "postgres" failed: FATAL:  password authentication failed for user "fixture"\n';
  assert.equal(
    credentialError(2, denial, "fixture"),
    "DATABASE_PASSWORD_REJECTED",
  );
  for (const [status, message] of [
    [null, denial],
    [1, denial],
    [2, "transport unavailable"],
    [2, denial + "extra error"],
    [2, "psql: error: secret-marker"],
  ] as const) {
    assert.equal(
      credentialError(status, message, "fixture"),
      "DATABASE_AUTHENTICATION_INDETERMINATE",
    );
  }
  assert.equal(
    credentialError(2, denial, "other"),
    "DATABASE_AUTHENTICATION_INDETERMINATE",
  );
});

test("engine reservation excludes a second directory and a surviving one-off migration", () => {
  const { settings } = installation();
  const id = "e".repeat(64);
  const source = "a".repeat(40);
  let name: string | undefined;
  let migration = "";
  const run: Run = (args) => {
    if (args[0] === "create") {
      const requested = args[args.indexOf("--name") + 1];
      if (name === requested) {
        throw new Error("unavailable");
      }
      assert.equal(name, undefined);
      name = requested;
      return id;
    }
    if (args[0] === "ps") {
      assert.ok(args.includes("label=com.docker.compose.service=migrate"));
      return migration;
    }
    assert.deepEqual(args, ["rm", id]);
    name = undefined;
    return id;
  };
  withDatabaseLock(run, settings, source, () => {
    assert.throws(
      () =>
        withDatabaseLock(
          run,
          { ...settings, context: "alias" },
          "b".repeat(40),
          () => assert.fail(),
        ),
      /LOCK_UNAVAILABLE/u,
    );
    assert.ok(name);
  });
  assert.equal(name, undefined);
  migration = "in-progress";
  assert.throws(
    () => withDatabaseLock(run, settings, source, () => assert.fail()),
    /ACTIVE_MIGRATION/u,
  );
  assert.equal(name, undefined);
});

test("first creations serialize across databases and recheck shared storage", () => {
  const first = installation();
  const second = installation();
  second.settings = newSettings("other", "alias");
  second.settings.volumes.redis = first.settings.volumes.redis;
  for (const candidate of [first, second]) {
    candidate.identity.lifecycle = "pending";
    delete candidate.identity.creationStarted;
    delete candidate.identity.storageDigest;
  }
  const source = "a".repeat(40);
  const owners = new Map<string, string>();
  let sequence = 0;
  let volume = "";
  const run: Run = (args) => {
    if (args[0] === "create") {
      const nameIndex = args.indexOf("--name");
      assert.ok(nameIndex >= 0);
      const name = args[nameIndex + 1];
      assert.ok(name);
      if (owners.has(name)) {
        throw new Error("busy");
      }
      const id = String(++sequence).padStart(64, "0");
      owners.set(name, id);
      return id;
    }
    if (args[0] === "rm") {
      for (const [name, id] of owners) {
        if (id === args[1]) {
          owners.delete(name);
          return id;
        }
      }
      assert.fail("not an owned reservation");
    }
    if (args[0] === "volume" && args.length === 3) {
      assert.ok(owners.has("nolia-first-creation"));
      return volume;
    }
    return "";
  };
  const contend = () => withStackLock(run, second, source, () => assert.fail());
  withStackLock(run, first, source, () => {
    const held = new Map(owners);
    assert.throws(contend, /LOCK_UNAVAILABLE/u);
    assert.deepEqual(owners, held);
    volume = first.settings.volumes.redis;
  });
  assert.equal(owners.size, 0);
  assert.throws(contend, /EXISTING_VOLUME/u);
  assert.equal(owners.size, 0);
  withStackLock(run, installation(), source, () => {
    assert.equal(owners.has("nolia-first-creation"), false);
  });
  assert.equal(owners.size, 0);
});

test("new initialization rejects labeled or unlabeled colliding volumes", () => {
  const current = installation();
  const run: Run = (args) =>
    args[0] === "volume" && args.length === 3
      ? current.settings.volumes.postgres
      : "";
  assert.throws(
    () => assertFresh(run, current.settings),
    /EXISTING_VOLUME_CHOOSE_ISOLATED/u,
  );
});
test("Docker accepts named local contexts without passing names as arguments", () => {
  for (const [name, host] of [
    ["default", "unix:///var/run/docker.sock"],
    ["desktop-linux", "npipe:////./pipe/dockerDesktopLinuxEngine"],
    ["lab_1.dev+local", "unix:///var/run/docker.sock"],
  ] as const) {
    const settings = newSettings("fixture", name);
    const calls: string[][] = [];
    const run: Run = (args) => {
      calls.push(args);
      if (args[0] === "context") {
        return JSON.stringify([
          { Name: name, Endpoints: { docker: { Host: host } } },
        ]);
      }
      return args[0] === "version"
        ? JSON.stringify({ Version: "28.0.0", Os: "linux" })
        : "2.30.0";
    };
    capabilities(run, settings.context);
    assert.deepEqual(calls, [
      ["context", "inspect"],
      ["version", "--format", "{{json .Server}}"],
      ["compose", "version", "--short"],
    ]);
  }
});

test("invalid or mismatched Docker contexts fail before Engine access", () => {
  const settings = newSettings("fixture", "default");
  for (const context of ["", "dev box", ".local", "lab/test"]) {
    assert.throws(
      () => newSettings("fixture", context),
      /INVALID_DOCKER_CONTEXT/u,
    );
    assert.throws(
      () => dockerRunner({ ...settings, context }),
      /INVALID_DOCKER_CONTEXT/u,
    );
  }
  const run: Run = (args) => {
    assert.deepEqual(args, ["context", "inspect"]);
    return JSON.stringify([
      {
        Name: "other",
        Endpoints: { docker: { Host: "unix:///var/run/docker.sock" } },
      },
    ]);
  };
  assert.throws(
    () => capabilities(run, settings.context),
    /DOCKER_CONTEXT_MISMATCH/u,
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
          : JSON.stringify([
              {
                Name: current.settings.context,
                Endpoints: { docker: { Host: endpoint } },
              },
            ]);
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

test("managed bridge requires an internally isolated Engine network and precisely the two expected container identities", () => {
  const { settings } = installation();
  const project = settings.project,
    name = project + "_managed-analysis";
  const labels = {
    "com.docker.compose.project": project,
    "com.docker.compose.network": "managed-analysis",
  };
  const base = {
    Name: name,
    Driver: "bridge",
    Internal: true,
    Labels: labels,
    Options: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" },
    Containers: { one: {}, two: {} },
  };
  const current = ["api", "ollama"].map((service, i) => ({
    Id: i === 0 ? "one" : "two",
    Config: {
      Image: "fictional",
      Env: [],
      Labels: { "com.docker.compose.service": service },
    },
  }));
  let calls = 0;
  verifyManagedNetwork(
    () => {
      calls++;
      return "";
    },
    settings,
    current,
  );
  assert.equal(calls, 0);
  settings.managedAnalyzer = {
    imageDigest: "sha256:" + "a".repeat(64),
    modelDigest: "sha256:" + "b".repeat(64),
    backend: "cpu",
    generation: "g1",
    issuer: "fixture",
    publicKey: "k".repeat(43),
  };
  const runner =
    (v: unknown): Run =>
    (args) => {
      assert.deepEqual(args, ["network", "inspect", name]);
      return JSON.stringify([v]);
    };
  verifyManagedNetwork(runner(base), settings, current);
  for (const wrong of [
    { ...base, Internal: false },
    { ...base, Options: {} },
    { ...base, Labels: { ...labels, "com.docker.compose.project": "another" } },
    { ...base, Containers: { one: {}, foreign: {} } },
    { ...base, Containers: { ...base.Containers, foreign: {} } },
  ]) {
    assert.throws(
      () => verifyManagedNetwork(runner(wrong), settings, current),
      /MANAGED_ANALYSIS/,
    );
  }
});

test("a preprovisioned model volume must be local, non-bind and explicitly owned; nothing is created or deleted", () => {
  const { settings } = installation();
  const name = settings.project + "_ollama_models";
  const labels = {
    "nolia.managed-analysis.project": settings.project,
    "nolia.managed-analysis.purpose": "model-files",
  };
  const v = {
    Name: name,
    Scope: "local",
    Driver: "local",
    Labels: labels,
    Options: null,
  };
  const read =
    (doc: unknown): Run =>
    (args) => {
      assert.deepEqual(args, ["volume", "inspect", name]);
      return JSON.stringify([doc]);
    };
  verifyModelStore(() => {
    throw new Error("disabled must not inspect");
  }, settings);
  settings.managedAnalyzer = {
    imageDigest: "sha256:" + "a".repeat(64),
    modelDigest: "sha256:" + "b".repeat(64),
    backend: "cpu",
    generation: "g1",
    issuer: "fixture",
    publicKey: "k".repeat(43),
  };
  verifyModelStore(read(v), settings);
  for (const wrong of [
    { ...v, Labels: {} },
    { ...v, Options: { o: "bind" } },
    { ...v, Driver: "foreign" },
  ]) {
    assert.throws(
      () => verifyModelStore(read(wrong), settings),
      /MANAGED_ANALYSIS_FOREIGN_MODEL_VOLUME/,
    );
  }
});
