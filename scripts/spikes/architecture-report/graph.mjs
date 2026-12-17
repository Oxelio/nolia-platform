import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { summarize } from "./diagnostics.mjs";

export function references(ts, root, files) {
  const all = [];
  for (const file of files) {
    const ast = ts.createSourceFile(
      file,
      readFileSync(join(root, file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    if (ast.parseDiagnostics.length)
      throw new Error("Cannot inventory import expressions: " + file);
    const add = (node, target, form, erased = false) => {
      const line =
        ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
      const ref = { file, line, form, erased };
      if (target && ts.isStringLiteralLike(target))
        all.push({ ...ref, specifier: target.text });
      else
        all.push({ ...ref, unsupported: "computed or nonliteral specifier" });
    };
    const visit = (node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier
      )
        add(
          node,
          node.moduleSpecifier,
          "import/export",
          node.importClause?.isTypeOnly === true || node.isTypeOnly === true,
        );
      else if (ts.isImportTypeNode(node))
        add(node, node.argument.literal, "import type", true);
      else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === "require"))
      )
        add(node, node.arguments[0], "import()/require()");
      else if (ts.isExternalModuleReference(node))
        add(node, node.expression, "import = require()");
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  return all;
}

export function scan({ root, tool, ts, cli, view, expected, entries }) {
  const began = performance.now();
  // Directory arguments also fit the Windows command-line limit; the emitted config skips .d.ts.
  const raw = execFileSync(
    process.execPath,
    [
      cli,
      "--config",
      join(tool, view + ".cjs"),
      "--output-type",
      "json",
      ...entries,
    ],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 96 * 1024 * 1024,
    },
  );
  const result = summarize(
    JSON.parse(raw),
    expected,
    references(ts, root, expected),
  );
  return { ...result, elapsedMs: Math.round(performance.now() - began) };
}
