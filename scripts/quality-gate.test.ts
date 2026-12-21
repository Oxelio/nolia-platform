import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { crc32 } from "node:zlib";

import {
  candidateIdentity,
  createIdentity,
  evaluatePr,
  EVIDENCE_DAYS,
  type EvidenceApi,
  githubClient,
  lintTitle,
  resolveEvidence,
  runQualityCli,
  validationRoute,
  verifyIdentity,
} from "./pr-validation-evidence.ts";
import { qualityGate } from "./quality-gate.ts";

const sha = (letter: string) => letter.repeat(40);
const repo = "Oxelio/architecture-web";
const now = Date.now();
const timestamp = new Date(now - 60000).toISOString();
const payload = {
  action: "opened",
  repository: { id: 1, full_name: repo },
  pull_request: {
    number: 90,
    state: "open",
    title: "ci: validate PR metadata",
    merge_commit_sha: sha("c"),
    head: { sha: sha("a"), repo: { id: 1, full_name: repo } },
    base: { ref: "main", sha: sha("b") },
  },
};
const identity = candidateIdentity(payload, sha("c"));

// A stored ZIP fixture avoids a platform-specific archive creation dependency.
function identityZip(content: string) {
  const name = Buffer.from("identity.json"),
    data = Buffer.from(content);
  const local = Buffer.alloc(30),
    central = Buffer.alloc(46),
    end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc32(data), 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}
