import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

import { inspectExports } from "./lib/exports.ts";
import { builtInventory, git, workspaces } from "./lib/inventory.ts";
import { references } from "./lib/references.ts";
import { localTools } from "./lib/tool-resolution.ts";

const require = createRequire(import.meta.url);
const {
  install,
}: {
  install: (tool: string, offline: boolean) => unknown;
} = require("./isolated.mjs");
interface ResolutionConfig {
  options: {
    enhancedResolveOptions: { conditionNames: string[] };
    tsPreCompilationDeps?: string;
    exclude?: string;
    doNotFollow: { path: string };
  };
}
const rootRequire = createRequire(
  new URL("../../../package.json", import.meta.url),
);
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "nolia-report-unit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, value = "") => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  };
  const manifest = (dir: string, data: unknown) =>
    write(dir + "/package.json", JSON.stringify(data));
  return { root, write, manifest };
}

test("tracked product sources and observed JS/declaration bytes define distinct inventories", (t) => {
  const { root, write, manifest } = fixture(t);
  const app = "apps/web",
    lib = "packages/shared/example",
    tooling = "packages/tooling/tool";
  git(root, "init", "-q");
  for (const [dir, name] of [
    [app, "web"],
    [lib, "@n/example"],
    [tooling, "tool"],
  ] as const) {
    manifest(dir, { name });
    write(dir + "/src/entry.ts");
  }
  write(lib + "/src/readme.md");
  git(root, "add", "apps", "packages");
  write(lib + "/src/untracked.ts");
  const packages = workspaces(root);
  assert.deepEqual(packages, [
    { dir: app, name: "web", library: false, sources: [app + "/src/entry.ts"] },
    {
      dir: lib,
      name: "@n/example",
      library: true,
      sources: [lib + "/src/entry.ts"],
    },
  ]);
  const libs = packages.filter((p) => p.library);
  assert.throws(() => builtInventory(root, []), /No library manifests/);
  write(lib + "/dist/entry.js", "export {};");
  assert.throws(
    () => builtInventory(root, libs),
    /Missing built JS\/declarations/,
  );
  write(lib + "/dist/entry.d.ts", "export {};");
  write(lib + "/dist/sub/extra.js");
  const before = builtInventory(root, libs);
  assert.deepEqual(before.files, [
    lib + "/dist/entry.js",
    lib + "/dist/sub/extra.js",
  ]);
  assert.deepEqual(
    before.roots.map(({ dir, js, declarations }) => ({
      dir,
      js,
      declarations,
    })),
    [{ dir: lib, js: 2, declarations: 1 }],
  );
  assert.deepEqual(builtInventory(root, libs), before);
  write(lib + "/dist/entry.d.ts", "export type T=string;");
  const after = builtInventory(root, libs);
  const [beforeRoot] = before.roots,
    [afterRoot] = after.roots;
  assert.ok(beforeRoot && afterRoot);
  assert.notEqual(afterRoot.sha256, beforeRoot.sha256);

  manifest("apps/empty", { name: "empty" });
  git(root, "add", "apps/empty");
  assert.throws(
    () => workspaces(root),
    /Empty tracked source root: apps\/empty/,
  );
  write("apps/empty/src/index.js");
  manifest("packages/unknown", { name: "unknown" });
  git(root, "add", "apps", "packages");
  assert.throws(() => workspaces(root), /Unclassified product manifest/);
});

test("NodeNext JavaScript and declaration bytes each contribute to the inventory digest", (t) => {
  const { root, write } = fixture(t);
  const dir = "packages/shared/example";
  const path = (ext: string) => dir + "/dist/entry." + ext;
  const extensions = ["cjs", "mjs", "d.cts", "d.mts"];
  for (const ext of extensions) {
    write(path(ext), ext);
  }

  const inspect = () => builtInventory(root, [{ dir }]);
  const before = inspect();
  assert.deepEqual(before.files, [path("cjs"), path("mjs")]);
  assert.equal(before.roots[0]?.js, 2);
  assert.equal(before.roots[0]?.declarations, 2);
  for (const ext of extensions) {
    write(path(ext), ext + " changed");
    assert.notEqual(inspect().roots[0]?.sha256, before.roots[0]?.sha256, ext);
    write(path(ext), ext);
  }
  assert.deepEqual(inspect(), before);
});

