import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { test, type TestContext } from "node:test";

import {
  assembleCoverage,
  nativeCoverage,
  sourceContracts,
  successfulVitestExecution,
  workspaceCoverage,
} from "./ci-lane-coverage.ts";
import {
  digest,
  encode,
  evidenceGitExecutable,
  type RunStamp,
  runStamp,
} from "./ci-run-stamp.ts";
import { ciValidation, completionKey, fullReceipt } from "./ci-validation.ts";
import { runIntegrationTests } from "./run-integration-tests.ts";

const source = import.meta.dirname;
const oid = (n: string) => n.repeat(40);
const nominal: RunStamp = {
  version: 2,
  repository: "fixture/repo",
  repositoryId: 1,
  workflow: "fixture/repo/.github/workflows/release.yml@refs/heads/main",
  control: oid("b"),
  reusable: ".github/workflows/repository-validation.yml",
  candidate: oid("a"),
  tree: oid("c"),
  parents: [oid("d")],
  comparisonBase: oid("d"),
  pr: null,
  run: 9,
  attempt: 1,
};
function scratch(t: TestContext) {
  const p = mkdtempSync(join(tmpdir(), "ci338-"));
  t.after(() => rmSync(p, { recursive: true, force: true }));
  return p;
}
function file(path: string, text: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
const lcov = (path: string, count = 2) =>
  "TN:\nSF:" + path + "\nDA:1," + count + "\nLF:1\nend_of_record\n";
function fixture(folder: string, name: string) {
  const root = join(folder, name);
  mkdirSync(join(root, "scripts"), { recursive: true });
  file(
    join(root, "package.json"),
    JSON.stringify({
      type: "module",
      scripts: {
        "ci:test:integration": "node scripts/run-integration-tests.ts",
      },
    }),
  );
  for (const n of ["run-workspace-tests", "run-integration-tests"]) {
    copyFileSync(join(source, n + ".ts"), join(root, "scripts", n + ".ts"));
  }
  // A deliberately different source contract: C must not substitute its own current script inventory for S.
  const merger = readFileSync(
    join(source, "merge-coverage.ts"),
    "utf8",
  ).replace(
    /export const CI_SOURCES = \[[\s\S]*?\];/u,
    'export const CI_SOURCES = ["scripts/older-source.ts"];',
  );
  file(join(root, "scripts/merge-coverage.ts"), merger);
  file(join(root, "scripts/older-source.ts"), "export {};\n");
  for (const [path, id] of [
    ["apps/api", "api"],
    ["packages/example", "library"],
  ] as const) {
    file(
      join(root, path, "package.json"),
      JSON.stringify({
        name: id,
        scripts: {
          test: "vitest run",
          "test:coverage": "vitest run --coverage",
        },
      }),
    );
    file(join(root, path, "src/entry.ts"), "export {};\n");
  }
  return root;
}
type ExecuteWorkspace = Awaited<
  ReturnType<typeof sourceContracts>
>["runner"]["execute"];

async function withWorkspaceCommands(
  root: string,
  execute: ExecuteWorkspace,
  onCompose?: (args: string[]) => void,
) {
  const contracts = await sourceContracts(root);
  return {
    ...contracts,
    runner: { ...contracts.runner, execute },
    integration: {
      runIntegrationTests: (opts: Parameters<typeof runIntegrationTests>[0]) =>
        runIntegrationTests({
          ...opts,
          run: (_cmd, args) => {
            onCompose?.(args);
            return 0;
          },
        }),
    },
  };
}

function reportPath(args: string[]) {
  const flag = args.find((x) => x.startsWith("--outputFile.json="));
  assert.ok(flag);
  return flag.slice("--outputFile.json=".length);
}

async function produce(t: TestContext) {
  const folder = scratch(t),
    producer = fixture(folder, "producer"),
    consumer = fixture(folder, "consumer"),
    workspace = join(folder, "workspace"),
    native = join(folder, "native");
  const reportPaths: string[] = [];
  const calls: string[] = [];
  await workspaceCoverage(
    producer,
    workspace,
    nominal,
    { CI: "true" },
    await withWorkspaceCommands(
      producer,
      (_cmd, args, opts) => {
        const path = reportPath(args);
        reportPaths.push(path);
        assert.equal(
          opts.env.IAM_INTEGRATION_REDIS_URL,
          "redis://127.0.0.1:56379/15",
        );
        file(
          path,
          encode({
            success: true,
            numTotalTests: 2,
            numPassedTests: 1,
            numFailedTests: 0,
            testResults: [
              {
                assertionResults: [
                  {
                    title:
                      "qualifies the private project HTTP and account lifecycle against the local synthetic provider",
                    status: "passed",
                  },
                ],
              },
            ],
          }),
        );
        file(join(opts.cwd, "coverage/lcov.info"), lcov("src/entry.ts"));
        return 0;
      },
      (args) => calls.push(args.includes("up") ? "up" : "down"),
    ),
  );
  assert.deepEqual(calls, ["up", "down"]);
  assert.equal(reportPaths.length, 2);
  assert.ok(reportPaths.every((p) => !existsSync(p)));
  file(
    join(producer, "coverage/scripts/lcov.info"),
    lcov("scripts/older-source.ts", 3),
  );
  await nativeCoverage(producer, native, nominal);
  return { folder, consumer, producer, workspace, native };
}
test("source S owns its integration hook and native merger even when C has another inventory; bytes equal serial", async (t) => {
  const { consumer, workspace, native } = await produce(t);
  const a = await assembleCoverage(consumer, workspace, native, nominal);
  const serial = readFileSync(join(consumer, "coverage/lcov.info"), "utf8");
  assert.equal(
    serial,
    [
      lcov("apps/api/src/entry.ts"),
      lcov("packages/example/src/entry.ts"),
      lcov("scripts/older-source.ts", 3),
    ].join("\n"),
  );
  assert.equal(a.workspaceCount, 2);
  assert.equal(a.lcov, digest(serial));
  assert.match(a.inventory, /^[a-f0-9]{64}$/u);
});
for (const fault of [
  "failed command",
  "missing JSON report",
  "inconsistent pass counts",
  "missing LCOV",
] as const) {
  test(`workspace coverage continues and withholds the manifest: ${fault}`, async (t) => {
    const folder = scratch(t),
      root = fixture(folder, "producer"),
      pack = join(folder, "pack"),
      summary = join(folder, "summary.md");
    file(
      join(root, "packages/last/package.json"),
      encode({
        name: "last",
        scripts: { test: "vitest", "test:coverage": "vitest --coverage" },
      }),
    );
    const calls: string[] = [];
    const contracts = await withWorkspaceCommands(
      root,
      (_cmd, args, { cwd }) => {
        const current = relative(root, cwd).split(sep).join("/");
        calls.push(current);
        const problem = current === "apps/api" ? fault : undefined;
        const failed = problem === "failed command";
        if (problem !== "missing JSON report") {
          file(
            reportPath(args),
            encode({
              success: !failed,
              numTotalTests: 1,
              numPassedTests:
                problem === "inconsistent pass counts" ? 2 : Number(!failed),
              numFailedTests: Number(failed),
              testResults: [
                {
                  assertionResults: [
                    {
                      title:
                        "qualifies the private project HTTP and account lifecycle against the local synthetic provider",
                      status: failed ? "failed" : "passed",
                    },
                  ],
                },
              ],
            }),
          );
        }
        if (problem !== "missing LCOV") {
          file(join(cwd, "coverage/lcov.info"), lcov("src/entry.ts"));
        }
        return failed ? 7 : 0;
      },
    );

    await assert.rejects(
      workspaceCoverage(
        root,
        pack,
        nominal,
        { GITHUB_STEP_SUMMARY: summary },
        contracts,
      ),
      /Integration or cleanup failed/u,
    );
    assert.deepEqual(calls, ["apps/api", "packages/example", "packages/last"]);
    const rows = readFileSync(summary, "utf8").split(sep).join("/").split("\n");
    assert.ok(rows.includes("Overall result: FAIL"));
    assert.ok(
      rows.some(
        (row) =>
          row.startsWith("| `api` | `apps/api` |") && row.endsWith("| FAIL |"),
      ),
    );
    assert.ok(
      rows.includes("| `library` | `packages/example` | 1 | 1 | PASS |"),
    );
    assert.ok(rows.includes("| `last` | `packages/last` | 1 | 1 | PASS |"));
    assert.equal(existsSync(join(pack, "manifest.json")), false);
  });
}

test("assembly refuses altered, missing, duplicate, stale and mixed-lane inputs before staging any source file", async (t) => {
  const { consumer, workspace, native } = await produce(t);
  const manifest = join(workspace, "manifest.json"),
    baseline = readFileSync(manifest, "utf8");
  interface FixtureEntry {
    name: string;
    path: string;
    size: number;
    sha256: string;
    execution: { files: number; total: number; passed: number };
  }
  interface Pack {
    stamp: RunStamp;
    role: string;
    entries: FixtureEntry[];
  }
  const first = (p: Pack) => {
    const entry = p.entries[0];
    assert.ok(entry);
    return entry;
  };
  const second = (p: Pack) => {
    const entry = p.entries[1];
    assert.ok(entry);
    return entry;
  };
  for (const change of [
    (p) => {
      p.stamp.attempt++;
    },
    (p) => {
      p.stamp.run++;
    },
    (p) => {
      p.stamp.candidate = oid("b");
    },
    (p) => {
      p.stamp.control = oid("a");
    },
    (p) => {
      p.role = "native";
    },
    (p) => {
      p.entries.pop();
    },
    (p) => {
      second(p).name = first(p).name;
    },
    (p) => {
      first(p).path = "../unowned";
    },
    (p) => {
      first(p).size++;
    },
    (p) => {
      first(p).sha256 = "0".repeat(64);
    },
    (p) => {
      first(p).execution.passed = 0;
    },
  ] satisfies ((pack: Pack) => void)[]) {
    const obj = JSON.parse(baseline) as Pack;
    change(obj);
    file(manifest, encode(obj));
    await assert.rejects(
      assembleCoverage(consumer, workspace, native, nominal),
    );
  }
  file(manifest, baseline);
  file(join(native, "extra.lcov"), "unexpected");
  await assert.rejects(assembleCoverage(consumer, workspace, native, nominal));
  rmSync(join(native, "extra.lcov"));
  rmSync(join(native, "0.lcov"));
  await assert.rejects(assembleCoverage(consumer, workspace, native, nominal));
  assert.equal(
    existsSync(join(consumer, "apps/api/coverage/lcov.info")),
    false,
  );
});
test("source coverage needs real non-empty, successful execution counters (not the reason a workspace was listed)", () => {
  const good = {
    success: true,
    numTotalTests: 3,
    numPassedTests: 2,
    numFailedTests: 0,
    testResults: [{}, {}],
  };
  assert.deepEqual(successfulVitestExecution(good), {
    files: 2,
    total: 3,
    passed: 2,
  });
  for (const patch of [
    { success: false },
    { numFailedTests: 1 },
    { numTotalTests: 0 },
    { numPassedTests: 0 },
    { numPassedTests: 4 },
    { testResults: [] },
    { numTotalTests: 1.5 },
  ]) {
    assert.throws(() => successfulVitestExecution({ ...good, ...patch }));
  }
});
function evidence() {
  const fingerprint = digest(encode(nominal));
  const lane = (offset: number) => ({
    result: "success",
    outputs: {
      stamp: fingerprint,
      identity_id: String(offset),
      identity_digest: "a".repeat(64),
      pack_id: String(offset + 10),
      pack_digest: "b".repeat(64),
      type_id: String(offset + 20),
      type_digest: "c".repeat(64),
      type_content: "d".repeat(64),
      lcov_id: String(offset + 30),
      lcov_digest: "e".repeat(64),
      inventory: "3".repeat(64),
      lcov_content: "5".repeat(64),
    },
  });
  return {
    validate: lane(1),
    "runtime-installation": lane(2),
    "node-compatibility": lane(3),
    coverage: lane(4),
  };
}
test("all four exact-attempt jobs and unique consumed IDs are required even when three lanes look green", () => {
  const receipt = fullReceipt(evidence(), nominal);
  assert.equal(receipt.consumed.workspace.id, 11);
  assert.equal(receipt.identities.node24.id, 3);
  assert.equal(
    completionKey(nominal),
    [9, 1, nominal.candidate, nominal.control].join(":"),
  );
  for (const name of [
    "validate",
    "runtime-installation",
    "node-compatibility",
    "coverage",
  ] as const) {
    for (const result of ["skipped", "failure", "cancelled", ""]) {
      const n = evidence();
      n[name].result = result;
      assert.throws(() => fullReceipt(n, nominal));
    }
    const n = evidence();
    n[name].outputs.stamp = digest(encode({ ...nominal, attempt: 2 }));
    assert.throws(() => fullReceipt(n, nominal));
  }
  for (const field of [
    "inventory",
    "lcov_content",
    "lcov_id",
    "lcov_digest",
  ] as const) {
    const n = evidence();
    n.coverage.outputs[field] = "";
    assert.throws(() => fullReceipt(n, nominal));
  }
  const bad = evidence();
  bad.coverage.outputs.lcov_id = bad.validate.outputs.type_id;
  assert.throws(() => fullReceipt(bad, nominal));
});
test("evidence uses the system Git executable on Linux and Git for Windows", () => {
  assert.equal(evidenceGitExecutable("linux"), "/usr/bin/git");
  assert.equal(
    evidenceGitExecutable("win32"),
    "C:/Program Files/Git/cmd/git.exe",
  );
});

test("an older immutable release S is checked out intact and C identifies itself; applying PR metadata cannot qualify it", async (t) => {
  const root = scratch(t);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-C",
        root,
        "-c",
        "user.name=CI fixture",
        "-c",
        "user.email=ci@example.invalid",
        ...args,
      ],
      { encoding: "utf8" },
    ).trim();
  git("init", "-q");
  file(join(root, "source"), "s");
  git("add", "source");
  git("commit", "-qm", "S");
  const old = git("rev-parse", "HEAD");
  file(join(root, "control"), "c");
  git("add", "control");
  git("commit", "-qm", "C");
  const control = git("rev-parse", "HEAD");
  git("checkout", "-q", "--detach", old);
  const env = {
    CANDIDATE_SHA: old,
    GITHUB_REPOSITORY: "fixture/repo",
    GITHUB_REPOSITORY_ID: "1",
    GITHUB_WORKFLOW_REF: nominal.workflow,
    GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_SHA: control,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_RUN_ID: "9",
    GITHUB_RUN_ATTEMPT: "2",
    RUNNER_TEMP: root,
    GITHUB_OUTPUT: join(root, "outputs"),
  };
  const s = runStamp(root, env);
  assert.equal(s.candidate, old);
  assert.equal(s.control, control);
  assert.deepEqual(s.parents, []);
  assert.equal(git("cat-file", "-t", s.comparisonBase), "tree");
  assert.equal(git("cat-file", "-s", s.comparisonBase), "0");
  assert.equal(s.tree, git("rev-parse", "HEAD^{tree}"));
  assert(!existsSync(join(root, "control")));
  await ciValidation("identity", root, { ...env, VALIDATION_JOB: "primary" });
  const id = JSON.parse(
    readFileSync(join(root, "pr-validation-identity/identity.json"), "utf8"),
  );
  assert.deepEqual(id.stamp, s);
  assert.equal(id.job, "primary");
  await ciValidation("stamp", root, env);
  assert.match(
    readFileSync(env.GITHUB_OUTPUT, "utf8"),
    /^stamp=[0-9a-f]{64}\n$/u,
  );
  assert.throws(() => runStamp(root, { ...env, CANDIDATE_SHA: control }));
  assert.throws(() => runStamp(root, { ...env, GITHUB_RUN_ATTEMPT: "0" }));
  assert.throws(() =>
    runStamp(root, { ...env, GITHUB_EVENT_NAME: "pull_request" }),
  );
  assert.equal(relative(root, env.GITHUB_OUTPUT), "outputs");
});