const env = {
  CANDIDATE_SHA: sha("c"),
  COMPARISON_BASE: sha("b"),
  GITHUB_SHA: sha("c"),
  GITHUB_WORKFLOW_SHA: sha("c"),
  GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/delivery-automation-validation.yml@refs/pull/90/merge`,
  GITHUB_RUN_ID: "10",
  GITHUB_RUN_ATTEMPT: "2",
  VALIDATION_JOB: "primary",
};
function record(job = "primary") {
  return createIdentity({
    env: { ...env, VALIDATION_JOB: job },
    payload,
    checkout: sha("c"),
    tree: sha("e"),
    parents: [sha("b"), sha("a")],
    now: now - 60000,
  });
}
interface SourceFixture {
  id: number;
  run_number: number;
  run_attempt: number;
  workflow_id: number;
  check_suite_id: number;
  event: string;
  path: string;
  display_title: string;
  repository: { id: number; full_name: string };
  head_repository: { id: number; full_name?: string };
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  referenced_workflows: { path: string; sha: string; ref: string }[];
}

interface JobFixture {
  id?: number;
  name: string;
  run_id: number;
  head_sha: string;
  status: string;
  conclusion: string | undefined;
  check_run_url?: string;
  steps: { name: string; conclusion: string }[];
}

function first<T>(items: T[]): T {
  const value = items[0];
  assert.ok(value !== undefined);
  return value;
}

function fixture() {
  const source: SourceFixture = {
    id: 10,
    run_number: 10,
    run_attempt: 2,
    workflow_id: 5,
    check_suite_id: 7,
    event: "pull_request",
    path: ".github/workflows/delivery-automation-validation.yml",
    display_title: "Repository CI [full] PR #90",
    repository: payload.repository,
    head_repository: payload.pull_request.head.repo,
    head_sha: sha("a"),
    status: "completed",
    conclusion: "success",
    html_url: "https://github.com/Oxelio/architecture-web/actions/runs/10",
    referenced_workflows: [
      {
        path: `${repo}/.github/workflows/repository-validation.yml@${sha("c")}`,
        sha: sha("c"),
        ref: "refs/pull/90/merge",
      },
    ],
  };
  const names = [
    "validate / Validate repository and delivery tooling",
    "validate / Node 24 compatibility",
    "validate / Docker runtime and installation",
    "validate / Coverage assembly",
    "validate / Required validation complete",
    "Select validation route",
    "Dependency review",
    "Quality checks",
  ];
  const jobs: JobFixture[] = names.map((name, index) => ({
    id: 100 + index,
    name,
    run_id: 10,
    head_sha: sha("a"),
    status: "completed",
    conclusion: "success",
    check_run_url: `https://api.github.com/repos/${repo}/check-runs/${100 + index}`,
    steps:
      name === "Select validation route"
        ? [{ name: "Selected validation route (full)", conclusion: "success" }]
        : [
            { name: "Record PR validation identity", conclusion: "success" },
            { name: "Publish PR validation identity", conclusion: "success" },
            { name: "Install locked dependencies", conclusion: "success" },
          ],
  }));
  const artifacts = ["primary", "node24", "runtime"].map((job, index) => ({
    id: index + 20,
    name: `pr-validation-identity-2-${job}`,
    size_in_bytes: 500,
    expired: false,
    created_at: timestamp,
    expires_at: new Date(now + 86400000).toISOString(),
    digest: "sha256:" + "a".repeat(64),
    workflow_run: {
      id: 10,
      repository_id: 1,
      head_repository_id: 1,
      head_sha: sha("a"),
    },
  }));
  const records = [record(), record("node24"), record("runtime")];
  const stamp = {
    version: 2,
    repository: repo,
    repositoryId: 1,
    workflow: env.GITHUB_WORKFLOW_REF,
    control: sha("c"),
    reusable: ".github/workflows/repository-validation.yml",
    candidate: sha("c"),
    tree: sha("e"),
    parents: [sha("b"), sha("a")],
    comparisonBase: sha("b"),
    pr: { number: 90, head: sha("a"), base: sha("b") },
    run: 10,
    attempt: 2,
  };
  const reference = (id: number) => ({ id, digest: "a".repeat(64) });
  const consumption = {
    version: 2,
    stamp,
    identities: {
      primary: reference(20),
      runtime: reference(22),
      node24: reference(21),
    },
    consumed: {
      native: reference(40),
      workspace: reference(41),
      type: reference(42),
      lcov: reference(43),
    },
    inventory: "b".repeat(64),
    type: "c".repeat(64),
    lcov: "d".repeat(64),
  };
  artifacts.push({
    ...structuredClone(first(artifacts)),
    name: "validation-consumption-2",
    id: 23,
  });
  const runs = [source];
  const checks = jobs.map((job) => ({
    name: job.name,
    app: { id: 15368 },
    check_suite: { id: 7 },
    head_sha: sha("a"),
    status: "completed",
    conclusion: "success",
  }));
  // Match the actual REST wire response, which omits merge_commit_sha.
  const { merge_commit_sha: _mergeSha, ...live } = structuredClone(
    payload.pull_request,
  );
  const reads: string[] = [];
  const mergeRef: {
    ref: string;
    object: { type: string; sha: string | null };
  } = {
    ref: "refs/pull/90/merge",
    object: { type: "commit", sha: sha("c") },
  };
  const state = {
    source,
    jobs,
    artifacts,
    records,
    consumption,
    runs,
    checks,
    live,
    mergeRef,
    reads,
  };
  const api: EvidenceApi = {
    async request(path) {
      state.reads.push(path);
      if (path === "/git/commits/" + sha("c")) {
        return {
          sha: sha("c"),
          tree: { sha: sha("e") },
          parents: [{ sha: sha("b") }, { sha: sha("a") }],
        };
      }
      if (path === "/actions/runs/99") {
        return { workflow_id: 5 };
      }
      if (path === "/actions/runs/10") {
        return state.source;
      }
      if (path.startsWith("/check-runs/")) {
        return state.checks[Number(path.split("/").at(-1)) - 100];
      }
      if (path === "/pulls/90") {
        return structuredClone(state.live);
      }
      if (path === "/git/ref/pull/90/merge") {
        return structuredClone(state.mergeRef);
      }
      throw new Error(`Unexpected request: ${path}`);
    },
    async pages(path, key) {
      state.reads.push(path);
      if (key === "workflow_runs") {
        return state.runs;
      }
      if (path === "/actions/runs/10/attempts/2/jobs") {
        return state.jobs;
      }
      if (path === "/actions/runs/10/artifacts") {
        return state.artifacts;
      }
      throw new Error(`Unexpected pages: ${path}`);
    },
    async artifact(id) {
      return id === 23 ? state.consumption : state.records[id - 20];
    },
  };
  return {
    ...state,
    api,
    resolve: () => resolveEvidence({ api, identity, runId: 99, now }),
  };
}

