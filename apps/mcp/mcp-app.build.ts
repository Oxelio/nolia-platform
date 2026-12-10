import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { assertMcpAppResponseBudget } from "./src/adapters/protocol/app-budget.js";
import { mcpAppAsset } from "./src/adapters/protocol/mcp-app-resource.js";

export default async function buildMcpApp() {
  const { outputFiles } = await build({
    entryPoints: [
      fileURLToPath(
        new URL("./src/adapters/protocol/view/main.tsx", import.meta.url),
      ),
    ],
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    minify: true,
    legalComments: "inline",
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const script = outputFiles[0]?.text;
  if (!script) {
    throw new Error("Missing MCP App browser bundle");
  }
  const safeScript = script.replaceAll(/<\/script/giu, String.raw`<\/script`);
  const html = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>Architecture Web</title>
  <style>
    :root { color-scheme: light dark; font: 1rem/1.5 system-ui, sans-serif; }
    body { margin: 0; }
    main { padding: 0.75rem; }
    h1, h2 { line-height: 1.2; }
    ul { padding-inline-start: 1.4rem; }
    li { margin-block: 0.5rem; }
    button { font: inherit; margin-inline-start: 0.35rem; margin-block: 0.15rem; padding: 0.25rem 0.5rem; }
    button[aria-disabled="true"] { color: GrayText; }
    :is(button, h2):focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
    dd { overflow-wrap: anywhere; }
    output { display: block; margin-block: 1em; }
  </style>
</head>
<body>
  <div id="root"></div>
  <script>${safeScript}</script>
</body>
</html>
`;
  await assertMcpAppResponseBudget(html);
  const outDir = new URL("./dist/", import.meta.url);
  await mkdir(outDir, { recursive: true });
  await writeFile(new URL(mcpAppAsset, outDir), html, "utf8");
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await buildMcpApp();
}
