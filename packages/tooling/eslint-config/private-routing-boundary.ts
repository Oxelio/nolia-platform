import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import type { Rule } from "eslint";

const app = "/apps/ai-workspace-web/",
  routing = "/packages/contexts/agent-routing/",
  publicEntry = "@nolia/agent-routing";
function pos(s: string) {
  return s.replaceAll("\\", "/");
}
function target(file: string, spec: string) {
  if (spec.startsWith(".") || spec.startsWith("/")) {
    return pos(resolve(dirname(file), spec));
  }
  if (spec.startsWith("#")) {
    try {
      return pos(createRequire(file).resolve(spec));
    } catch {
      return spec;
    }
  }
  return spec;
}
function belongs(file: string, part: string) {
  return file.includes(part);
}
function permitted(file: string, spec: string) {
  const dest = target(file, spec);
  if (belongs(file, app)) {
    return (
      spec === publicEntry ||
      ((spec.startsWith(".") || spec.startsWith("#")) &&
        belongs(dest, app + "src/"))
    );
  }
  if (belongs(file, routing)) {
    if (!spec.startsWith(".") && !spec.startsWith("#")) {
      return false;
    }
    if (belongs(file, routing + "src/domain/")) {
      return belongs(dest, routing + "src/domain/");
    }
    return (
      belongs(dest, routing + "src/domain/") ||
      belongs(dest, routing + "src/application/")
    );
  }
  return !(
    [publicEntry, "@nolia/ai-workspace-web"].some(
      (s) => spec === s || spec.startsWith(s + "/"),
    ) ||
    belongs(dest, app) ||
    belongs(dest, routing)
  );
}
/** Runs under each workspace's actual ESLint configuration, in addition to its existing rules. */
export const privateRoutingBoundary: Rule.RuleModule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      crossing:
        "Private routing must use the exported assessment entry; Core, domain and UI cannot reach across this boundary.",
    },
  },
  create(context) {
    const file = pos(context.physicalFilename);
    if (
      !file.includes("/src/") ||
      /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(file)
    ) {
      return {};
    }
    const ai = belongs(file, app) || belongs(file, routing);
    function inspect(
      owner: Rule.Node,
      n: { type: string; value?: unknown } | null | undefined,
    ) {
      if (!n) {
        return;
      }
      if (n.type === "Literal" && typeof n.value === "string") {
        if (!permitted(file, n.value)) {
          context.report({ node: owner, messageId: "crossing" });
        }
      } else if (ai) {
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
