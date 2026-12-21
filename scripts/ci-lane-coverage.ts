import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import {
  digest,
  encode,
  natural,
  record,
  type RunStamp,
} from "./ci-run-stamp.ts";
import type { CommandRunner } from "./run-workspace-tests.ts";

type Role = "workspace" | "native";
interface Counters {
  files: number;
  total: number;
  passed: number;
}
interface Entry {
  name: string;
  path: string;
  size: number;
  sha256: string;
  execution: Counters | null;
}
type WorkspaceContract = Pick<
  typeof import("./run-workspace-tests.ts"),
  "execute" | "testWorkspaces" | "runWorkspaceTests"
>;
type IntegrationContract = Pick<
  typeof import("./run-integration-tests.ts"),
  "runIntegrationTests"
>;
type MergeContract = Pick<
  typeof import("./merge-coverage.ts"),
  "CI_SOURCES" | "mergeCoverage"
>;
export async function sourceContracts(root: string) {
  const script = (name: string) =>
    pathToFileURL(resolve(root, "scripts", name + ".ts")).href;
  const [runner, integration, merger] = await Promise.all([
    import(script("run-workspace-tests")) as Promise<WorkspaceContract>,
    import(script("run-integration-tests")) as Promise<IntegrationContract>,
    import(script("merge-coverage")) as Promise<MergeContract>,
  ]);
  assert(
    typeof runner.execute === "function" &&
      typeof runner.testWorkspaces === "function" &&
      typeof runner.runWorkspaceTests === "function" &&
      typeof integration.runIntegrationTests === "function" &&
      typeof merger.mergeCoverage === "function",
    "Unsupported source validation contract",
  );
  assert(
    Array.isArray(merger.CI_SOURCES) &&
      merger.CI_SOURCES.length > 0 &&
      merger.CI_SOURCES.every((s) => typeof s === "string"),
    "Missing native input contract",
  );
  return { runner, integration, merger };
}
type Contracts = Awaited<ReturnType<typeof sourceContracts>>;
function inside(root: string, child: string) {
  const part = relative(root, child);
  assert(
    part && !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep),
    "Coverage path escapes root",
  );
}
function readLocal(root: string, name: string) {
  const file = resolve(root, name);
  inside(root, file);
  assert.equal(
    realpathSync(file),
    resolve(realpathSync(root), name),
    "Unexpected link in coverage path",
  );
  return readFileSync(file);
}
function inventory(root: string, contracts: Contracts) {
  const seenPaths = new Set<string>(),
    seenNames = new Set<string>();
  const entries = contracts.runner
    .testWorkspaces(root)
    .map(({ path, name }) => {
      const normalized = path.split(sep).join("/");
      assert(
        !isAbsolute(path) &&
          !normalized
            .split("/")
            .some((part) => !part || part === "." || part === ".."),
        "Invalid workspace path",
      );
      assert(
        !seenPaths.has(normalized) && !seenNames.has(name),
        "Duplicate workspace identity",
      );
      seenPaths.add(normalized);
      seenNames.add(name);
      assert.equal(
        record(JSON.parse(readLocal(root, path + "/package.json").toString()))
          .name,
        name,
        "Manifest identity mismatch",
      );
      return { name, path: normalized + "/coverage/lcov.info" };
    });
  assert(entries.length, "Empty source workspace inventory");
  return entries;
}
export function successfulVitestExecution(data: unknown): Counters {
  const r = record(data),
    total = r.numTotalTests,
    passed = r.numPassedTests,
    files = r.testResults;
  assert(
    r.success === true &&
      natural(total) &&
      natural(passed) &&
      passed <= total &&
      r.numFailedTests === 0 &&
      Array.isArray(files) &&
      files.length > 0,
    "No successful nonempty Vitest execution",
  );
  return { files: files.length, total, passed };
}
const native = { name: "node26-tooling", path: "coverage/scripts/lcov.info" };
function capture(
  root: string,
  dir: string,
  index: number,
  item: { name: string; path: string },
  execution: Counters | null,
): Entry {
  const bytes = readLocal(root, item.path);
  assert(bytes.length > 0, "Empty coverage report");
  writeFileSync(join(dir, index + ".lcov"), bytes, { flag: "wx" });
  return { ...item, size: bytes.length, sha256: digest(bytes), execution };
}
function writeManifest(
  dir: string,
  role: Role,
  stamp: RunStamp,
  entries: Entry[],
) {
  writeFileSync(join(dir, "manifest.json"), encode({ role, stamp, entries }), {
    flag: "wx",
  });
}
export async function workspaceCoverage(
  root: string,
  dir: string,
  stamp: RunStamp,
  env: NodeJS.ProcessEnv,
  contracts?: Contracts,
) {
  const manifest = record(
    JSON.parse(readLocal(root, "package.json").toString()),
  );
  assert.equal(
    record(manifest.scripts)["ci:test:integration"],
    "node scripts/run-integration-tests.ts",
    "Unsupported source integration command",
  );
  const { runner, integration, ...rest } = await (contracts ??
    sourceContracts(root));
  const items = inventory(root, { runner, integration, ...rest }),
    captured: Entry[] = [];
  const attempts = items.entries();
  mkdirSync(dir);
  const observe: CommandRunner = (cmd, args, options) => {
    const attempt = attempts.next();
    assert(!attempt.done, "Unexpected workspace invocation");
    const [index, item] = attempt.value;
    assert.equal(
      resolve(options.cwd, "coverage/lcov.info"),
      resolve(root, item.path),
    );
    const expected = args.filter((arg) => arg.startsWith("--outputFile.json="));
    assert(
      cmd === "pnpm" &&
        args[0] === "run" &&
        args[1] === "test:coverage" &&
        expected.length === 1 &&
        expected[0],
      "Unexpected workspace command",
    );
    const result = runner.execute(cmd, args, options);
    if (result !== 0) {
      return result;
    }
    try {
      const counters = successfulVitestExecution(
        JSON.parse(
          readFileSync(expected[0].slice("--outputFile.json=".length), "utf8"),
        ),
      );
      captured.push(capture(root, dir, index, item, counters));
      return 0;
    } catch {
      // Let the source runner label this workspace FAIL and finish its summary.
      console.error(`Missing or invalid coverage evidence for ${item.name}`);
      return 1;
    }
  };
  const result = integration.runIntegrationTests({
    root,
    env,
    test: (opts) => runner.runWorkspaceTests({ ...opts, run: observe }),
  });
  assert.equal(result, 0, "Integration or cleanup failed");
  assert.equal(
    captured.length,
    items.length,
    "Missing workspace execution receipts",
  );
  writeManifest(dir, "workspace", stamp, captured);
}
export async function nativeCoverage(
  root: string,
  dir: string,
  stamp: RunStamp,
) {
  const { merger } = await sourceContracts(root);
  const bytes = readLocal(root, native.path);
  merger.mergeCoverage(
    [
      {
        path: native.path,
        sourceRoot: ".",
        expectedSources: merger.CI_SOURCES,
        content: bytes.toString(),
      },
    ],
    root,
  );
  mkdirSync(dir);
  writeManifest(dir, "native", stamp, [capture(root, dir, 0, native, null)]);
}
function readPack(
  dir: string,
  role: Role,
  stamp: RunStamp,
  items: { name: string; path: string }[],
) {
  const manifest = record(
    JSON.parse(readLocal(dir, "manifest.json").toString()),
  );
  assert.deepEqual(
    manifest.stamp,
    stamp,
    "Different run, source, workflow or attempt in coverage pack",
  );
  assert.equal(manifest.role, role, "Wrong producer role");
  assert(
    Array.isArray(manifest.entries) && manifest.entries.length === items.length,
    "Coverage inventory mismatch",
  );
  const entries: unknown[] = manifest.entries;
  const filenames = ["manifest.json", ...items.map((_, i) => i + ".lcov")];
  assert.deepEqual(
    new Set(readdirSync(dir)),
    new Set(filenames),
    "Unexpected or missing coverage file",
  );
  return items.map((item, index) => {
    const r = record(entries[index]);
    assert(
      r.name === item.name && r.path === item.path,
      "Unexpected or duplicate workspace identity",
    );
    if (role === "workspace") {
      const c = record(r.execution);
      assert(
        natural(c.files) &&
          natural(c.total) &&
          natural(c.passed) &&
          c.passed <= c.total,
        "Invalid workspace pass counters",
      );
    } else {
      assert.equal(r.execution, null);
    }
    const bytes = readLocal(dir, index + ".lcov");
    assert(
      natural(r.size) && bytes.length === r.size && digest(bytes) === r.sha256,
      "Corrupt coverage",
    );
    return { ...item, bytes };
  });
}
export async function assembleCoverage(
  root: string,
  workspaceDir: string,
  nativeDir: string,
  stamp: RunStamp,
) {
  const contracts = await sourceContracts(root),
    items = inventory(root, contracts);
  const workspaces = readPack(workspaceDir, "workspace", stamp, items);
  const runtime = readPack(nativeDir, "native", stamp, [native]);
  const reports = [
    ...workspaces.map((i) => ({ path: i.path, content: i.bytes.toString() })),
    ...runtime.map((i) => ({
      path: i.path,
      content: i.bytes.toString(),
      sourceRoot: ".",
      expectedSources: contracts.merger.CI_SOURCES,
    })),
  ];
  const checked = contracts.merger.mergeCoverage(reports, root);
  for (const match of checked.matchAll(/^SF:(.+)$/gmu)) {
    const name = match[1];
    assert(name);
    inside(realpathSync(root), realpathSync(resolve(root, name.trim())));
  }
  for (const entry of [...workspaces, ...runtime]) {
    const target = resolve(root, entry.path);
    inside(root, target);
    mkdirSync(dirname(target), { recursive: true });
    assert.equal(
      realpathSync(dirname(target)),
      dirname(target),
      "Unexpected link in coverage output path",
    );
    writeFileSync(target, entry.bytes, { flag: "wx" });
  }
  execFileSync(process.execPath, [join(root, "scripts/merge-coverage.ts")], {
    cwd: root,
    stdio: "inherit",
  });
  const bytes = readLocal(root, "coverage/lcov.info");
  assert(
    bytes.equals(Buffer.from(checked)),
    "Distributed and source serial LCOV bytes differ",
  );
  return {
    workspaceCount: items.length,
    inventory: digest(
      encode([
        digest(readLocal(workspaceDir, "manifest.json")),
        digest(readLocal(nativeDir, "manifest.json")),
      ]),
    ),
    lcov: digest(bytes),
  };
}
