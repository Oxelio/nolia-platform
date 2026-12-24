import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";

import {
  cleanEnvironment,
  digest,
  equivalentJson,
  newOAuthSecrets,
  newSecrets,
  newSettings,
  origin,
  projectEnvironment,
  rawEnvironment,
  validateSecrets,
  validateSettings,
} from "./installation-config.ts";
import {
  atomicJson,
  authorityDirectory,
  identityPath,
  initializeInstallation,
  installationPath,
  loadInstallation,
  privateDirectory,
  privateRead,
  privateWrite,
  protection,
  publishGeneration,
  readJson,
  reconfigureInstallation,
  safePath,
  verifyGeneration,
  withInstallationLock,
} from "./installation-state.ts";
import { windowsToolPath } from "./installation-tools.ts";
import { assertWorkloadLeaf } from "./installation-workload.ts";

const source = "a".repeat(40);

test("Windows executable selection is explicit, local and independent of PATH", () => {
  const inspect = (path: string) =>
    path.endsWith(".exe") ? "file" : "directory";
  for (const [tool, basename] of [
    ["git", "git.exe"],
    ["docker", "docker.exe"],
    ["powershell", "pwsh.exe"],
  ] as const) {
    const path = "D:/Trusted Tools/" + basename;
    assert.equal(
      windowsToolPath(tool, path, inspect),
      path.replaceAll("/", "\\"),
    );
    assert.throws(
      () => windowsToolPath(tool, path, () => undefined),
      /INVALID_WINDOWS_TOOL/u,
    );
  }
  for (const path of [
    "git.exe",
    "D:git.exe",
    "//server/share/git.exe",
    "D:/Tools/../git.exe",
    "D:/Tools/other.exe",
    "D:/Tools./git.exe",
    "D:/Too?ls/git.exe",
    "D:/Tools /git.exe",
  ]) {
    assert.throws(
      () => windowsToolPath("git", path, inspect),
      /INVALID_WINDOWS_TOOL/u,
    );
  }
});

