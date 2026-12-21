import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// CI uses Ubuntu system tools; local Windows verification uses Git for Windows.
export function evidenceGitExecutable(platform: NodeJS.Platform) {
  return platform === "win32"
    ? "C:/Program Files/Git/cmd/git.exe"
    : "/usr/bin/git";
}
const gitExecutable = evidenceGitExecutable(process.platform);

const oid = /^[a-f0-9]{40}$/u;
export const digest = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
export const encode = (value: unknown) => JSON.stringify(value);
export function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
export function record(value: unknown): Record<string, unknown> {
  assert(
    value && typeof value === "object" && !Array.isArray(value),
    "Expected record",
  );
  return value as Record<string, unknown>;
}
export function artifactRef(id: unknown, fingerprint: unknown) {
  assert(
    typeof id === "string" && /^[1-9]\d*$/u.test(id) && natural(Number(id)),
    "Missing artifact ID",
  );
  assert(
    typeof fingerprint === "string" &&
      /^(?:sha256:)?[0-9a-f]{64}$/u.test(fingerprint),
    "Missing artifact digest",
  );
  return { id: Number(id), digest: fingerprint.replace(/^sha256:/u, "") };
}
export function runStamp(root: string, env: NodeJS.ProcessEnv) {
  const git = (...args: string[]) =>
    execFileSync(gitExecutable, ["-C", root, ...args], {
      encoding: "utf8",
    }).trim();
  const candidate = git("rev-parse", "HEAD");
  assert(
    oid.test(candidate) && candidate === env.CANDIDATE_SHA,
    "Candidate checkout mismatch",
  );
  const tree = git("rev-parse", "HEAD^{tree}");
  const parents = git("show", "-s", "--format=%P", "HEAD")
    .split(" ")
    .filter(Boolean);
  assert(
    oid.test(tree) && parents.every((p) => oid.test(p)),
    "Missing Git identity",
  );
  const comparisonBase =
    env.COMPARISON_BASE && env.COMPARISON_BASE !== "0".repeat(40)
      ? env.COMPARISON_BASE
      : (parents[0] ??
        execFileSync(
          gitExecutable,
          ["-C", root, "hash-object", "-w", "-t", "tree", "--stdin"],
          { input: "", encoding: "utf8" },
        ).trim());
  assert(oid.test(comparisonBase), "Invalid comparison base");
  git("cat-file", "-e", comparisonBase);
  const repository = env.GITHUB_REPOSITORY,
    repositoryId = Number(env.GITHUB_REPOSITORY_ID);
  const workflow = env.GITHUB_WORKFLOW_REF,
    control = env.GITHUB_WORKFLOW_SHA;
  assert(
    repository &&
      /^[-\w.]+\/[-\w.]+$/u.test(repository) &&
      natural(repositoryId),
    "Invalid repository identity",
  );
  assert(
    env.GITHUB_REF &&
      workflow &&
      [
        repository +
          "/.github/workflows/delivery-automation-validation.yml@" +
          env.GITHUB_REF,
        repository + "/.github/workflows/release.yml@" + env.GITHUB_REF,
      ].includes(workflow) &&
      control &&
      oid.test(control),
    "Unexpected workflow revision",
  );
  assert.equal(git("cat-file", "-t", control), "commit");
  const run = Number(env.GITHUB_RUN_ID),
    attempt = Number(env.GITHUB_RUN_ATTEMPT);
  assert(natural(run) && natural(attempt), "Invalid run or attempt");
  let pr: null | { number: number; head: string; base: string } = null;
  if (env.GITHUB_EVENT_NAME === "pull_request") {
    assert(env.GITHUB_EVENT_PATH, "Missing PR event");
    const payload = record(
        JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")),
      ),
      pull = record(payload.pull_request);
    const head = record(pull.head).sha,
      base = record(pull.base).sha;
    assert(
      natural(pull.number) &&
        typeof head === "string" &&
        typeof base === "string",
      "Missing PR identity",
    );
    assert.equal(comparisonBase, base);
    assert.equal(control, candidate);
    assert.deepEqual(parents, [base, head]);
    assert.equal(env.GITHUB_SHA, candidate);
    assert.equal(
      workflow,
      repository +
        "/.github/workflows/delivery-automation-validation.yml@refs/pull/" +
        pull.number +
        "/merge",
    );
    pr = { number: pull.number, head, base };
  }
  return {
    version: 2,
    repository,
    repositoryId,
    workflow,
    control,
    reusable: ".github/workflows/repository-validation.yml",
    candidate,
    tree,
    parents,
    comparisonBase,
    pr,
    run,
    attempt,
  };
}
export type RunStamp = ReturnType<typeof runStamp>;
