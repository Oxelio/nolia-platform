import assert from "node:assert/strict";
import { test } from "node:test";
import { summarize } from "../diagnostics.mjs";

const edge = (resolved, module = resolved, options = {}) => ({
  resolved,
  module,
  dependencyTypes: [],
  ...options,
});
const graph = (rows, refs = [], expected = Object.keys(rows)) =>
  summarize(
    {
      modules: Object.entries(rows).map(([source, dependencies]) => ({
        source,
        dependencies,
      })),
    },
    expected,
    refs,
  );
const domain = "packages/contexts/iam/src/domain/user.ts";
const core = "packages/contexts/iam/src/application/port.ts";
const adapter = "packages/adapters/iam/store/src/index.ts";
const web = "apps/web/src/app.ts";
const api = "apps/api/src/features/account.ts";
const foundation = "packages/shared/foundation/src/id.ts";
const spec = "apps/web/src/app.spec.ts";
const fixture = "apps/web/src/account.fixture.ts";

test("empty or incomplete inputs cannot look like a clean graph", () => {
  for (const [rows, expected] of [
    [{}, []],
    [{ [web]: [] }, [web]],
    [{ [web]: [edge(core)] }, []],
  ])
    assert.throws(
      () => graph(rows, [], expected),
      /no positive dependency evidence/,
    );
  assert.throws(() => graph({ [web]: [edge(core)] }, [], [core]), {
    message: "Expected inputs absent from graph: " + core,
  });
});

test("signals report actual boundary crossings, not tests, external modules or public adapters' contracts", () => {
  const localAdapter = "apps/api/src/adapters/store.ts";
  const runtime = "packages/shared/node-runtime/src/runtime.ts";
  const otherDomain = "packages/contexts/iam/src/domain/value.ts";
  const rows = {
    [domain]: [edge(core), edge(otherDomain), edge("node:fs")],
    [web]: [edge(runtime), edge(spec), edge(fixture)],
    [foundation]: [edge(web)],
    [adapter]: [
      edge(web),
      edge(core, "../../private"),
      edge(core, "@architecture/iam/src/application/port"),
      edge(core, "@architecture/iam/application"),
    ],
    [api]: [edge(localAdapter), edge(adapter)],
    [spec]: [
      edge(core),
      edge("missing", "#test/missing", { couldNotResolve: true }),
    ],
    [fixture]: [edge(spec)],
    [core]: [edge("unresolved", "./missing.js", { couldNotResolve: true })],
    "node_modules/external/index.js": [edge(core)],
  };
  const result = graph(rows);
  assert.deepEqual(
    result.direct.map(({ signal, from, specifier }) => [
      signal,
      from,
      specifier,
    ]),
    [
      ["iam-domain-outward", domain, core],
      ["web-to-business-or-infrastructure", web, runtime],
      ["production-to-test", web, spec],
      ["production-to-test", web, fixture],
      ["foundation-outward", foundation, web],
      ["adapter-to-app", adapter, web],
      ["adapter-to-private-core", adapter, "../../private"],
      [
        "adapter-to-private-core",
        adapter,
        "@architecture/iam/src/application/port",
      ],
      ["transport-to-adapter", api, localAdapter],
      ["transport-to-adapter", api, adapter],
    ],
  );
  assert.deepEqual(result.emittedOrSourceTestFiles, [spec, fixture]);
  assert.deepEqual(result.testSupportFixtures, [fixture]);
  assert.deepEqual(
    result.missing.map(({ specifier, fromTest }) => [specifier, fromTest]),
    [
      ["#test/missing", true],
      ["./missing.js", false],
    ],
  );
});

test("parallel syntax observations only erase an edge when all uses are type-only", () => {
  const ref = (specifier, erased) => ({ file: domain, specifier, erased });
  const computed = { file: domain, line: 12, unsupported: "computed" };
  const absent = ref("./not-in-graph", false);
  const rows = {
    [domain]: [
      edge(core, "#type"),
      edge(core, "#both"),
      edge(core, "#pre", { preCompilationOnly: true }),
      edge(core, "#tag", { dependencyTypes: ["type-only"] }),
      edge("fs"),
    ],
    [core]: [],
  };
  const result = graph(rows, [
    ref("#type", true),
    ref("#type", true),
    ref("#both", true),
    ref("#both", false),
    ref("node:fs", false),
    computed,
    absent,
  ]);
  assert.equal(result.matchedLiterals, 5);
  assert.deepEqual(result.unrepresented, [absent]);
  assert.deepEqual(result.unsupported, [computed]);
  assert.deepEqual(
    result.direct.map(({ specifier, kind }) => [specifier, kind]),
    [
      ["#type", "type-only"],
      ["#both", "value"],
      ["#pre", "declaration-or-precompilation"],
      ["#tag", "type-only"],
    ],
  );
});

test("representative paths prefer another workspace, then the shorter concrete witness", () => {
  const page = (name) => "apps/web/src/" + name + ".ts";
  const bridge = (name) => "packages/adapters/iam/store/src/" + name + ".ts";
  const longer = bridge("longer"),
    middle = bridge("middle"),
    shorter = bridge("shorter");
  const rows = {
    [page("internal")]: [edge(page("forward"))],
    [page("forward")]: [edge(core)],
    [page("via-long")]: [edge(longer)],
    [longer]: [edge(middle)],
    [middle]: [edge(core)],
    [page("via-short")]: [edge(shorter)],
    [shorter]: [edge(core, "#port", { typeOnly: true })],
    [page("tie")]: [edge(shorter)],
    [page("test-only")]: [edge(spec)],
    [spec]: [edge(core)],
    [domain]: [edge("packages/contexts/iam/src/shared.ts")],
    "packages/contexts/iam/src/shared.ts": [edge(core)],
    [core]: [],
  };
  const { indirect } = graph(rows);
  assert.deepEqual(
    indirect.find((p) => p.scope === "apps/web -> packages/contexts/iam"),
    {
      scope: "apps/web -> packages/contexts/iam",
      viaAnother: true,
      path: [page("via-short"), shorter, core],
      kinds: ["value", "type-only"],
    },
  );
  assert.ok(
    indirect.some((p) => p.path[0] === domain && p.path.at(-1) === core),
  );
  assert.ok(indirect.every((p) => !p.path.includes(spec)));
});

test("incomplete or external cycles are not proof of a product value cycle", () => {
  const declaration = "packages/contexts/iam/dist/port.d.ts";
  const circular = (...names) => ({
    circular: true,
    cycle: names.map((name) => ({ name })),
  });
  const result = graph({
    [web]: [
      edge(declaration, "contract", circular(declaration, web)),
      edge(core, "external", circular(web, "node:fs")),
      edge(core, "missing-self", circular(core)),
      edge(core, "empty", circular()),
    ],
    [declaration]: [edge(web, "return", circular(web, declaration))],
    [core]: [],
  });
  assert.deepEqual(result.cycles, [
    {
      path: [web, declaration, web],
      kinds: ["declaration-or-precompilation", "declaration-or-precompilation"],
      classification: "mixed-or-declaration",
    },
  ]);
});