test("workload leaves have one exact DNS SAN and no CA capability or signing key", () => {
  const key = () =>
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey;
  const authority = { publicKey: key() };
  const identity = "mcp-gateway-1";
  const leaf = {
    ca: false,
    subjectAltName: "DNS:" + identity,
    publicKey: key(),
  };
  assertWorkloadLeaf(leaf, [authority], identity);
  for (const changes of [
    { ca: true },
    { subjectAltName: "DNS:mcp-protocol-1" },
    { subjectAltName: leaf.subjectAltName + ", DNS:mcp-protocol-1" },
    authority,
  ]) {
    assert.throws(
      () => assertWorkloadLeaf({ ...leaf, ...changes }, [authority], identity),
      /INVALID_WORKLOAD_LEAF/u,
    );
  }
});
test("protected paths resolve explicit local locations and refuse ambiguous paths", () => {
  const scratch = mkdtempSync(join(tmpdir(), "nolia-path-test-"));
  try {
    const repository = join(scratch, "repository");
    const external = join(scratch, "external");
    mkdirSync(repository);
    mkdirSync(external);
    assert.equal(installationPath(repository, external), safePath(external));
    assert.equal(
      installationPath(repository, join(repository, ".nolia", "local")),
      join(safePath(repository), ".nolia", "local"),
    );
    assert.throws(
      () => installationPath(repository, dirname(repository)),
      /EXCLUDED_FROM_SOURCE/u,
    );
    assert.throws(
      () => safePath([external, "..", "other"].join(sep)),
      /UNSAFE_PARENT_PATH_COMPONENT/u,
    );
    const alias = join(scratch, "alias");
    symlinkSync(
      external,
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
    assert.throws(
      () => safePath(join(alias, "new-entry")),
      /UNSAFE_PATH_LINK/u,
    );
    if (process.platform === "win32") {
      assert.throws(
        () => safePath(join(external, "invalid.")),
        /UNSAFE_PATH_SYNTAX/u,
      );
    }
  } finally {
    assert.match(relative(tmpdir(), scratch), /^nolia-path-test-[^/\\]+$/u);
    rmSync(scratch, { recursive: true, force: true });
  }
});
test("semantic JSON equality preserves ring ordering without depending on object formatting", () => {
  assert.equal(
    equivalentJson(
      { ring: ["active", "previous"], enabled: true },
      { enabled: true, ring: ["active", "previous"] },
    ),
    true,
  );
  assert.equal(
    equivalentJson(["active", "previous"], ["previous", "active"]),
    false,
  );
});
test(
  "reconfiguration atomically switches authority and retains existing identity",
  { timeout: 240_000 },
  () => {
    const scratch = mkdtempSync(join(tmpdir(), "nolia-reconfigure-test-"));
    try {
      const directory = join(scratch, "installation");
      privateDirectory(directory);
      const initial = initializeInstallation(
        directory,
        newSettings("fixture", "default"),
      );
      const originalAuthority = authorityDirectory(directory);
      const settings = structuredClone(initial.settings);
      settings.ports.web = 5443;
      const changed = reconfigureInstallation(
        directory,
        settings,
        initial.secrets,
      );
      assert.equal(loadInstallation(directory).settings.ports.web, 5443);
      assert.notEqual(authorityDirectory(directory), originalAuthority);
      assert.equal(
        (
          readJson(join(originalAuthority, "settings.json")) as {
            ports: { web: number };
          }
        ).ports.web,
        5173,
      );
      assert.equal(
        changed.secrets.encryptionKey,
        initial.secrets.encryptionKey,
      );
      const pointer = privateRead(join(directory, "authority.json"));
      assert.throws(
        () => reconfigureInstallation(directory, settings, newSecrets()),
        /PENDING_RECONFIGURATION/u,
      );
      assert.equal(privateRead(join(directory, "authority.json")), pointer);

      // Finish B and return to A, retaining B's latest preservation facts.
      delete changed.identity.previousAuthority;
      changed.identity.lifecycle = "established";
      changed.identity.caddy = { certificate: "synthetic", key: "preserved" };
      atomicJson(identityPath(directory), changed.identity);
      const restored = reconfigureInstallation(
        directory,
        initial.settings,
        initial.secrets,
      );
      assert.equal(authorityDirectory(directory), originalAuthority);
      assert.deepEqual(loadInstallation(directory).secrets, initial.secrets);
      assert.deepEqual(restored.identity.caddy, changed.identity.caddy);
      assert.equal(restored.identity.lifecycle, "established");
      assert.equal(restored.identity.previousAuthority, JSON.parse(pointer).id);
    } finally {
      assert.match(
        relative(tmpdir(), scratch),
        /^nolia-(?:config|reconfigure)-test-[^/\\]+$/u,
      );
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);
test("canonical origins, dependency endpoints and narrow secret distribution", () => {
  for (const port of [443, 5173, 5443]) {
    const settings = newSettings("fixture", "desktop-linux");
    settings.ports.web = port;
    const secrets = newSecrets();
    const env = projectEnvironment(settings, secrets);
    const native = projectEnvironment(settings, secrets, true);
    assert.equal(
      origin(settings),
      port === 443 ? "https://localhost" : "https://localhost:" + port,
    );
    assert.equal(env["api"]["WEB_ORIGIN"], origin(settings));
    assert.equal(env["api"]["DATABASE_HOST"], "postgres");
    assert.equal(native["api"]["DATABASE_HOST"], "127.0.0.1");
    assert.equal(native["api"]["NOLIA_LOCAL_SWAGGER"], "false");
    assert.equal(
      native["api"]["SECURITY_ENCRYPTION_KEY"],
      env["api"]["SECURITY_ENCRYPTION_KEY"],
    );
    for (const name of ["api", "oauth", "worker"]) {
      assert.equal(
        Object.keys(env[name as "api" | "oauth" | "worker"]).filter((key) =>
          /DATABASE_PASSWORD/u.test(key),
        ).length,
        1,
      );
    }
    assert.equal(
      Object.keys(env["migrate"]).filter((key) =>
        /DATABASE_PASSWORD/u.test(key),
      ).length,
      5,
    );
    assert.equal(
      Object.keys(env["web"]).some((key) => /PASSWORD|KEY/u.test(key)),
      false,
    );
    assert.equal("DELEGATED_OAUTH_ISSUER" in env["oauth"], false);
    assert.deepEqual(env["mcp"], {});
  }
});
test("issuer only, MCP and private configuration stay coherent with independent rings", () => {
  const settings = newSettings("fixture", "desktop-linux");
  const secrets = newSecrets();
  settings.issuer = true;
  assert.throws(
    () => projectEnvironment(settings, secrets),
    /MISSING_ISSUER_KEYS/u,
  );
  secrets.oauth = newOAuthSecrets();
  let env = projectEnvironment(settings, secrets);
  assert.equal("MCP_CONFIG" in env["api"], false);
  settings.mcp = true;
  settings.mode = "private";
  settings.hostname = "nolia-web.internal";
  settings.ports.web = 443;
  secrets.tunnelToken = "synthetic-token";
  env = projectEnvironment(settings, secrets);
  assert.equal(
    env["api"]["MCP_CONFIG"],
    JSON.stringify({
      enabled: true,
      resource: "https://nolia-web.internal/mcp",
    }),
  );
  assert.equal(
    env["oauth"]["DELEGATED_OAUTH_ACCESS_TOKEN_KEYS"],
    env["mcp-gateway"]["DELEGATED_OAUTH_ACCESS_TOKEN_KEYS"],
  );
  assert.equal(
    Object.keys(env["api"]).some((key) => /TOKEN_KEYS|OAUTH_CONFIG/u.test(key)),
    false,
  );
  assert.equal(
    Object.keys(env["mcp"]).some((key) => /DATABASE|KEYS/u.test(key)),
    false,
  );
  assert.equal(JSON.stringify(env).includes("synthetic-token"), false);
  secrets.oauth.bindingKeys = secrets.oauth.artifactKeys;
  assert.throws(
    () => validateSecrets(secrets, settings),
    /DEPENDENT_ISSUER_KEYS/u,
  );
});
test("invalid inputs fail without including values in diagnostics", () => {
  const settings = newSettings("fixture", "desktop-linux");
  for (const bad of [
    { ...settings, unexpected: "secret-marker" },
    { ...settings, version: 2 },
    { ...settings, mcp: true },
    { ...settings, mode: "private", hostname: "https://host" },
    { ...settings, ports: { ...settings.ports, web: 0 } },
  ]) {
    assert.throws(() => validateSettings(bad));
  }
  const secrets = newSecrets();
  secrets.passwords.api = secrets.passwords.owner;
  assert.throws(
    () => validateSecrets(secrets, settings),
    /DUPLICATE_PASSWORDS/u,
  );
  assert.throws(() => rawEnvironment({ VALUE: "secret-marker\nnext" }), {
    message: "INVALID_TEXT",
  });
  assert.equal(
    rawEnvironment({
      JSON: '{"keys":["$one","a#b"]}',
      PASSWORD: " $='\"#\\ end ",
    }),
    'JSON={"keys":["$one","a#b"]}\nPASSWORD= $=\'"#\\ end \n',
  );
});
test("managed environment conflicts include Windows casing and Compose control values", () => {
  for (const name of [
    "MCP_CONFIG",
    "nolia_web_origin",
    "Compose_File",
    "DATABASE_PASSWORD",
    "PGPASSWORD",
    "NODE_OPTIONS",
    "NODE_TLS_REJECT_UNAUTHORIZED",
  ]) {
    assert.throws(() => cleanEnvironment({ [name]: "secret-marker" }), {
      message: "AMBIENT_CONFIGURATION_CONFLICT",
    });
  }
  assert.deepEqual(
    cleanEnvironment(
      { PATH: "path", web_origin: "https://localhost" },
      { WEB_ORIGIN: "https://localhost" },
    ),
    { PATH: "path", WEB_ORIGIN: "https://localhost" },
  );
});
test(
  "persistent initialization, atomic projection, locks and missing identity fail closed",
  { timeout: 240_000 },
  () => {
    const scratch = mkdtempSync(join(tmpdir(), "nolia-config-test-"));
    try {
      const directory = join(scratch, "installation");
      privateDirectory(directory);
      const settings = newSettings("fixture", "desktop-linux");
      const initial = withInstallationLock(directory, () =>
        initializeInstallation(directory, settings),
      );
      const repeat = initializeInstallation(directory, settings);
      assert.equal(digest(initial.secrets), digest(repeat.secrets));
      assert.equal(initial.identity.lifecycle, "pending");
      assert.throws(
        () =>
          withInstallationLock(directory, () =>
            withInstallationLock(directory, () => 1),
          ),
        /INSTALLATION_LOCKED/u,
      );
      const generation = publishGeneration(directory, initial, source);
      verifyGeneration(directory, generation, initial, source);
      assert.equal(
        digest(readJson(join(directory, "current.json"))),
        digest(generation),
      );
      const apiProjection = join(
        directory,
        "generations",
        generation.id,
        "api.env",
      );
      const saved = privateRead(apiProjection);
      writeFileSync(apiProjection, saved + "FOREIGN=yes\n");
      assert.throws(
        () => verifyGeneration(directory, generation, initial, source),
        /PARTIAL_OR_MODIFIED/u,
      );
      writeFileSync(apiProjection, saved);
      assert.throws(
        () => verifyGeneration(directory, generation, initial, "b".repeat(40)),
        /STALE_GENERATION/u,
      );
      const secretPath = join(authorityDirectory(directory), "secrets.json");
      const before = readFileSync(secretPath);
      rmSync(secretPath);
      assert.throws(
        () => initializeInstallation(directory, settings),
        /PROTECTED_INPUT_UNREADABLE/u,
      );
      assert.equal(
        readFileSync(
          join(authorityDirectory(directory), "settings.json"),
          "utf8",
        ).includes(settings.project),
        true,
      );
      assert.equal(
        before.includes(Buffer.from(initial.secrets.encryptionKey)),
        true,
      );
      const interrupted = join(scratch, "interrupted");
      privateDirectory(interrupted);
      privateDirectory(join(interrupted, "pending-initialization"));
      privateWrite(
        join(interrupted, "pending-initialization", "secrets.json"),
        "partial",
      );
      assert.throws(
        () => initializeInstallation(interrupted, settings),
        /INTERRUPTED_INITIALIZATION/u,
      );
      assert.equal(
        readFileSync(
          join(interrupted, "pending-initialization", "secrets.json"),
          "utf8",
        ),
        "partial",
      );
      const unsafe = join(scratch, "unsafe");
      mkdirSync(unsafe);
      if (process.platform !== "win32") {
        assert.throws(() => protection(unsafe), /UNSAFE_FILE_PERMISSIONS/u);
      }
      assert.throws(
        () => loadInstallation(directory),
        /PROTECTED_INPUT_UNREADABLE/u,
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test("desired local analyzer is optional, strictly shaped and confined to the managed Web env", () => {
  const directory = mkdtempSync(join(tmpdir(), "nolia-analyzer-"));
  try {
    const initial = initializeInstallation(
      directory,
      newSettings("fixture", "default"),
    );
    const legacy = publishGeneration(directory, initial, source);
    const file = (id: string, name: string) =>
      privateRead(join(directory, "generations", id, name));
    const keys = [
      "NOLIA_DESIRED_ANALYZER_KIND",
      "NOLIA_DESIRED_ANALYZER_MODEL",
    ] as const;
    for (const name of Object.keys(legacy.files)) {
      for (const key of keys) {
        assert.equal(file(legacy.id, name).includes(key), false);
      }
    }
    for (const model of ["example:2b-q4_K_M", "second.model"]) {
      const desiredAnalyzer = { kind: "ollama" as const, model };
      const settings = validateSettings({
        ...initial.settings,
        desiredAnalyzer,
      });
      const generation = publishGeneration(
        directory,
        { ...initial, settings },
        source,
      );
      for (const name of Object.keys(legacy.files)) {
        const rendered = file(generation.id, name);
        if (name === "web.env") {
          assert.ok(rendered.split("\n").includes(keys[0] + "=ollama"));
          assert.ok(rendered.split("\n").includes(keys[1] + "=" + model));
        } else {
          assert.equal(
            rendered,
            file(legacy.id, name),
            "unexpected change to " + name,
          );
        }
      }
    }
    for (const descriptor of [
      null,
      undefined,
      [],
      {},
      "ollama",
      { kind: "ollama" },
      { model: "example" },
      { kind: "remote", model: "example" },
      { kind: "ollama", model: "example", endpoint: "fixture" },
      ...[
        "",
        "https://example.invalid",
        "a::b",
        ":b",
        "a:",
        "../a",
        "a/b",
        "a b",
        "a\n",
        "-a",
        "a".repeat(129),
      ].map((model) => ({ kind: "ollama", model })),
    ]) {
      assert.throws(
        () =>
          validateSettings({
            ...initial.settings,
            desiredAnalyzer: descriptor,
          }),
        /INVALID_DESIRED_ANALYZER/u,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("managed analysis off → qualified → off projects the same trust only to Compose Web/API", () => {
  const settings = newSettings("analysis-example", "default"),
    secrets = newSecrets(),
    before = projectEnvironment(settings, secrets);
  const publicKey = generateKeyPairSync("ed25519").publicKey.export({
    format: "jwk",
  }).x;
  assert.ok(publicKey);
  const base = {
    imageDigest: "sha256:" + "a".repeat(64),
    modelDigest: "sha256:" + "b".repeat(64),
    backend: "cpu" as const,
    generation: "g1",
    issuer: "offline-owner",
    publicKey,
  };
  settings.desiredAnalyzer = { kind: "ollama", model: "fictional:fixture" };
  assert.equal(
    projectEnvironment(settings, secrets).web["NOLIA_MANAGED_DESCRIPTOR"],
    undefined,
  );
  settings.managedAnalyzer = base;
  assert.equal(
    projectEnvironment(settings, secrets).api["NOLIA_MANAGED_DESCRIPTOR"],
    undefined,
  );
  settings.managedAnalyzer = {
    ...base,
    qualification: {
      ...base,
      installation: settings.project,
      origin: origin(settings),
      model: settings.desiredAnalyzer.model,
      until: 2_000_000_000_000,
    },
  };
  const projected = projectEnvironment(settings, secrets);
  const web = projected.web["NOLIA_MANAGED_DESCRIPTOR"];
  assert.ok(web);
  assert.equal(web, projected.api["NOLIA_MANAGED_DESCRIPTOR"]);
  assert.deepEqual(
    Object.keys(JSON.parse(Buffer.from(web, "base64url").toString())).sort(),
    [
      "generation",
      "installation",
      "issuer",
      "model",
      "origin",
      "publicKey",
      "qualifiedUntil",
    ].sort(),
  );
  for (const key of [
    "worker",
    "oauth",
    "mcp",
    "mcp-gateway",
    "migrate",
    "postgres",
  ] as const) {
    assert.deepEqual(projected[key], before[key]);
  }
  assert.equal(
    projectEnvironment(settings, secrets, true).web["NOLIA_MANAGED_DESCRIPTOR"],
    undefined,
  );
  assert.throws(() =>
    validateSettings({
      ...settings,
      managedAnalyzer: { ...base, endpoint: "https://other.invalid" },
    }),
  );
  delete settings.managedAnalyzer;
  delete settings.desiredAnalyzer;
  assert.deepEqual(projectEnvironment(settings, secrets), before);
});
