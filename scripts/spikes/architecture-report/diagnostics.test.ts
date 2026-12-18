import assert from "node:assert/strict";
import { test } from "node:test";

import { type GraphDependency, summarize } from "./lib/diagnostics.ts";
import type { SyntaxReference } from "./lib/references.ts";

type GraphRows = Record<string, GraphDependency[]>;

const edge = (
  resolved: string,
  module = resolved,
  options: Partial<GraphDependency> = {},
): GraphDependency => ({
  resolved,
  module,
  dependencyTypes: [],
  ...options,
});
const graph = (
  rows: GraphRows,
  refs: readonly SyntaxReference[] = [],
  expected = Object.keys(rows),
) =>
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
  const missingInputs: [GraphRows, string[]][] = [
    [{}, []],
    [{ [web]: [] }, [web]],
    [{ [web]: [edge(core)] }, []],
  ];
  for (const [rows, expected] of missingInputs) {
    assert.throws(
      () => graph(rows, [], expected),
      /no positive dependency evidence/,
    );
  }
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
  const ref = (specifier: string, erased: boolean): SyntaxReference => ({
    file: domain,
    line: 1,
    form: "import/export",
    specifier,
    erased,
  });
  const computed: SyntaxReference = {
    file: domain,
    line: 12,
    form: "import()/require()",
    erased: false,
    unsupported: "computed",
  };
  const absent = ref("./not-in-graph", false);
  const rows = {
    [domain]: [
      edge(core, "#type"),
      edge(core, "#both"),
      edge(core, "#pre", { preCompilationOnly: true }),
      edge(core, "#tag", { dependencyTypes: ["type-only"] }),
      edge(core, "#retained", {
        dependencyTypes: ["type-only"],
        preCompilationOnly: false,
      }),
      edge(core, "#inline", {
        dependencyTypes: ["type-only"],
        preCompilationOnly: true,
      }),
      edge("fs"),
    ],
    [core]: [],
  };
  const result = graph(rows, [
    ref("#type", true),
    ref("#type", true),
    ref("#both", true),
    ref("#both", false),
    ref("#retained", false),
    ref("#inline", true),
    { ...ref("#inline", false), retainsEvaluation: true },
    ref("#inline", true),
    ref("node:fs", false),
    computed,
    absent,
  ]);
  assert.equal(result.matchedLiterals, 9);
  assert.deepEqual(result.unrepresented, [absent]);
  assert.deepEqual(result.unsupported, [computed]);
  assert.deepEqual(
    result.direct.map(({ specifier, kind }) => [specifier, kind]),
    [
      ["#type", "type-only"],
      ["#both", "value"],
      ["#pre", "declaration-or-precompilation"],
      ["#tag", "type-only"],
      ["#retained", "value"],
      ["#inline", "value"],
    ],
  );
});

test("representative paths prefer another workspace, then the shorter concrete witness", () => {
  const page = (name: string) => "apps/web/src/" + name + ".ts";
  const bridge = (name: string) =>
    "packages/adapters/iam/store/src/" + name + ".ts";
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
  const circular = (...names: string[]) => ({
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

test("cycle evidence distinguishes value, type-only and ambiguous parallel edges without inferring an absent hop", () => {
  const cycle = { circular: true, cycle: [{ name: core }, { name: web }] };
  const kinds = (forward: GraphDependency[], back: GraphDependency[]) =>
    graph({ [web]: forward, [core]: back }).cycles;
  const witness = (kind: "value" | "type-only") => ({
    path: [web, core, web],
    kinds: [kind, kind],
    classification: kind,
  });
  assert.deepEqual(kinds([edge(core, "#out", cycle)], [edge(web)]), [
    witness("value"),
  ]);
  assert.deepEqual(
    kinds(
      [edge(core, "#out", { ...cycle, typeOnly: true })],
      [edge(web, "#back", { typeOnly: true })],
    ),
    [witness("type-only")],
  );
  assert.deepEqual(
    kinds(
      [edge(core, "#value", cycle), edge(core, "#type", { typeOnly: true })],
      [],
    ),
    [
      {
        path: [web, core, web],
        kinds: ["mixed-or-unknown", "mixed-or-unknown"],
        classification: "mixed-or-declaration",
      },
    ],
  );
});
