import { compareText, isTest, isTestFixture } from "./inventory.mjs";

const owner = (path) =>
  path.match(
    /^(apps\/[^/]+|packages\/(?:contexts|shared)\/[^/]+|packages\/adapters\/[^/]+\/[^/]+)\//,
  )?.[1];
const context = (path) => path.startsWith("packages/contexts/");
const adapter = (path) => path.startsWith("packages/adapters/");
const app = (path) => path.startsWith("apps/");
const tech = (path) =>
  adapter(path) || /^packages\/shared\/(?:postgres|node)-runtime\//.test(path);
const domain = (path) =>
  /^packages\/contexts\/iam\/(?:src|dist)\/domain\//.test(path);
const application = (path) =>
  /^packages\/contexts\/iam\/(?:src|dist)\/application\//.test(path);
const declaration = (path) => /\.d\.[cm]?ts$/.test(path);

function kind(from, edge, erased) {
  if (erased || edge.typeOnly || edge.dependencyTypes.includes("type-only"))
    return "type-only";
  if (
    declaration(from) ||
    declaration(edge.resolved) ||
    edge.preCompilationOnly
  )
    return "declaration-or-precompilation";
  return "value";
}
function boundary(from, to, specifier) {
  if (isTest(from)) return;
  if (isTest(to)) return "production-to-test";
  if (domain(from) && (application(to) || tech(to) || app(to)))
    return "iam-domain-outward";
  if (owner(from) === "apps/web" && (context(to) || tech(to)))
    return "web-to-business-or-infrastructure";
  if (
    owner(from) === "packages/shared/foundation" &&
    (context(to) || tech(to) || app(to))
  )
    return "foundation-outward";
  if (adapter(from) && app(to)) return "adapter-to-app";
  if (
    adapter(from) &&
    context(to) &&
    (specifier.startsWith(".") ||
      /^@architecture\/[^/]+\/(?:src|dist)\//.test(specifier))
  )
    return "adapter-to-private-core";
  if (
    from.startsWith("apps/api/src/features/") &&
    (adapter(to) || to.startsWith("apps/api/src/adapters/"))
  )
    return "transport-to-adapter";
}

// One concrete path per scope pair, preferring a third workspace to an internal
// forwarding hop. No inference from package.json, no automatic indirect ban.
function pathTo(to, parents) {
  const path = [to],
    kinds = [];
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

function preferPath(candidate, previous) {
  if (!previous) return true;
  if (candidate.viaAnother !== previous.viaAnother) return candidate.viaAnother;
  return candidate.path.length < previous.path.length;
}

function recordIndirect(best, from, to, parents) {
  const first = owner(from),
    last = owner(to);
  if (first === last && !(domain(from) && application(to))) return;
  const scope = first + " -> " + last;
  const { path, kinds } = pathTo(to, parents);
  const viaAnother = path.some((p) => owner(p) !== first && owner(p) !== last);
  const candidate = { scope, viaAnother, path, kinds };
  if (preferPath(candidate, best.get(scope))) best.set(scope, candidate);
}

function walkFrom(from, adjacency, best) {
  const queue = [from],
    parents = new Map([[from, null]]);
  // The array iterator visits appended nodes in breadth-first order.
  for (const current of queue) {
    for (const { to, kind } of adjacency.get(current)) {
      if (isTest(to) || parents.has(to) || !adjacency.has(to)) continue;
      parents.set(to, { from: current, kind });
      queue.push(to);
      if (current !== from) recordIndirect(best, from, to, parents);
    }
  }
}

function indirectPaths(adjacency) {
  const best = new Map();
  for (const from of adjacency.keys()) {
    if (owner(from) && !isTest(from)) walkFrom(from, adjacency, best);
  }
  return [...best.values()].sort((a, b) => a.scope.localeCompare(b.scope));
}

function canonicalCycle(source, edge) {
  if (!edge.circular || !edge.cycle?.length) return;
  const names = edge.cycle.map((hop) => hop.name);
  if (!names.includes(source) || names.some((name) => !owner(name))) return;
  const start = names.indexOf(names.toSorted(compareText)[0]);
  return names.slice(start).concat(names.slice(0, start));
}

function kindBetween(index, from, to) {
  const parallel = index.get(from)?.filter((edge) => edge.to === to);
  if (
    parallel?.length &&
    parallel.every((edge) => edge.kind === parallel[0].kind)
  )
    return parallel[0].kind;
  return "mixed-or-unknown";
}

function classifyCycle(kinds) {
  if (kinds.every((k) => k === "type-only")) return "type-only";
  if (kinds.every((k) => k === "value")) return "value";
  return "mixed-or-declaration";
}

function cycleWitnesses(modules, index) {
  const unique = new Map();
  for (const { source, dependencies } of modules) {
    for (const edge of dependencies) {
      const path = canonicalCycle(source, edge);
      if (!path) continue;
      const key = path.join("\0");
      if (unique.has(key)) continue;
      const kinds = path.map((from, i) =>
        kindBetween(index, from, path[(i + 1) % path.length]),
      );
      unique.set(key, {
        path: [...path, path[0]],
        kinds,
        classification: classifyCycle(kinds),
      });
    }
  }
  return [...unique.values()];
}

function indexInputs(modules, expected) {
  if (
    !modules.length ||
    !expected.length ||
    !modules.some((m) => m.dependencies.length)
  )
    throw new Error("Empty graph or input: no positive dependency evidence");
  const bySource = new Map(modules.map((m) => [m.source, m]));
  const notScanned = expected.filter((path) => !bySource.has(path));
  if (notScanned.length)
    throw new Error(
      "Expected inputs absent from graph: " + notScanned.join(", "),
    );
  return bySource;
}

function erasedSpecifiers(references) {
  const erased = new Map();
  for (const ref of references) {
    if (ref.unsupported) continue;
    const key = ref.file + "\0" + ref.specifier;
    erased.set(key, (erased.get(key) ?? true) && ref.erased);
  }
  return erased;
}

function moduleEdges(source, dependencies, erased, missing, direct) {
  const local = [];
  for (const edge of dependencies) {
    const item = {
      from: source,
      specifier: edge.module,
      to: edge.resolved,
      kind: kind(source, edge, erased.get(source + "\0" + edge.module)),
    };
    if (edge.couldNotResolve) {
      missing.push({ ...item, fromTest: isTest(source) });
      continue;
    }
    if (!owner(edge.resolved)) continue;
    local.push(item);
    const signal = boundary(source, edge.resolved, edge.module);
    if (signal) direct.push({ signal, ...item });
  }
  return local;
}

function collectEdges(modules, erased) {
  const missing = [],
    direct = [],
    adjacent = new Map();
  let edges = 0;
  for (const { source, dependencies } of modules) {
    edges += dependencies.length;
    if (owner(source))
      adjacent.set(
        source,
        moduleEdges(source, dependencies, erased, missing, direct),
      );
  }
  return { edges, missing, direct, adjacent };
}

const normalizeSpecifier = (s) => s.replace(/^node:/, "");
function compareReferences(references, bySource) {
  const unsupported = [],
    unrepresented = [];
  let matchedLiterals = 0;
  for (const ref of references) {
    if (ref.unsupported) {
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
    )
      matchedLiterals++;
    else unrepresented.push(ref);
  }
  return { matchedLiterals, unsupported, unrepresented };
}

export function summarize({ modules }, expected, references) {
  const bySource = indexInputs(modules, expected);
  const { edges, missing, direct, adjacent } = collectEdges(
    modules,
    erasedSpecifiers(references),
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
