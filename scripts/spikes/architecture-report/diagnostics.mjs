import { isTest, isTestFixture } from "./inventory.mjs";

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
function indirectPaths(adjacency) {
  const best = new Map();
  for (const from of adjacency.keys()) {
    if (!owner(from) || isTest(from)) continue;
    const queue = [from],
      parent = new Map([[from, null]]);
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i];
      for (const edge of adjacency.get(current) ?? []) {
        const to = edge.to;
        if (isTest(to) || parent.has(to) || !adjacency.has(to)) continue;
        parent.set(to, { from: current, kind: edge.kind });
        queue.push(to);
        const first = owner(from),
          last = owner(to);
        if (
          current === from ||
          (first === last && !(domain(from) && application(to)))
        )
          continue;
        const key = first + " -> " + last;
        const path = [to],
          kinds = [];
        for (let p = to; parent.get(p);) {
          const prev = parent.get(p);
          kinds.push(prev.kind);
          p = prev.from;
          path.push(p);
        }
        path.reverse();
        kinds.reverse();
        const viaAnother = path.some(
          (p) => owner(p) !== first && owner(p) !== last,
        );
        const previous = best.get(key);
        if (
          !previous ||
          (viaAnother && !previous.viaAnother) ||
          (viaAnother === previous.viaAnother &&
            path.length < previous.path.length)
        )
          best.set(key, { scope: key, viaAnother, path, kinds });
      }
    }
  }
  return [...best.values()].sort((a, b) => a.scope.localeCompare(b.scope));
}

function cycleWitnesses(modules, index) {
  const unique = new Map();
  for (const { source, dependencies } of modules) {
    for (const edge of dependencies) {
      if (!edge.circular || !edge.cycle?.length) continue;
      const names = edge.cycle.map((hop) => hop.name);
      if (!names.includes(source) || names.some((name) => !owner(name)))
        continue;
      const start = names.indexOf([...names].sort()[0]);
      const path = names.slice(start).concat(names.slice(0, start));
      const key = path.join("\0");
      if (unique.has(key)) continue;
      const kinds = path.map((item, i) => {
        const parallel =
          index
            .get(item)
            ?.filter((edge) => edge.to === path[(i + 1) % path.length])
            .map((edge) => edge.kind) ?? [];
        return parallel.length && parallel.every((k) => k === parallel[0])
          ? parallel[0]
          : "mixed-or-unknown";
      });
      const classification = kinds.every((k) => k === "type-only")
        ? "type-only"
        : kinds.every((k) => k === "value")
          ? "value"
          : "mixed-or-declaration";
      unique.set(key, { path: [...path, path[0]], kinds, classification });
    }
  }
  return [...unique.values()];
}

export function summarize(graph, expected, references) {
  const modules = graph.modules;
  const bySource = new Map(modules.map((m) => [m.source, m]));
  if (
    !modules.length ||
    !expected.length ||
    !modules.some((m) => m.dependencies.length)
  )
    throw new Error("Empty graph or input: no positive dependency evidence");
  const notScanned = expected.filter((path) => !bySource.has(path));
  if (notScanned.length)
    throw new Error(
      "Expected inputs absent from graph: " + notScanned.join(", "),
    );
  const erasedByFile = new Map();
  for (const ref of references) {
    if (ref.unsupported) continue;
    const key = ref.file + "\0" + ref.specifier;
    erasedByFile.set(key, (erasedByFile.get(key) ?? true) && ref.erased);
  }
  const missing = [],
    direct = [],
    adjacent = new Map(),
    unsupported = [],
    unrepresented = [];
  let edges = 0,
    matchedLiterals = 0;
  for (const { source, dependencies } of modules) {
    edges += dependencies.length;
    if (!owner(source)) continue;
    const local = [];
    adjacent.set(source, local);
    for (const edge of dependencies) {
      const item = {
        from: source,
        specifier: edge.module,
        to: edge.resolved,
        kind: kind(source, edge, erasedByFile.get(source + "\0" + edge.module)),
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
  }
  for (const ref of references) {
    if (ref.unsupported) {
      unsupported.push(ref);
      continue;
    }
    const normalize = (s) => s.replace(/^node:/, "");
    if (
      bySource
        .get(ref.file)
        ?.dependencies.some(
          (dep) => normalize(dep.module) === normalize(ref.specifier),
        )
    )
      matchedLiterals++;
    else unrepresented.push(ref);
  }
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