test("only explicit title/body edits use metadata validation", () => {
  for (const changes of [
    { body: { from: "old" } },
    { title: { from: "old" } },
    { title: {}, body: {} },
  ]) {
    assert.equal(
      validationRoute("pull_request", {
        ...payload,
        action: "edited",
        changes,
      }),
      "metadata",
    );
  }
  for (const action of [
    "opened",
    "reopened",
    "synchronize",
    "ready_for_review",
  ]) {
    assert.equal(
      validationRoute("pull_request", { ...payload, action }),
      "full",
    );
  }
  for (const changes of [
    undefined,
    {},
    { base: {} },
    { title: {}, base: {} },
    { unknown: {} },
    { title: {}, unknown: {} },
  ]) {
    assert.equal(
      validationRoute("pull_request", {
        ...payload,
        action: "edited",
        changes,
      }),
      "full",
    );
  }
  for (const event of ["push", "workflow_dispatch"]) {
    assert.equal(validationRoute(event, payload), "full");
  }
});

test("identity records actual inputs, checkout and merge parents rather than inferred run inputs", () => {
  assert.equal(record().comparisonBaseInput, sha("b"));
  assert.equal(record("node24").job, "node24");
  for (const replacement of [
    { checkout: sha("d") },
    { parents: [sha("a"), sha("b")] },
    { env: { ...env, COMPARISON_BASE: sha("d") } },
    { env: { ...env, GITHUB_WORKFLOW_SHA: sha("a") } },
    { env: { ...env, GITHUB_RUN_ATTEMPT: "0" } },
  ]) {
    assert.throws(() =>
      createIdentity({
        env,
        payload,
        checkout: sha("c"),
        tree: sha("e"),
        parents: [sha("b"), sha("a")],
        ...replacement,
      }),
    );
  }
  assert.throws(() => candidateIdentity({}, sha("c")), /Incomplete/u);
});

test("metadata skips alone never count as validation evidence", () => {
  const good = {
    event: "pull_request",
    mode: "metadata",
    validation: "skipped",
    dependencyReview: "skipped",
    commitlint: "success",
    evidence: { verified: true },
  };
  assert.equal(qualityGate(good), true);
  for (const replacement of [
    { evidence: undefined },
    { evidence: { verified: false } },
    { commitlint: "failure" },
    { validation: "success" },
    { dependencyReview: "cancelled" },
    { event: "push" },
    { mode: "unknown" },
  ]) {
    assert.equal(qualityGate({ ...good, ...replacement }), false);
  }
});

test("successful original run, provider, jobs, attempt and immutable identities are all required", async () => {
  const f = fixture();
  assert.deepEqual(await f.resolve(), {
    verified: true,
    runId: 10,
    attempt: 2,
    url: f.source.html_url,
  });
  assert.ok(f.reads.includes("/actions/runs/10/attempts/2/jobs"));
});

