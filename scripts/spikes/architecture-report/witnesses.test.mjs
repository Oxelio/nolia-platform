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
import { inspectExports } from "./exports.mjs";
import { scan } from "./graph.mjs";
import { localTools } from "./isolated.mjs";

const tool = fileURLToPath(new URL(".", import.meta.url));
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
    assert.deepEqual(source.missing.map((s) => s.specifier).sort(), [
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

test("TypeScript really emits an excluded spec when imported by a production library", () => {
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
    write(root, source + "main.ts", 'import "./colocated.spec.js"; export {};');
    write(root, source + "colocated.spec.ts", "export const sentinel=1;");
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
    assert.deepEqual(config.fileNames, [join(root, source + "main.ts")]);
    const program = ts.createProgram(config.fileNames, config.options);
    assert.deepEqual(ts.getPreEmitDiagnostics(program), []);
    assert.deepEqual(program.emit().diagnostics, []);
    const expected = [dist + "main.js", dist + "colocated.spec.js"];
    const result = scan({
      tool,
      root,
      ts,
      cli,
      view: "emitted",
      expected,
      entries: [dist],
    });
    assert.deepEqual(result.emittedOrSourceTestFiles, [
      dist + "colocated.spec.js",
    ]);
    assert.equal(
      result.direct.filter((s) => s.signal === "production-to-test").length,
      1,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
