import { compareText, isTest, isTestFixture } from "./inventory.ts";
import type { SyntaxReference } from "./references.ts";

// Only the fields consumed from the isolated analyzer's JSON output belong here.
export interface GraphDependency {
  module: string;
  resolved: string;
  dependencyTypes: readonly string[];
  typeOnly?: boolean;
  preCompilationOnly?: boolean;
  couldNotResolve?: boolean;
  circular?: boolean;
  cycle?: readonly { name: string }[];
}
interface GraphModule {
  source: string;
  dependencies: readonly GraphDependency[];
}
type EdgeKind = "type-only" | "value" | "declaration-or-precompilation";
type CycleKind = EdgeKind | "mixed-or-unknown";
interface SyntaxEvidence {
  erased: boolean;
  retainsEvaluation: boolean;
}
interface LocalEdge {
  from: string;
  specifier: string;
  to: string;
  kind: EdgeKind;
}
type MissingEdge = LocalEdge & { fromTest: boolean };
type DirectEdge = LocalEdge & {
  signal: NonNullable<ReturnType<typeof boundary>>;
};
type Adjacency = Map<string, LocalEdge[]>;
type Parents = Map<string, { from: string; kind: EdgeKind } | null>;
interface IndirectPath {
  scope: string;
  viaAnother: boolean;
  path: string[];
  kinds: EdgeKind[];
}
interface Cycle {
  path: string[];
  kinds: CycleKind[];
  classification: ReturnType<typeof classifyCycle>;
}

const workspacePrefix =
  /^(apps\/[^/]+|packages\/(?:contexts|shared)\/[^/]+|packages\/adapters\/[^/]+\/[^/]+)\//;
const owner = (path: string) => workspacePrefix.exec(path)?.[1];
const context = (path: string) => path.startsWith("packages/contexts/");
const adapter = (path: string) => path.startsWith("packages/adapters/");
const app = (path: string) => path.startsWith("apps/");
const tech = (path: string) =>
  adapter(path) || /^packages\/shared\/(?:postgres|node)-runtime\//.test(path);
const domain = (path: string) =>
  /^packages\/contexts\/iam\/(?:src|dist)\/domain\//.test(path);
const application = (path: string) =>
  /^packages\/contexts\/iam\/(?:src|dist)\/application\//.test(path);
const declaration = (path: string) => /\.d\.[cm]?ts$/.test(path);