test("run markers, successful head checks and older green runs cannot substitute for proof", async () => {
  for (const result of ["failure", "cancelled", "skipped", "neutral", null]) {
    const f = fixture();
    f.source.conclusion = result;
    f.runs.push({
      ...structuredClone(f.source),
      id: 9,
      run_number: 9,
      conclusion: "success",
    });
    await assert.rejects(f.resolve(), /Newest full/u);
  }
  for (const status of ["queued", "in_progress", "waiting"]) {
    const f = fixture();
    f.source.status = status;
    await assert.rejects(f.resolve(), /Newest full/u);
  }
  for (const mutate of [
    (f) => {
      f.runs.length = 0;
    },
    (f) => {
      f.source.display_title = "Repository CI [metadata] PR #90";
      const route = f.jobs.find((j) => j.name === "Select validation route");
      if (route) {
        route.steps = [];
      }
    },
    (f) => {
      f.source.repository = { id: 2, full_name: "other/repo" };
    },
    (f) => {
      f.source.head_repository = { id: 2 };
    },
    (f) => {
      f.source.path = ".github/workflows/other.yml";
    },
    (f) => {
      f.source.event = "workflow_dispatch";
    },
    (f) => {
      first(f.source.referenced_workflows).sha = sha("d");
    },
    (f) => {
      first(f.source.referenced_workflows).ref = "refs/pull/91/merge";
    },
    (f) => {
      f.jobs.pop();
    },
    (f) => {
      f.jobs.push(first(f.jobs));
    },
    (f) => {
      first(f.checks).app.id = 12526;
    },
    (f) => {
      first(f.checks).check_suite.id = 8;
    },
    (f) => {
      first(f.jobs).check_run_url = "https://attacker.invalid/100";
    },
    (f) => {
      first(f.jobs).steps.reverse();
    },
    (f) => {
      f.artifacts.pop();
    },
    (f) => {
      f.artifacts.push(first(f.artifacts));
    },
    (f) => {
      first(f.records).attempt = 1;
    },
    (f) => {
      first(f.records).identity.base = sha("d");
    },
    (f) => {
      first(f.records).workflowSha = sha("d");
    },
    (f) => {
      first(f.records).runId = 9;
    },
  ] satisfies ((value: ReturnType<typeof fixture>) => void)[]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(f.resolve());
  }
  for (const name of [
    "failure",
    "cancelled",
    "skipped",
    "neutral",
    undefined,
  ]) {
    const f = fixture();
    first(f.jobs).conclusion = name;
    await assert.rejects(f.resolve(), /Source job/u);
  }
});

test("retention is bounded by original evidence age and actual platform expiration", () => {
  for (const change of [
    (r, a) => {
      a.expired = true;
    },
    (r, a) => {
      a.expires_at = timestamp;
    },
    (r) => {
      r.createdAt = new Date(
        now - (EVIDENCE_DAYS + 1) * 86400000,
      ).toISOString();
    },
    (r) => {
      r.createdAt = new Date(now + 1000).toISOString();
    },
    (r, a) => {
      a.workflow_run.id = 9;
    },
    (r, a) => {
      a.workflow_run.head_sha = sha("d");
    },
  ] satisfies ((
    value: ReturnType<typeof record>,
    artifact: ReturnType<typeof fixture>["artifacts"][number],
  ) => void)[]) {
    const f = fixture(),
      r = record(),
      a = first(f.artifacts);
    change(r, a);
    assert.throws(() =>
      verifyIdentity(r, {
        identity,
        source: f.source,
        job: "primary",
        tree: sha("e"),
        artifact: a,
        now,
      }),
    );
  }
});

test("newer metadata-named full validations cannot hide behind an older green run", async () => {
  for (const conclusion of ["failure", "cancelled", null]) {
    const f = fixture();
    const run = {
      ...f.source,
      id: 11,
      run_number: 11,
      display_title: "Repository CI [metadata] PR #90",
      conclusion,
    };
    f.runs.push(run);
    const pages = f.api.pages;
    f.api.pages = async (path, key) =>
      path === "/actions/runs/11/attempts/2/jobs"
        ? [
            {
              name: "Select validation route",
              run_id: 11,
              head_sha: sha("a"),
              status: "completed",
              conclusion: "success",
              steps: [
                {
                  name: "Selected validation route (full)",
                  conclusion: "success",
                },
              ],
            },
          ]
        : pages(path, key);
    await assert.rejects(f.resolve(), /Newest full/u);
  }
  const f = fixture();
  f.runs.push({ ...f.source, id: 9, run_number: 9 });
  f.source.display_title = "Repository CI [metadata] PR #90";
  assert.equal((await f.resolve()).runId, 10);
});