test("each PR pre-install identity is bound to the actual merge candidate and its ordered Git parents", async (t) => {
  const root = scratch(t),
    fixtureRepo = "fixture/repo";
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-C",
        root,
        "-c",
        "user.name=CI fixture",
        "-c",
        "user.email=ci@example.invalid",
        ...args,
      ],
      { encoding: "utf8" },
    ).trim();
  git("init", "-q", "-b", "main");
  git("commit", "--allow-empty", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  git("switch", "-qc", "feature");
  git("commit", "--allow-empty", "-qm", "head");
  const head = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "feature", "-m", "candidate");
  const candidate = git("rev-parse", "HEAD");
  const repository = { id: 17, full_name: fixtureRepo },
    payload = {
      repository,
      pull_request: {
        number: 8,
        head: { sha: head, repo: repository },
        base: { ref: "main", sha: base },
        merge_commit_sha: candidate,
      },
    };
  const event = join(root, "event.json");
  file(event, encode(payload));
  const env = {
    GITHUB_REPOSITORY: fixtureRepo,
    GITHUB_REPOSITORY_ID: "17",
    GITHUB_REF: "refs/pull/8/merge",
    GITHUB_WORKFLOW_REF:
      fixtureRepo +
      "/.github/workflows/delivery-automation-validation.yml@refs/pull/8/merge",
    GITHUB_WORKFLOW_SHA: candidate,
    GITHUB_SHA: candidate,
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: event,
    GITHUB_RUN_ID: "14",
    GITHUB_RUN_ATTEMPT: "3",
    CANDIDATE_SHA: candidate,
    COMPARISON_BASE: base,
    GITHUB_OUTPUT: join(root, "out"),
  };
  for (const role of ["primary", "runtime", "node24"]) {
    const dir = join(root, "proof-" + role);
    mkdirSync(dir);
    await ciValidation("identity", root, {
      ...env,
      VALIDATION_JOB: role,
      RUNNER_TEMP: dir,
    });
    const rec = JSON.parse(
      readFileSync(join(dir, "pr-validation-identity/identity.json"), "utf8"),
    );
    assert.deepEqual(rec.parents, [base, head]);
    assert.equal(rec.tree, git("rev-parse", "HEAD^{tree}"));
    assert.equal(rec.job, role);
    assert.equal(rec.attempt, 3);
  }
  file(
    event,
    encode({
      ...payload,
      pull_request: {
        ...payload.pull_request,
        head: { sha: base, repo: repository },
        base: { ref: "main", sha: head },
      },
    }),
  );
  assert.throws(() => runStamp(root, { ...env, COMPARISON_BASE: head }));
  assert.throws(() => runStamp(root, { ...env, GITHUB_WORKFLOW_SHA: head }));
});
