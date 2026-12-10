import { readFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";

export const mcpAppAsset = "mcp-app.html";
export const mcpAppUri = "ui://architecture-web/account-preferences.html";
export const mcpAppMimeType = "text/html;profile=mcp-app";

export async function loadMcpApp() {
  const manifest = findPackageJSON(".", import.meta.url);
  if (!manifest) {
    throw new Error("MCP App package location unavailable");
  }
  return readFile(join(dirname(manifest), "dist", mcpAppAsset), "utf8");
}
