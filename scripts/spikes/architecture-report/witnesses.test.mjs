import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { summarize } from "./lib/diagnostics.ts";
import { inspectExports } from "./lib/exports.ts";
import { scan } from "./graph.mjs";
import {
  builtInventory,
  compareText,
  git,
  isTest,
  isTestFixture,
} from "./lib/inventory.ts";
import { localTools } from "./lib/tool-resolution.ts";

const tool = fileURLToPath(new URL(".", import.meta.url));
const comparablePaths = (files) =>
  files.map((file) => file.replaceAll("\\", "/")).sort(compareText);
const write = (root, file, text) => {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
test("isolated resolved graph observes aliases, reexports, literal and computed cases separately", () => {
  const root = mkdtempSync(join(tmpdir(), "nolia-architecture-witness-"));
  const iam = "packages/contexts/iam",
    bridge = "packages/adapters/iam/bridge",
    web = "apps/web";
  const files = {
    [iam + "/src/domain/probe.ts"]:
      'export type A = import("#accounts/port").A;\nexport const f=()=>import("../application/port.js");\nexport const g=(v:string)=>import(v);\nimport "./part.spec.js";\nimport "./missing.js";\nexport type {B} from "./type-b.js";\n',
    [iam + "/src/domain/type-b.ts"]: 'export type {A as B} from "./probe.js";',
    [iam + "/src/domain/part.spec.ts"]:
      'import "./test-missing.js"; export {};',
    [iam + "/src/application/port.ts"]:
      "export type A=string; export const value=1;",
    [bridge + "/src/index.ts"]:
      'export {value} from "@architecture/iam/application";',
    [web + "/src/start.ts"]: 'export {value} from "./facade.js";',
    [web + "/src/facade.ts"]: 'export {value} from "@architecture/iam-bridge";',
    [web + "/src/bad.ts"]:
      'export {value} from "@architecture/iam/not-exported";',
    [iam + "/dist/application/port.js"]: "export const value=1;",
    [bridge + "/dist/index.js"]:
      'export {value} from "@architecture/iam/application";',
  };
  const manifest = (dir, data) =>
    write(
      root,
      dir + "/package.json",
      JSON.stringify({ type: "module", ...data }),
    );
  try {
    manifest(iam, {
      name: "@architecture/iam",
      imports: {
        "#accounts/*": {
          types: "./src/application/*.ts",
          default: "./dist/application/*.js",
        },
      },
      exports: {
        "./application": {
          types: "./src/application/port.ts",
          default: "./dist/application/port.js",
        },
      },
    });
    manifest(bridge, {
      name: "@architecture/iam-bridge",
      exports: { ".": { types: "./src/index.ts", default: "./dist/index.js" } },
    });
    manifest(web, { name: "web" });
    for (const [file, code] of Object.entries(files)) write(root, file, code);
    mkdirSync(join(root, "node_modules/@architecture"), { recursive: true });
    for (const [pkg, dir] of [
      ["iam", iam],
      ["iam-bridge", bridge],
    ])
      symlinkSync(
        join(root, dir),
        join(root, "node_modules/@architecture", pkg),
        "junction",
      );
    const { ts, cli } = localTools(tool),
      common = { root, tool, ts, cli };
    const source = scan({
      ...common,
      view: "source",
      expected: Object.keys(files).filter((f) => f.includes("/src/")),
      entries: [iam, bridge, web].map((p) => p + "/src"),
    });
    const direct = (file, signal) =>
      source.direct.filter((x) => x.from === file && x.signal === signal);
    assert.equal(
      direct(iam + "/src/domain/probe.ts", "iam-domain-outward").length,
      2,
    );
    assert.equal(
      direct(iam + "/src/domain/probe.ts", "production-to-test").length,
      1,
    );
    assert.equal(
      direct(web + "/src/facade.ts", "web-to-business-or-infrastructure")
        .length,
      1,
    );
    assert.ok(
      !source.direct.some(
        (s) => s.from.startsWith(bridge) || s.from === web + "/src/start.ts",
      ),
    );
    assert.deepEqual(source.missing.map((s) => s.specifier).sort(compareText), [
      "./missing.js",
      "./test-missing.js",
      "@architecture/iam/not-exported",
    ]);
    assert.deepEqual(
      source.missing.filter((m) => m.fromTest).map((m) => m.specifier),
      ["./test-missing.js"],
    );
    assert.equal(source.unsupported.length, 1);
    assert.equal(source.unsupported[0].form, "import()/require()");
    assert.deepEqual(source.unrepresented, []);
    const inward = source.direct.filter(
      (x) => x.signal === "iam-domain-outward",
    );
    assert.ok(
      inward.some(
        (x) => x.kind === "type-only" && x.specifier === "#accounts/port",
      ),
    ); // TS-only witness, not emitted JS.
    assert.ok(
      source.cycles.some(
        (c) =>
          c.classification === "type-only" &&
          c.path.includes(iam + "/src/domain/type-b.ts"),
      ),
    );
    assert.ok(
      source.indirect.some(
        (x) =>
          x.viaAnother &&
          x.path.some((p) => p.startsWith(bridge)) &&
          x.path.at(-1).startsWith(iam),
      ),
    );
    const expected = Object.keys(files).filter((f) => f.includes("/dist/"));
    const emitted = scan({
      ...common,
      view: "emitted",
      expected,
      entries: expected,
    });
    assert.deepEqual(emitted.missing, []);
    assert.deepEqual(emitted.cycles, []);
    assert.deepEqual(emitted.emittedOrSourceTestFiles, []);
    assert.deepEqual(emitted.testSupportFixtures, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("export inventory distinguishes literal, missing, disabled and unsupported targets; never executes them", () => {
  const root = mkdtempSync(join(tmpdir(), "nolia-export-witness-"));
  try {
    write(
      root,
      "lib/package.json",
      JSON.stringify({
        exports: {
          ".": { types: "./a.d.ts", default: "./absent.js" },
          "./never": "./a.js",
          "./pattern/*": "./*.js",
          "./off": null,
          "./fallback": ["./a.js"],
        },
      }),
    );
    write(root, "lib/a.js", 'throw new Error("do not load");');
    write(root, "lib/a.d.ts", "export {};");
    const result = inspectExports(root, [{ dir: "lib", name: "witness" }]);
    assert.deepEqual(
      result.map((r) => r.status),
      [
        "present",
        "missing",
        "present",
        "unsupported",
        "disabled",
        "unsupported",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fixture support is an exact filename convention, not a path substring", () => {
  for (const file of [
    "src/user.fixture.ts",
    "dist/user.fixture.js",
    "dist/user.fixture.d.ts",
  ])
    assert.equal(isTestFixture(file), true);
  for (const file of [
    "src/fixture.ts",
    "src/user.fixture-loader.ts",
    "src/fixtures/user.ts",
    "src/user.spec.ts",
  ])
    assert.equal(isTestFixture(file), false);
});

test("the emission witness compares TypeScript and Windows path spellings", () => {
  assert.deepEqual(
    comparablePaths(["C:/repo/src/main.ts"]),
    comparablePaths([String.raw`C:\repo\src\main.ts`]),
  );
});

test("source and real TypeScript emit distinguish an imported spec from fixture support", () => {
  const root = mkdtempSync(join(tmpdir(), "nolia-emission-witness-"));
  const dir = "packages/shared/fixture",
    source = dir + "/src/",
    dist = dir + "/dist/";
  try {
    const { ts, cli } = localTools(tool);
    write(
      root,
      dir + "/package.json",
      JSON.stringify({ name: "fixture", type: "module" }),
    );
    write(
      root,
      source + "main.ts",
      'import "./colocated.spec.js"; import "./administrator.fixture.js";',
    );
    write(root, source + "colocated.spec.ts", "export const sentinel=1;");
    write(
      root,
      source + "administrator.fixture.ts",
      'import "./colocated.spec.js";',
    );
    const opts = {
      module: ts.ModuleKind.NodeNext,
      rootDir: join(root, source),
      outDir: join(root, dist),
      types: [],
      skipLibCheck: true,
    };
    const config = ts.parseJsonConfigFileContent(
      { include: ["src/**/*.ts"], exclude: ["**/*.spec.ts"] },
      ts.sys,
      join(root, dir),
      opts,
    );
    assert.deepEqual(
      comparablePaths(config.fileNames),
      comparablePaths([
        join(root, source, "administrator.fixture.ts"),
        join(root, source, "main.ts"),
      ]),
    );
    const program = ts.createProgram(config.fileNames, config.options);
    assert.deepEqual(ts.getPreEmitDiagnostics(program), []);
    assert.deepEqual(program.emit().diagnostics, []);
    for (const [view, prefix, extension] of [
      ["source", source, ".ts"],
      ["emitted", dist, ".js"],
    ]) {
      const main = prefix + "main" + extension,
        spec = prefix + "colocated.spec" + extension,
        fixture = prefix + "administrator.fixture" + extension;
      const result = scan({
        tool,
        root,
        ts,
        cli,
        view,
        expected: [main, spec, fixture],
        entries: [prefix],
      });
      assert.deepEqual(result.emittedOrSourceTestFiles, [spec, fixture]);
      assert.deepEqual(result.testSupportFixtures, [fixture]);
      // Both production imports are visible; the fixture-to-spec edge is not a production signal.
      assert.deepEqual(
        result.direct
          .toSorted(
            (a, b) =>
              compareText(a.signal, b.signal) ||
              compareText(a.from, b.from) ||
              compareText(a.to, b.to),
          )
          .map(({ signal, from, to }) => [signal, from, to]),
        [
          ["production-to-test", main, fixture],
          ["production-to-test", main, spec],
        ],
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Compile the written sources; compare the source scan to actual NodeNext output.
function scanExample(t, sources) {
  const root = mkdtempSync(join(tmpdir(), "nolia-nodenext-witness-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = "packages/shared/example";
  const src = dir + "/src/";
  const dist = dir + "/dist/";
  write(root, dir + "/package.json", JSON.stringify({ type: "module" }));
  for (const [file, code] of Object.entries(sources)) {
    write(root, src + file, code);
  }
  const expected = Object.keys(sources).map((file) => src + file);
  const { ts, cli } = localTools(tool);
  const program = ts.createProgram(
    expected.map((file) => join(root, file)),
    {
      module: ts.ModuleKind.NodeNext,
      rootDir: join(root, src),
      outDir: join(root, dist),
      declaration: true,
      strict: true,
      verbatimModuleSyntax: true,
      types: [],
      skipLibCheck: true,
    },
  );
  assert.deepEqual(ts.getPreEmitDiagnostics(program), []);
  const emission = program.emit();
  assert.equal(emission.emitSkipped, false);
  assert.deepEqual(emission.diagnostics, []);
  const built = builtInventory(root, [{ dir }]);
  const common = { tool, root, ts, cli };
  return {
    src,
    dist,
    built,
    source: scan({ ...common, view: "source", entries: [src], expected }),
    emitted: scan({
      ...common,
      view: "emitted",
      entries: [dist],
      expected: built.files,
    }),
  };
}

const cycle = (prefix, ext, a, b, kind) => ({
  path: [a, b, a].map((name) => prefix + name + ext),
  kinds: [kind, kind],
  classification: kind,
});

test("a used default binding and named type preserve a value cycle; whole type imports erase", (t) => {
  const mixed = (peer) =>
    `import peer, { type Marker as Other } from "./${peer}.js";
     export interface Marker { value: number }
     export default function step(mark: Other): number {
       return mark.value > 0 ? peer({value: mark.value - 1}) : 0;
     }`;
  const erased = (peer) =>
    `import type { Marker as Other } from "./${peer}.js";
     export interface Marker { next?: Other }`;
  const { src, dist, source, emitted } = scanExample(t, {
    "left.ts": mixed("right"),
    "right.ts": mixed("left"),
    "first.ts": erased("second"),
    "second.ts": erased("first"),
  });
  assert.deepEqual(
    source.cycles.toSorted((a, b) => compareText(a.path[0], b.path[0])),
    [
      cycle(src, ".ts", "first", "second", "type-only"),
      cycle(src, ".ts", "left", "right", "value"),
    ],
  );
  assert.deepEqual(emitted.cycles, [
    cycle(dist, ".js", "left", "right", "value"),
  ]);
});

for (const form of ["import", "export"]) {
  test(`verbatim ${form} preserves evaluation for inline named types but erases whole type clauses`, (t) => {
    const peer = (name, erased) => {
      const clause = erased
        ? "type { Marker as Peer }"
        : "{ type Marker as Peer }";
      const field = form === "import" ? "next?: Peer" : "value: number";
      return `${form} ${clause} from "./${name}.js";
        export interface Marker { ${field} }`;
    };
    const { src, dist, source, emitted } = scanExample(t, {
      "left.ts": peer("right", false),
      "right.ts": peer("left", false),
      "first.ts": peer("second", true),
      "second.ts": peer("first", true),
    });
    assert.equal(emitted.matchedLiterals, 2);
    assert.deepEqual(emitted.cycles, [
      cycle(dist, ".js", "left", "right", "value"),
    ]);
    assert.deepEqual(
      source.cycles.toSorted((a, b) => compareText(a.path[0], b.path[0])),
      [
        cycle(src, ".ts", "first", "second", "type-only"),
        cycle(src, ".ts", "left", "right", "value"),
      ],
    );
  });
}

test("source and actual NodeNext output report computed imports in both module formats", (t) => {
  const { src, dist, built, source, emitted } = scanExample(t, {
    "main.ts": 'import "./alpha.mjs"; import "./beta.cjs";',
    "alpha.mts": "export const load = (key: string) => import(key);",
    "beta.cts": "const load = (key: string) => import(key); export = load;",
  });
  assert.deepEqual(
    built.files,
    ["alpha.mjs", "beta.cjs", "main.js"].map((file) => dist + file),
  );
  assert.equal(built.roots[0].declarations, 3);
  for (const [report, files] of [
    [source, [src + "alpha.mts", src + "beta.cts"]],
    [emitted, [dist + "alpha.mjs", dist + "beta.cjs"]],
  ]) {
    assert.equal(report.expectedFiles, 3);
    assert.deepEqual(report.missing, []);
    assert.deepEqual(report.unrepresented, []);
    assert.deepEqual(
      report.unsupported.map(({ file }) => file).sort(compareText),
      files,
    );
  }
});

test("system Git can read the checkout with no inherited command search path", (t) => {
  const original = process.env.PATH;
  t.after(() => {
    if (original === undefined) delete process.env.PATH;
    else process.env.PATH = original;
  });
  process.env.PATH = "";
  assert.equal(git(tool, "rev-parse", "--is-inside-work-tree").trim(), "true");
});

test("paths use UTF-16 order, including case, equal entries and non-ASCII names", () => {
  assert.deepEqual(
    ["a", "\uE000", "Z", "a", "😀", "a,1", "a-1"].toSorted(compareText),
    ["Z", "a", "a", "a,1", "a-1", "😀", "\uE000"],
  );
});

test("test directories and exact test/spec filenames are separate conventions", () => {
  for (const file of [
    "test/a.js",
    "src/tests/a.ts",
    "src/__tests__/a.mjs",
    "a.spec.tsx",
    "a.test.cjs",
    "a.fixture.d.ts",
  ])
    assert.equal(isTest(file), true, file);
  for (const file of [
    "contest/a.js",
    "src/tests-old/a.ts",
    "a.spec.ts.snap",
    "a.test-helper.ts",
  ])
    assert.equal(isTest(file), false, file);
});

test("cycles rotate to the smallest name and preserve value, type and mixed parallel edges", () => {
  const upper = "apps/web/src/Z.ts",
    lower = "apps/web/src/a.ts";
  const edge = (from, to, typeOnly) => ({
    module: to,
    resolved: to,
    typeOnly,
    dependencyTypes: [],
    circular: true,
    cycle: [from, to].map((name) => ({ name })),
  });
  for (const [upperKinds, lowerKind, expected, classification] of [
    [[false], false, ["value", "value"], "value"],
    [[true], true, ["type-only", "type-only"], "type-only"],
    [
      [false, true],
      false,
      ["mixed-or-unknown", "value"],
      "mixed-or-declaration",
    ],
  ]) {
    const modules = [
      { source: lower, dependencies: [edge(lower, upper, lowerKind)] },
      {
        source: upper,
        dependencies: upperKinds.map((kind) => edge(upper, lower, kind)),
      },
    ];
    assert.deepEqual(summarize({ modules }, [lower, upper], []).cycles, [
      { path: [upper, lower, upper], kinds: expected, classification },
    ]);
  }
});
