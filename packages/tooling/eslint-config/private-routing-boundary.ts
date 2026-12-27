import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { findVariable, getStaticValue } from "@eslint-community/eslint-utils";
import type { Rule, SourceCode } from "eslint";

const feature = "apps/web/src/features/agent-routing/",
  adapter = feature + "routing-adapter.ts",
  routing = "packages/contexts/agent-routing/",
  publicEntry = "@nolia/agent-routing";
const sourcePath =
  /^(?:apps\/[^/]+|packages\/(?:contexts|shared|tooling)\/[^/]+|packages\/adapters\/[^/]+\/[^/]+)\/src\//;
function relativePath(root: string, file: string) {
  const local = relative(root, file);
  if (isAbsolute(local) || local === ".." || local.startsWith(".." + sep)) {
    return "";
  }
  return local.split(sep).join("/");
}
function target(root: string, file: string, spec: string) {
  if (spec.startsWith(".") || isAbsolute(spec)) {
    return relativePath(root, resolve(dirname(file), spec));
  }
  if (spec.startsWith("#")) {
    try {
      return relativePath(root, createRequire(file).resolve(spec));
    } catch {
      return "";
    }
  }
  return "";
}
const inside = (p: string, dir: string) =>
  p.startsWith(dir) || p === dir.slice(0, -1);
const contract = "@nolia/managed-analysis",
  contractRoot = "packages/shared/managed-analysis/";
// ADR-0021 admits only these Web/API consumers of the public managed transport contract.
const contractConsumers = new Set([
  feature + "managed-interpreter.ts",
  "apps/api/src/features/managed-analysis/routes.ts",
  "apps/api/src/features/managed-analysis/decision.ts",
  "apps/api/src/adapters/managed-analysis/ollama.ts",
  "apps/api/src/composition-root/managed-analysis.module.ts",
]);
function targetsPackage(
  spec: string,
  dest: string,
  entry: string,
  location: string,
) {
  return (
    spec === entry || spec.startsWith(entry + "/") || inside(dest, location)
  );
}
function contextImport(from: string, spec: string, dest: string) {
  if (!spec.startsWith(".") && !spec.startsWith("#")) {
    return false;
  }
  return (
    dest.startsWith(routing + "src/domain/") ||
    (!from.startsWith(routing + "src/domain/") &&
      dest.startsWith(routing + "src/application/"))
  );
}
function permitted(root: string, file: string, from: string, spec: string) {
  const dest = target(root, file, spec);
  if (
    !from.startsWith(contractRoot) &&
    targetsPackage(spec, dest, contract, contractRoot)
  ) {
    return spec === contract && contractConsumers.has(from);
  }
  if (from.startsWith(routing)) {
    return contextImport(from, spec, dest);
  }
  if (targetsPackage(spec, dest, publicEntry, routing)) {
    return from === adapter && spec === publicEntry;
  }
  if (inside(dest, feature) && !from.startsWith(feature)) {
    if (!from.startsWith("apps/web/")) {
      return false;
    }
    return /^(?:RouterPage|copy)(?:\.[jt]sx?)?$/u.test(
      dest.slice(feature.length),
    );
  }
  if (!from.startsWith("apps/web/") && spec.startsWith("web/")) {
    return false;
  }
  if (!from.startsWith(feature)) {
    return true;
  }
  // The feature has only local presentation/contract dependencies. Core/session remains in the shell.
  if (spec.startsWith(".") || spec.startsWith("#")) {
    return (
      inside(dest, feature) ||
      /^apps\/web\/src\/features\/profile-presentation\/(?:starters|personal)(?:\.ts)?$/u.test(
        dest,
      )
    );
  }
  return ["react", "react-i18next"].includes(spec);
}
function adapterImport(node: Rule.Node) {
  if (node.type !== "ImportDeclaration" || !node.specifiers.length) {
    return false;
  }
  return node.specifiers.every(
    (s) =>
      s.type === "ImportSpecifier" &&
      ((s.imported.type === "Identifier" &&
        s.imported.name === "assessRouting") ||
        (node as { importKind?: string }).importKind === "type" ||
        (s as { importKind?: string }).importKind === "type"),
  );
}

type AstNode = Parameters<SourceCode["getScope"]>[0];
function transparentExpression(
  source: SourceCode,
  node: AstNode,
): AstNode | null {
  // The TS parser preserves type-only wrappers, which the ESTree evaluator does not interpret.
  const wrapper = node as { type: string; expression?: AstNode };
  if (
    [
      "TSAsExpression",
      "TSSatisfiesExpression",
      "TSTypeAssertion",
      "TSNonNullExpression",
    ].includes(wrapper.type)
  ) {
    return wrapper.expression ?? null;
  }
  if (node.type !== "Identifier") {
    return null;
  }
  const def = findVariable(source.getScope(node), node)?.defs[0];
  return def?.type === "Variable" &&
    def.parent.kind === "const" &&
    def.node.id.type === "Identifier"
    ? (def.node.init ?? null)
    : null;
}
/** Use ESLint's scope-aware constant evaluator; never run code from the module. */
function staticSpecifier(source: SourceCode, input: AstNode) {
  const seen = new Set<AstNode>();
  let node: AstNode | null = input;
  while (node && !seen.has(node)) {
    seen.add(node);
    const value = getStaticValue(node, source.getScope(node))?.value;
    if (typeof value === "string") {
      return value;
    }
    node = transparentExpression(source, node);
  }
  return null;
}
export function createPrivateRoutingBoundary(root: string): Rule.RuleModule {
  return {
    meta: {
      type: "problem",
      schema: [],
      messages: {
        crossing:
          "Private routing must use the exported assessment entry; Core, domain and UI cannot reach across this boundary.",
      },
    },
    create(context) {
      const file = context.physicalFilename;
      const from = relativePath(root, file);
      if (
        !sourcePath.test(from) ||
        /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(from)
      ) {
        return {};
      }
      const ai = from.startsWith(feature) || from.startsWith(routing);
      function inspect(owner: Rule.Node, node: AstNode | null | undefined) {
        if (!node) {
          return;
        }
        const spec = staticSpecifier(context.sourceCode, node);
        if (
          spec === null
            ? ai
            : !permitted(root, file, from, spec) ||
              (spec === publicEntry &&
                from === adapter &&
                !adapterImport(owner))
        ) {
          context.report({ node: owner, messageId: "crossing" });
        }
      }
      return {
        ImportDeclaration: (n) => inspect(n, n.source),
        ExportAllDeclaration: (n) => inspect(n, n.source),
        ExportNamedDeclaration: (n) => inspect(n, n.source),
        "TSImportType > Literal, TSExternalModuleReference > Literal": (
          n: Rule.Node,
        ) => inspect(n, n),
        ImportExpression: (n) => inspect(n, n.source),
        CallExpression: (n) => {
          if (n.callee.type === "Identifier" && n.callee.name === "require") {
            inspect(n, n.arguments[0]);
          }
        },
      };
    },
  };
}
/** Source paths are relative to the rule's own checkout, not the invocation directory. */
export const privateRoutingBoundary = createPrivateRoutingBoundary(
  fileURLToPath(new URL("../../../", import.meta.url)),
);