test("only a verified newer metadata route permits reuse of an original full run", async () => {
  for (const mutate of [
    () => null,
    (run) => {
      run.status = "in_progress";
    },
    (_, route) => {
      route.conclusion = "cancelled";
    },
    (_, route) => {
      route.steps = [];
    },
    (_, route) => {
      first(route.steps).conclusion = "skipped";
    },
    (_, route) => {
      route.run_id = 12;
    },
  ] satisfies ((run: SourceFixture, route: JobFixture) => unknown)[]) {
    const f = fixture();
    const run = {
      ...f.source,
      id: 11,
      run_number: 11,
      display_title: "Repository CI [metadata] PR #90",
      conclusion: "failure",
    };
    const route = {
      name: "Select validation route",
      run_id: 11,
      head_sha: sha("a"),
      status: "completed",
      conclusion: "success",
      steps: [
        { name: "Selected validation route (metadata)", conclusion: "success" },
      ],
    };
    f.runs.push(run);
    const pages = f.api.pages;
    f.api.pages = async (path, key) =>
      path === "/actions/runs/11/attempts/2/jobs" ? [route] : pages(path, key);
    mutate(run, route);
    if (
      run.status === "completed" &&
      route.conclusion === "success" &&
      route.steps[0]?.conclusion === "success" &&
      route.run_id === 11
    ) {
      assert.equal((await f.resolve()).runId, 10);
    } else {
      await assert.rejects(f.resolve(), /Newer validation route/u);
    }
  }
});

test("a source rerun beginning during evidence resolution invalidates the result", async () => {
  const f = fixture(),
    request = f.api.request;
  f.api.request = async (path) =>
    path === "/actions/runs/10"
      ? { ...f.source, run_attempt: 3 }
      : request(path);
  await assert.rejects(f.resolve(), /attempt changed/u);
});

test("a newer full or metadata-named run starting during resolution cannot be ignored", async () => {
  for (const mode of ["full", "metadata"]) {
    const f = fixture();
    const pages = f.api.pages;
    let lists = 0;
    f.api.pages = async (path, key) => {
      if (key === "workflow_runs" && ++lists === 2) {
        return [
          ...f.runs,
          {
            ...f.source,
            id: 11,
            run_number: 11,
            display_title: `Repository CI [${mode}] PR #90`,
            status: "in_progress",
            conclusion: null,
          },
        ];
      }
      return pages(path, key);
    };
    await assert.rejects(f.resolve(), /Newer full/u);
  }
});