test("export evidence distinguishes missing, unsupported and non-file targets without executing package code", (t) => {
  const { root, write, manifest } = fixture(t);
  write("lib/entry.js", 'throw new Error("not to be executed");');
  write("outside/other.js");
  symlinkSync(join(root, "outside"), join(root, "lib", "linked"), "junction");
  manifest("lib", {
    exports: {
      ".": { types: "./missing.d.ts", default: "./entry.js" },
      "./off": null,
      "./dir": "./linked",
      "./directory": "./sub",
      "./junction": "./linked/other.js",
      "./invalid": "./entry.js/child",
      "./wild/*": "./entry.js",
      "./escape": "../outside/other.js",
      "./nested": "./sub/../entry.js",
      "./url": "./a%2fb.js",
      "./array": ["./entry.js"],
      "./empty": {},
      "./number": 42,
    },
  });
  mkdirSync(join(root, "lib", "sub"));
  manifest("no-exports", {});
  const absent = { dir: "no-exports", name: "none" };
  const libs = [{ dir: "lib", name: "library" }, absent];
  const result = inspectExports(root, libs);
  assert.deepEqual(
    result.map(({ route, status }) => [route.join(":"), status]),
    [
      [".:types", "missing"],
      [".:default", "present"],
      ["./off", "disabled"],
      ["./dir", "unsupported"],
      ["./directory", "not-file"],
      ["./junction", "unsupported"],
      ["./invalid", "missing"],
      ["./wild/*", "unsupported"],
      ["./escape", "unsupported"],
      ["./nested", "unsupported"],
      ["./url", "unsupported"],
      ["./array", "unsupported"],
      ["./empty", "unsupported"],
      ["./number", "unsupported"],
      ["", "unsupported"],
    ],
  );
  assert.throws(
    () => inspectExports(root, [absent]),
    /No positive literal export target evidence/,
  );
});

test("actual TypeScript syntax records literal, erased and computed references with their source lines", (t) => {
  const { root, write } = fixture(t);
  const ts: typeof import("typescript") = rootRequire("typescript");
  write(
    "entry.ts",
    [
      'import type { Port } from "./types";',
      'export * from "./impl";',
      'export type T = import("./shape").T;',
      'import legacy = require("legacy");',
      "const read = () => import(`literal`);",
      'const value = require("fs");',
      "const unknown = (key: string) => import(key);",
      'export type { Port } from "./types";',
      'import value, { type Tag } from "./mixed";',
      'import defer * as deferred from "./deferred";',
      'import "./side-effect";',
      "export const noop = () => 1;",
    ].join("\n"),
  );
  assert.deepEqual(
    references(ts, root, ["entry.ts"]).map(
      ({ line, form, erased, specifier, unsupported }) => [
        line,
        form,
        erased,
        specifier ?? unsupported,
      ],
    ),
    [
      [1, "import/export", true, "./types"],
      [2, "import/export", false, "./impl"],
      [3, "import type", true, "./shape"],
      [4, "import = require()", false, "legacy"],
      [5, "import()/require()", false, "literal"],
      [6, "import()/require()", false, "fs"],
      [7, "import()/require()", false, "computed or nonliteral specifier"],
      [8, "import/export", true, "./types"],
      [9, "import/export", false, "./mixed"],
      [10, "import/export", false, "./deferred"],
      [11, "import/export", false, "./side-effect"],
    ],
  );
  write("broken.ts", "import {");
  assert.throws(
    () => references(ts, root, ["broken.ts"]),
    /Cannot inventory import expressions: broken\.ts/,
  );
});

