import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import {
  fixtureDirectory,
  docker,
} from "../../../../../scripts/private-projects/fixture-runtime.mjs";
import { withDisposableProjectFixture } from "../../../../../scripts/private-projects/fixture-lifecycle.mjs";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    existsSync: (path) =>
      path === "/usr/libexec/docker/cli-plugins/docker-compose" ||
      actual.existsSync(path),
  };
});
vi.mock("../../../../../scripts/private-projects/bootstrap.mjs", () => ({
  bootstrap: vi.fn(async () => undefined),
}));
vi.mock("../../../../../scripts/private-projects/prepare.mjs", () => ({
  preparePrivateProjects(project) {
    // Recorder only; no credentials and no Docker process.
    const dir = fixtureDirectory(project);
    mkdirSync(dir, { mode: 0o700 });
    return dir;
  },
}));

describe("documented disposable qualification entry and image ownership", () => {
  let records;
  let tag;
  let owned;
  let fail;
  let project;
  let priorDir;
  let priorImage;
  function record(binary, args, options) {
    records.push({ binary, args, env: options.env });
    project = options.env.NOLIA239_FIXTURE_NAME;
    const action = args[0] === "--host" ? args.slice(2) : args;
    if (action.includes("up") && fail === "startup")
      throw Object.assign(new Error("synthetic startup"), { status: 12 });
    if (action[0] === "build") {
      tag = action[action.indexOf("--tag") + 1];
      owned = true;
      if (fail === "build")
        throw Object.assign(new Error("synthetic build"), { status: 13 });
    }
    if (action[0] === "image" && action[1] === "ls") {
      const expected = "architecture-web-worker:" + project;
      return (tag === expected || tag === "occupied") &&
        (!action.some((x) => x.startsWith("label=")) || owned)
        ? expected
        : "";
    }
    if (action[0] === "image" && action[1] === "rm") tag = undefined;
    if (action[0] === "volume" && action[1] === "ls")
      return project + "_project-worker-secrets";
    if (action[0] === "network" && action[1] === "ls")
      return project + "_default";
    return "";
  }
  beforeEach(() => {
    records = [];
    tag = undefined;
    owned = false;
    fail = undefined;
    project = undefined;
    priorDir = process.env.NOLIA_PROJECT_SECRETS;
    priorImage = process.env.NOLIA239_WORKER_IMAGE;
    vi.mocked(execFileSync).mockImplementation(record);
    vi.stubEnv("DOCKER_CONTEXT", "not-a-local-context");
    vi.stubEnv("DOCKER_HOST", "tcp://invalid.example:2376");
    vi.stubEnv("DOCKER_CONFIG", "not-a-local-config");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    expect(process.env.NOLIA_PROJECT_SECRETS).toBe(priorDir);
    expect(process.env.NOLIA239_WORKER_IMAGE).toBe(priorImage);
    if (project) expect(existsSync(fixtureDirectory(project))).toBe(false);
  });
  function assertLocal() {
    const host =
      process.platform === "win32"
        ? "npipe:////./pipe/docker_engine"
        : "unix:///var/run/docker.sock";
    expect(records.length).toBeGreaterThan(0);
    for (const { binary, args, env } of records) {
      expect(env.DOCKER_HOST).toBe(host);
      expect(env.DOCKER_CONTEXT).toBeUndefined();
      expect(env.DOCKER_CONFIG).toBeUndefined();
      expect(binary).not.toContain("not-a-local");
      if (args[0] === "--host") expect(args[1]).toBe(host);
      else expect(args.slice(0, 2)).toEqual(["-p", project]);
    }
  }
  it("uses only the local socket and retires the exact labelled tag", async () => {
    await withDisposableProjectFixture(async (name) => {
      expect(process.env.NOLIA239_WORKER_IMAGE).toBe(
        "architecture-web-worker:" + name,
      );
    });
    assertLocal();
    expect(
      records.some(
        ({ args }) =>
          args.includes("--label") &&
          args.includes("nolia.private-project-fixture=" + project),
      ),
    ).toBe(true);
    expect(
      records
        .filter(({ args }) => args.includes("image") && args.includes("rm"))
        .map(({ args }) => args.slice(-1)),
    ).toEqual([["architecture-web-worker:" + project]]);
    expect(tag).toBeUndefined();
  });
  it("cleans up partial up failure without bootstrap/exercise or remote access", async () => {
    fail = "startup";
    const exercise = vi.fn();
    await expect(withDisposableProjectFixture(exercise)).rejects.toThrow(
      "Fixed local compose command failed (12)",
    );
    expect(exercise).not.toHaveBeenCalled();
    assertLocal();
    expect(
      records.some(
        ({ args }) => args.includes("down") && args.includes("--volumes"),
      ),
    ).toBe(true);
    expect(records.some(({ args }) => args.includes("build"))).toBe(false);
  });
  it("cleans up an interrupted build after the fixture's tag was created", async () => {
    fail = "build";
    const exercise = vi.fn();
    await expect(withDisposableProjectFixture(exercise)).rejects.toThrow(
      "Fixed local docker command failed (13)",
    );
    expect(exercise).not.toHaveBeenCalled();
    assertLocal();
    expect(tag).toBeUndefined();
  });
  it("never builds or removes a pre-existing, unowned tag", async () => {
    tag = "occupied";
    await expect(withDisposableProjectFixture(vi.fn())).rejects.toThrow(
      "Disposable candidate image tag already exists",
    );
    assertLocal();
    expect(records.some(({ args }) => args.includes("build"))).toBe(false);
    expect(
      records.some(({ args }) => args.includes("image") && args.includes("rm")),
    ).toBe(false);
    expect(tag).toBe("occupied");
  });
  it("uses the same local lifecycle without doing any build for the HTTP-only journey", async () => {
    await withDisposableProjectFixture(async () => {
      expect(process.env.NOLIA239_WORKER_IMAGE).toBeUndefined();
    }, false);
    assertLocal();
    expect(
      records.some(
        ({ args }) => args.includes("build") || args.includes("image"),
      ),
    ).toBe(false);
  });
  it("rejects foreign or force-remove image arguments before any process starts", () => {
    const name = "nolia239-guard";
    for (const args of [
      ["image", "rm", "unrelated:tag"],
      ["image", "rm", "--force", "architecture-web-worker:" + name],
      ["image", "ls", "--filter", "reference=*"],
    ]) {
      expect(() => docker(name, args)).toThrow(
        "Invalid disposable image action",
      );
    }
    expect(records).toEqual([]);
  });
});