test("missing or invalid workflow identities cannot authorize evidence reuse", async () => {
  for (const id of [
    undefined,
    null,
    0,
    -1,
    1.5,
    "5",
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    const f = fixture();
    const request = f.api.request;
    const pages = f.api.pages;
    f.api.request = async (path) =>
      path === "/actions/runs/99" ? { workflow_id: id } : request(path);
    f.api.pages = async (path, key) =>
      key === "workflow_runs"
        ? [{ ...f.source, workflow_id: id }]
        : pages(path, key);
    await assert.rejects(f.resolve(), /Invalid current workflow identity/u);
  }
});

test("a newer run with a malformed workflow identity cannot hide behind older evidence", async () => {
  for (const id of [undefined, null, 0, "5"]) {
    const f = fixture();
    const pages = f.api.pages;
    f.api.pages = async (path, key) =>
      key === "workflow_runs"
        ? [...f.runs, { ...f.source, id: 11, run_number: 11, workflow_id: id }]
        : pages(path, key);
    await assert.rejects(f.resolve(), /Invalid validation workflow identity/u);
  }
});

test("missing or invalid check suite identities cannot authorize evidence reuse", async () => {
  for (const id of [
    undefined,
    null,
    0,
    -1,
    1.5,
    "7",
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    const f = fixture();
    const request = f.api.request;
    const pages = f.api.pages;
    f.api.pages = async (path, key) =>
      key === "workflow_runs"
        ? [{ ...f.source, check_suite_id: id }]
        : pages(path, key);
    f.api.request = async (path) => {
      if (path.startsWith("/check-runs/")) {
        const check = f.checks[Number(path.split("/").at(-1)) - 100];
        return { ...check, check_suite: { id } };
      }
      return request(path);
    };
    await assert.rejects(f.resolve(), /Invalid source check suite identity/u);
  }
});

test("malformed GitHub run identity cannot authorize evidence reuse", async () => {
  const f = fixture();
  const pages = f.api.pages;
  let lists = 0;
  f.api.pages = async (path, key) => {
    if (key === "workflow_runs" && ++lists === 2) {
      return [...f.runs, { ...f.source, id: 11, run_number: null }];
    }
    return pages(path, key);
  };
  await assert.rejects(f.resolve(), /Invalid validation run identity/u);
});

test("valid metadata edits reuse the original complete evidence", async () => {
  const f = fixture();
  const result = await evaluatePr({
    api: f.api,
    identity,
    mode: "metadata",
    results: { validation: "skipped", dependencyReview: "skipped" },
    lint: () => true,
    runId: 99,
    accept: qualityGate,
  });
  assert.equal(result.evidence?.runId, 10);
});

test("full validation finishing after a lightweight failure validates the live invalid title", async () => {
  const f = fixture();
  f.live.title = "invalid title";
  for (const mode of ["metadata", "full"]) {
    await assert.rejects(
      evaluatePr({
        api: f.api,
        identity,
        mode,
        results: {
          validation: "success",
          dependencyReview: "success",
          currentAttempt: true,
        },
        lint: (title) => title.startsWith("ci:"),
        runId: 99,
        accept: qualityGate,
      }),
      /Current PR title/u,
    );
  }
});

test("title correction passes with complete evidence; shell text is passed as title data", async () => {
  const f = fixture();
  f.live.title = "ci: handle $(literal) `text` safely";
  let seen = "";
  const result = await evaluatePr({
    api: f.api,
    identity,
    mode: "full",
    results: {
      validation: "success",
      dependencyReview: "success",
      currentAttempt: true,
    },
    lint: (title) => {
      seen = title;
      return true;
    },
    runId: 99,
    accept: qualityGate,
  });
  assert.equal(seen, f.live.title);
  assert.equal(Object.hasOwn(result, "title"), false);
  assert.equal(JSON.stringify(result).includes(seen), false);
});

test("locked commitlint validates title data without echoing Actions commands", () => {
  assert.equal(lintTitle("ci: validate metadata $(literal) `text`"), true);
  assert.equal(lintTitle("invalid title\n::warning::untrusted title"), false);
});

test("a title or candidate change during final verification fails closed", async () => {
  for (const change of [
    (pr) => {
      pr.title = "invalid";
    },
    (pr) => {
      pr.head.sha = sha("d");
    },
    (pr) => {
      pr.base.sha = sha("d");
    },
    (pr) => {
      pr.number = 91;
    },
    (pr) => {
      pr.state = "closed";
    },
  ] satisfies ((pr: ReturnType<typeof fixture>["live"]) => void)[]) {
    const f = fixture();
    await assert.rejects(
      evaluatePr({
        api: f.api,
        identity,
        mode: "full",
        results: {
          validation: "success",
          dependencyReview: "success",
          currentAttempt: true,
        },
        lint: () => {
          change(f.live);
          return true;
        },
        runId: 99,
        accept: qualityGate,
      }),
    );
  }
});

test("API pagination is complete and API failures are never clean evidence", async () => {
  let requests = 0;
  const client = githubClient(repo, "fixture", async () =>
    Response.json({
      total_count: 101,
      jobs: ++requests === 1 ? Array(100).fill({}) : [{}],
    }),
  );
  assert.equal(
    (await client.pages("/actions/runs/10/jobs", "jobs")).length,
    101,
  );
  assert.equal(requests, 2);
  await assert.rejects(
    githubClient(
      repo,
      "fixture",
      async () => new Response(null, { status: 403 }),
    ).request("/pulls/90"),
    /403/u,
  );
  await assert.rejects(
    githubClient(repo, "fixture", async () =>
      Response.json({ total_count: 2, jobs: [{}] }),
    ).pages("/jobs", "jobs"),
    /Truncated/u,
  );
  await assert.rejects(
    githubClient(repo, "fixture", async () =>
      Response.json({ jobs: Array(100).fill({}) }),
    ).pages("/jobs", "jobs"),
    /limit/u,
  );
  assert.throws(() => githubClient(repo, ""), /unavailable/u);
});

test("REST without merge_commit_sha uses the live merge ref and rejects stale or invalid refs", async () => {
  const evaluate = (
    f: ReturnType<typeof fixture>,
    lint: (title: string) => boolean = () => true,
  ) =>
    evaluatePr({
      api: f.api,
      identity,
      mode: "full",
      results: {
        validation: "success",
        dependencyReview: "success",
        currentAttempt: true,
      },
      lint,
      runId: 99,
      accept: qualityGate,
    });
  const good = fixture();
  assert.equal(Object.hasOwn(good.live, "merge_commit_sha"), false);
  await evaluate(good);
  assert.equal(
    good.reads.filter((path) => path === "/git/ref/pull/90/merge").length,
    2,
  );
  for (const mutate of [
    (f) => {
      f.mergeRef.ref = "refs/pull/91/merge";
    },
    (f) => {
      f.mergeRef.object.type = "blob";
    },
    (f) => {
      f.mergeRef.object.sha = sha("d");
    },
    (f) => {
      f.mergeRef.object.sha = null;
    },
  ] satisfies ((value: ReturnType<typeof fixture>) => void)[]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(evaluate(f));
  }
  const changed = fixture();
  await assert.rejects(
    evaluate(changed, () => {
      changed.mergeRef.object.sha = sha("d");
      return true;
    }),
  );
});

test("artifact downloads check digest and do not forward credentials to storage", async () => {
  const calls: { url: string; options: RequestInit | undefined }[] = [];
  const client = githubClient(
    repo,
    "fixture-credential",
    async (url, options) => {
      calls.push({ url: String(url), options });
      return calls.length === 1
        ? new Response(null, {
            status: 302,
            headers: {
              location: "https://fixture.blob.core.windows.net/signed",
            },
          })
        : new Response("not a zip");
    },
  );
  await assert.rejects(
    client.artifact(20, `sha256:${"0".repeat(64)}`),
    /digest mismatch/u,
  );
  assert.equal(calls[1]?.options?.headers, undefined);
  const invalid = githubClient(
    repo,
    "fixture",
    async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://attacker.invalid" },
      }),
  );
  await assert.rejects(
    invalid.artifact(
      20,
      `sha256:${createHash("sha256").update("x").digest("hex")}`,
    ),
    /location/u,
  );
});