function kind(
  from: string,
  edge: GraphDependency,
  syntax: SyntaxEvidence | undefined,
): EdgeKind {
  const typeOnly =
    syntax?.erased ||
    edge.typeOnly ||
    edge.dependencyTypes.includes("type-only");
  // An analyzer tag can describe only the bindings, not the retained
  // module evaluation (including an empty clause under verbatimModuleSyntax).
  const retained =
    syntax?.retainsEvaluation || edge.preCompilationOnly === false;
  if (typeOnly && !retained) {
    return "type-only";
  }
  if (
    declaration(from) ||
    declaration(edge.resolved) ||
    (edge.preCompilationOnly && !retained)
  ) {
    return "declaration-or-precompilation";
  }
  return "value";
}
function boundary(from: string, to: string, specifier: string) {
  if (isTest(from)) {
    return;
  }
  if (isTest(to)) {
    return "production-to-test";
  }
  if (domain(from) && (application(to) || tech(to) || app(to))) {
    return "iam-domain-outward";
  }
  if (owner(from) === "apps/web" && (context(to) || tech(to))) {
    return "web-to-business-or-infrastructure";
  }
  if (
    owner(from) === "packages/shared/foundation" &&
    (context(to) || tech(to) || app(to))
  ) {
    return "foundation-outward";
  }
  if (adapter(from) && app(to)) {
    return "adapter-to-app";
  }
  if (
    adapter(from) &&
    context(to) &&
    (specifier.startsWith(".") ||
      /^@architecture\/[^/]+\/(?:src|dist)\//.test(specifier))
  ) {
    return "adapter-to-private-core";
  }
  if (
    from.startsWith("apps/api/src/features/") &&
    (adapter(to) || to.startsWith("apps/api/src/adapters/"))
  ) {
    return "transport-to-adapter";
  }
}

// One concrete path per scope pair, preferring a third workspace to an internal
// forwarding hop. No inference from package.json, no automatic indirect ban.
function pathTo(to: string, parents: Parents) {
  const path = [to],
    kinds: EdgeKind[] = [];
  let previous = parents.get(to);
  while (previous) {
    kinds.push(previous.kind);
    path.push(previous.from);
    previous = parents.get(previous.from);
  }
  path.reverse();
  kinds.reverse();
  return { path, kinds };
}

function preferPath(candidate: IndirectPath, previous?: IndirectPath) {
  if (!previous) {
    return true;
  }
  if (candidate.viaAnother !== previous.viaAnother) {
    return candidate.viaAnother;
  }
  return candidate.path.length < previous.path.length;
}

function recordIndirect(
  best: Map<string, IndirectPath>,
  from: string,
  to: string,
  parents: Parents,
) {
  const first = owner(from),
    last = owner(to);
  if (first === last && !(domain(from) && application(to))) {
    return;
  }
  const scope = first + " -> " + last;
  const { path, kinds } = pathTo(to, parents);
  const viaAnother = path.some((p) => owner(p) !== first && owner(p) !== last);
  const candidate = { scope, viaAnother, path, kinds };
  if (preferPath(candidate, best.get(scope))) {
    best.set(scope, candidate);
  }
}

function walkFrom(
  from: string,
  outgoing: LocalEdge[],
  adjacency: Adjacency,
  best: Map<string, IndirectPath>,
) {
  const queue = [{ current: from, outgoing }],
    parents: Parents = new Map([[from, null]]);
  // The array iterator visits appended nodes in breadth-first order.
  for (const { current, outgoing: edges } of queue) {
    for (const { to, kind } of edges) {
      const next = adjacency.get(to);
      if (isTest(to) || parents.has(to) || !next) {
        continue;
      }
      parents.set(to, { from: current, kind });
      queue.push({ current: to, outgoing: next });
      if (current !== from) {
        recordIndirect(best, from, to, parents);
      }
    }
  }
}

function indirectPaths(adjacency: Adjacency) {
  const best = new Map<string, IndirectPath>();
  for (const [from, outgoing] of adjacency) {
    if (owner(from) && !isTest(from)) {
      walkFrom(from, outgoing, adjacency, best);
    }
  }
  return [...best.values()].sort((a, b) => a.scope.localeCompare(b.scope));
}

function canonicalCycle(source: string, edge: GraphDependency) {
  if (!edge.circular || !edge.cycle?.length) {
    return;
  }
  const names = edge.cycle.map((hop) => hop.name);
  if (!names.includes(source) || names.some((name) => !owner(name))) {
    return;
  }
  const first = names.reduce(
    (min, name) => (compareText(name, min) < 0 ? name : min),
    source,
  );
  const start = names.indexOf(first);
  return { first, path: names.slice(start).concat(names.slice(0, start)) };
}

function kindBetween(index: Adjacency, from: string, to: string): CycleKind {
  const parallel = index.get(from)?.filter((edge) => edge.to === to);
  const kind = parallel?.[0]?.kind;
  if (kind && parallel?.every((edge) => edge.kind === kind)) {
    return kind;
  }
  return "mixed-or-unknown";
}

function classifyCycle(kinds: readonly CycleKind[]) {
  if (kinds.every((k) => k === "type-only")) {
    return "type-only";
  }
  if (kinds.every((k) => k === "value")) {
    return "value";
  }
  return "mixed-or-declaration";
}

function cycleWitnesses(modules: readonly GraphModule[], index: Adjacency) {
  const unique = new Map<string, Cycle>();
  for (const { source, dependencies } of modules) {
    for (const edge of dependencies) {
      const cycle = canonicalCycle(source, edge);
      if (!cycle) {
        continue;
      }
      const { first, path } = cycle;
      const key = path.join("\0");
      if (unique.has(key)) {
        continue;
      }
      const kinds = path.map((from, i) =>
        kindBetween(index, from, path[i + 1] ?? first),
      );
      unique.set(key, {
        path: [...path, first],
        kinds,
        classification: classifyCycle(kinds),
      });
    }
  }
  return [...unique.values()];
}

function indexInputs(
  modules: readonly GraphModule[],
  expected: readonly string[],
) {
  if (
    !modules.length ||
    !expected.length ||
    !modules.some((m) => m.dependencies.length)
  ) {
    throw new Error("Empty graph or input: no positive dependency evidence");
  }
  const bySource = new Map(modules.map((m) => [m.source, m]));
  const notScanned = expected.filter((path) => !bySource.has(path));
  if (notScanned.length) {
    throw new Error(
      "Expected inputs absent from graph: " + notScanned.join(", "),
    );
  }
  return bySource;
}

function syntaxBySpecifier(references: readonly SyntaxReference[]) {
  const syntax = new Map<string, SyntaxEvidence>();
  for (const ref of references) {
    if (ref.unsupported !== undefined) {
      continue;
    }
    const key = ref.file + "\0" + ref.specifier;
    const previous = syntax.get(key);
    syntax.set(key, {
      erased: (previous?.erased ?? true) && ref.erased,
      retainsEvaluation:
        (previous?.retainsEvaluation ?? false) ||
        ref.retainsEvaluation === true,
    });
  }
  return syntax;
}

function moduleEdges(
  source: string,
  dependencies: readonly GraphDependency[],
  syntax: ReadonlyMap<string, SyntaxEvidence>,
  missing: MissingEdge[],
  direct: DirectEdge[],
) {
  const local: LocalEdge[] = [];
  for (const edge of dependencies) {
    const item = {
      from: source,
      specifier: edge.module,
      to: edge.resolved,
      kind: kind(source, edge, syntax.get(source + "\0" + edge.module)),
    };
    if (edge.couldNotResolve) {
      missing.push({ ...item, fromTest: isTest(source) });
      continue;
    }
    if (!owner(edge.resolved)) {
      continue;
    }
    local.push(item);
    const signal = boundary(source, edge.resolved, edge.module);
    if (signal) {
      direct.push({ signal, ...item });
    }
  }
  return local;
}

function collectEdges(
  modules: readonly GraphModule[],
  syntax: ReadonlyMap<string, SyntaxEvidence>,
) {
  const missing: MissingEdge[] = [],
    direct: DirectEdge[] = [],
    adjacent: Adjacency = new Map();
  let edges = 0;
  for (const { source, dependencies } of modules) {
    edges += dependencies.length;
    if (owner(source)) {
      adjacent.set(
        source,
        moduleEdges(source, dependencies, syntax, missing, direct),
      );
    }
  }
  return { edges, missing, direct, adjacent };
}

const normalizeSpecifier = (s: string) => s.replace(/^node:/, "");
function compareReferences(
  references: readonly SyntaxReference[],
  bySource: ReadonlyMap<string, GraphModule>,
) {
  const unsupported: SyntaxReference[] = [],
    unrepresented: SyntaxReference[] = [];
  let matchedLiterals = 0;
  for (const ref of references) {
    if (ref.unsupported !== undefined) {
      unsupported.push(ref);
      continue;
    }
    const specifier = normalizeSpecifier(ref.specifier);
    if (
      bySource
        .get(ref.file)
        ?.dependencies.some(
          (dep) => normalizeSpecifier(dep.module) === specifier,
        )
    ) {
      matchedLiterals++;
    } else {
      unrepresented.push(ref);
    }
  }
  return { matchedLiterals, unsupported, unrepresented };
}

export function summarize(
  { modules }: { modules: readonly GraphModule[] },
  expected: readonly string[],
  references: readonly SyntaxReference[],
) {
  const bySource = indexInputs(modules, expected);
  const { edges, missing, direct, adjacent } = collectEdges(
    modules,
    syntaxBySpecifier(references),
  );
  const { matchedLiterals, unsupported, unrepresented } = compareReferences(
    references,
    bySource,
  );
  const testFiles = expected.filter(isTest);
  return {
    expectedFiles: expected.length,
    modules: modules.length,
    edges,
    matchedLiterals,
    missing,
    unsupported,
    unrepresented,
    direct,
    cycles: cycleWitnesses(modules, adjacent),
    indirect: indirectPaths(adjacent),
    emittedOrSourceTestFiles: testFiles,
    testSupportFixtures: testFiles.filter(isTestFixture),
  };
}