test("only top-level executable forms retain evaluation after named type bindings are removed", (t) => {
  const { root, write } = fixture(t);
  const ts: typeof import("typescript") = rootRequire("typescript");
  write(
    "entry.ts",
    [
      'import { type Name } from "./inline-import.js";',
      'export { type Name } from "./inline-export.js";',
      'import type { Name } from "./erased-import.js";',
      'export type { Name } from "./erased-export.js";',
      'export { Name, type Shape } from "./mixed.js";',
      'declare module "ambient" { export { type Name } from "types"; }',
    ].join("\n"),
  );
  write("entry.d.ts", 'export { type Name } from "./declaration.js";');
  const actual = references(ts, root, ["entry.ts", "entry.d.ts"]);
  assert.deepEqual(
    actual.filter((ref) => ref.retainsEvaluation).map((ref) => ref.specifier),
    ["./inline-import.js", "./inline-export.js"],
  );
  assert.deepEqual(
    actual.filter((ref) => ref.erased).map((ref) => ref.specifier),
    ["./erased-import.js", "./erased-export.js"],
  );
});

test("source resolution can see declarations; emitted roots exclude them and neither view follows node_modules", () => {
  const { options: source }: ResolutionConfig = require("./source.cjs"),
    { options: emitted }: ResolutionConfig = require("./emitted.cjs");
  assert.ok(emitted.exclude);
  assert.ok(source.enhancedResolveOptions.conditionNames.includes("types"));
  assert.equal(source.tsPreCompilationDeps, "specify");
  assert.ok(!emitted.enhancedResolveOptions.conditionNames.includes("types"));
  for (const name of ["index.d.ts", "index.d.cts", "index.d.mts"]) {
    assert.match(name, new RegExp(emitted.exclude));
  }
  assert.doesNotMatch("index.js", new RegExp(emitted.exclude));
  for (const options of [source, emitted]) {
    const pattern = new RegExp(options.doNotFollow.path);
    assert.match("packages/shared/x/node_modules/lib/index.js", pattern);
    assert.doesNotMatch("src/not-node_modules/index.ts", pattern);
  }
});

test("local tool selection rejects version drift and a second TypeScript without starting the analyzer", (t) => {
  const { root, write, manifest } = fixture(t);
  const base = "node_modules",
    dc = base + "/dependency-cruiser",
    ts = base + "/typescript";
  manifest(".", {
    dependencies: { "dependency-cruiser": "1.0.0", typescript: "2.0.0" },
  });
  manifest(dc, { version: "1.0.0", bin: { depcruise: "bin/cli.cjs" } });
  write(dc + "/bin/cli.cjs", 'throw new Error("must not execute the CLI");');
  manifest(ts, { version: "2.0.0", main: "index.cjs" });
  write(ts + "/index.cjs", 'module.exports = {version:"2.0.0"};');
  const actual = localTools(root);
  assert.equal(actual.ts.version, "2.0.0");
  assert.equal(actual.cli, realpathSync(join(root, dc, "bin", "cli.cjs")));
  manifest(ts, { version: "3.0.0", main: "index.cjs" });
  assert.throws(
    () => localTools(root),
    /Unexpected tool installation: typescript/,
  );
  manifest(ts, { version: "2.0.0", main: "index.cjs" });
  manifest(dc + "/node_modules/typescript", {
    version: "2.0.0",
    main: "index.cjs",
  });
  write(
    dc + "/node_modules/typescript/index.cjs",
    'throw new Error("must not load a second compiler");',
  );
  // Node's module resolution cache is keyed by importer; give the changed layout a new CLI path.
  manifest(dc, { version: "1.0.0", bin: { depcruise: "nested/bin/cli.cjs" } });
  write(dc + "/nested/bin/cli.cjs");
  assert.throws(() => localTools(root), /did not resolve isolated TypeScript/);
});

test("a missing lock or non-native manager stops before an install can be attempted", (t) => {
  const { root, write, manifest } = fixture(t);
  manifest(".", { packageManager: "pnpm@12.21.0" });
  assert.throws(() => install(root, true), { code: "ENOENT" });
  write("pnpm-lock.yaml", "fixture lock");
  const name = process.platform === "win32" ? "pnpm.exe" : "pnpm";
  write("shims/" + name, "not a native binary");
  const old = process.env.PATH;
  try {
    process.env.PATH = join(root, "shims");
    assert.throws(() => install(root, true), /Preprovision the native pnpm/);
  } finally {
    if (old === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = old;
    }
  }
});