test("a real ZIP identity artifact is verified and parsed without executing contents", async () => {
  const bytes = identityZip(JSON.stringify(record()));
  let requests = 0;
  const client = githubClient(repo, "fixture", async () =>
    ++requests === 1
      ? new Response(null, {
          status: 302,
          headers: { location: "https://fixture.blob.core.windows.net/signed" },
        })
      : new Response(new Uint8Array(bytes)),
  );
  const decoded = await client.artifact(
    20,
    `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  );
  assert.deepEqual(decoded, record());
});

test("CLI routing is explicit and a failed route cannot publish a green aggregate", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "quality-route-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const event = join(directory, "event.json"),
    output = join(directory, "output");
  writeFileSync(
    event,
    JSON.stringify({ ...payload, action: "edited", changes: { body: {} } }),
  );
  await runQualityCli(
    qualityGate,
    {
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_EVENT_PATH: event,
      GITHUB_OUTPUT: output,
    },
    "route",
  );
  assert.equal(readFileSync(output, "utf8"), "mode=metadata\n");
  await assert.rejects(
    runQualityCli(
      qualityGate,
      {
        GITHUB_EVENT_NAME: "push",
        ROUTE_RESULT: "failure",
        VALIDATION_MODE: "full",
      },
      "gate",
    ),
    /routing/u,
  );
  await runQualityCli(
    qualityGate,
    {
      GITHUB_EVENT_NAME: "push",
      ROUTE_RESULT: "success",
      ...env,
      ROUTE_ATTEMPT: "10:2:" + sha("c"),
      VALIDATION_RECEIPT: "10:2:" + sha("c") + ":" + sha("c"),
      VALIDATION_MODE: "full",
      VALIDATION_RESULT: "success",
      DEPENDENCY_REVIEW_RESULT: "skipped",
    },
    "gate",
  );
});

test("quality gate rejects failed, cancelled, missing and unexpectedly skipped required checks", () => {
  const good = {
    event: "pull_request",
    currentAttempt: true,
    validation: "success",
    dependencyReview: "success",
    commitlint: "success",
  };
  assert.equal(qualityGate(good), true);
  for (const key of ["validation", "dependencyReview", "commitlint"] as const) {
    for (const result of ["failure", "cancelled", "skipped", undefined]) {
      assert.equal(qualityGate({ ...good, [key]: result }), false);
    }
  }
  for (const event of ["push", "workflow_dispatch"]) {
    assert.equal(
      qualityGate({
        event,
        currentAttempt: true,
        validation: "success",
        dependencyReview: "skipped",
        commitlint: "skipped",
      }),
      true,
    );
  }
  // Sonar is not an input to required-check acceptance.
  const withSonar = { ...good, sonar: "failure" };
  assert.equal(qualityGate(withSonar), true);
  const child = spawnSync(
    process.execPath,
    [resolve(import.meta.dirname, "quality-gate.ts")],
    {
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: "pull_request",
        VALIDATION_RESULT: "success",
        DEPENDENCY_REVIEW_RESULT: "failure",
        COMMITLINT_RESULT: "success",
      },
    },
  );
  assert.equal(child.status, 1);
});

test("consumption receipt rejects altered run, same-tree different candidate, stale attempt or artifact mismatch", async () => {
  for (const change of [
    (f) => {
      f.consumption.stamp.run++;
    },
    (f) => {
      f.consumption.stamp.attempt++;
    },
    (f) => {
      f.consumption.stamp.candidate = sha("f");
    },
    (f) => {
      f.consumption.stamp.parents.reverse();
    },
    (f) => {
      f.consumption.identities.runtime.id++;
    },
    (f) => {
      f.consumption.consumed.type.id = f.consumption.consumed.lcov.id;
    },
    (f) => {
      f.consumption.lcov = "";
    },
  ] satisfies ((f: ReturnType<typeof fixture>) => void)[]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.resolve());
  }
});
test("required full validation never accepts partial reruns or absent receipts", () => {
  const valid = {
    event: "push",
    mode: "full",
    validation: "success",
    dependencyReview: "skipped",
    commitlint: "skipped",
  };
  assert.equal(qualityGate(valid), false);
  assert.equal(qualityGate({ ...valid, currentAttempt: false }), false);
});
