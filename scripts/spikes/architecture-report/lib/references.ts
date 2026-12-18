import { readFileSync } from "node:fs";
import { join } from "node:path";

import type compiler from "typescript";

type ReferenceForm =
  "import/export" | "import type" | "import()/require()" | "import = require()";
interface SyntaxEmission {
  erased: boolean;
  retainsEvaluation?: true;
}
export type SyntaxReference = {
  file: string;
  line: number;
  form: ReferenceForm;
} & SyntaxEmission &
  (
    | { specifier: string; unsupported?: never }
    | { unsupported: string; specifier?: never }
  );

function importExportEmission(
  ts: typeof compiler,
  node: compiler.ImportDeclaration | compiler.ExportDeclaration,
): SyntaxEmission {
  const isImport = ts.isImportDeclaration(node);
  const erased = isImport
    ? node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
    : node.isTypeOnly;
  if (
    erased ||
    !ts.isSourceFile(node.parent) ||
    node.parent.isDeclarationFile
  ) {
    return { erased };
  }
  const bindings = isImport
    ? node.importClause?.namedBindings
    : node.exportClause;
  // With verbatimModuleSyntax, removing inline type bindings does not
  // remove the surrounding import or re-export, even if its list is empty.
  if (
    bindings &&
    (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
    bindings.elements.every((item) => item.isTypeOnly)
  ) {
    return { erased: false, retainsEvaluation: true };
  }
  return { erased: false };
}

export function references(
  ts: typeof compiler,
  root: string,
  files: readonly string[],
) {
  const all: SyntaxReference[] = [];
  for (const file of files) {
    const ast = ts.createSourceFile(
      file,
      readFileSync(join(root, file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    // The pinned compiler attaches parse diagnostics to the SourceFile it produces.
    if (
      (
        ast as compiler.SourceFile & {
          parseDiagnostics: readonly compiler.Diagnostic[];
        }
      ).parseDiagnostics.length
    ) {
      throw new Error("Cannot inventory import expressions: " + file);
    }
    const add = (
      node: compiler.Node,
      target: compiler.Node | undefined,
      form: ReferenceForm,
      emission: SyntaxEmission = { erased: false },
    ) => {
      const line =
        ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
      const ref = { file, line, form, ...emission };
      if (target && ts.isStringLiteralLike(target)) {
        all.push({ ...ref, specifier: target.text });
      } else {
        all.push({ ...ref, unsupported: "computed or nonliteral specifier" });
      }
    };
    const visit = (node: compiler.Node): void => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier
      ) {
        add(
          node,
          node.moduleSpecifier,
          "import/export",
          importExportEmission(ts, node),
        );
      } else if (ts.isImportTypeNode(node)) {
        add(
          node,
          ts.isLiteralTypeNode(node.argument)
            ? node.argument.literal
            : undefined,
          "import type",
          { erased: true },
        );
      } else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === "require"))
      ) {
        add(node, node.arguments[0], "import()/require()");
      } else if (ts.isExternalModuleReference(node)) {
        add(node, node.expression, "import = require()");
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  return all;
}
