import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectExports } from "./lib/exports.ts";
import { scan } from "./graph.mjs";
import { builtInventory, digest, git, workspaces } from "./lib/inventory.ts";
import { install } from "./isolated.mjs";
import { localTools } from "./lib/tool-resolution.ts";

const tool = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(tool, "../../..");
function main(args) {
  if (args.some((arg) => !["--offline", "--exports-only"].includes(arg)))
    throw new Error(
      "Usage: node scripts/spikes/architecture-report/run.mjs [--offline | --exports-only]",
    );
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  if (!(
    (major === 24 && minor >= 15) ||
    (major === 26 && (minor > 8 || (minor === 8 && patch >= 1)))
  ))
    throw new Error("Use a supported Node version (^24.15.0 or ^26.8.1)");
  const head = git(root, "rev-parse", "HEAD").trim(),
    dirty = !!git(
      root,
      "status",
      "--porcelain",
      "--untracked-files=normal",
    ).trim();
  const packages = workspaces(root),
    libs = packages.filter((p) => p.library);
  const built = builtInventory(root, libs);
  const exports = inspectExports(root, libs);
  const report = {
    head,
    candidate: dirty ? null : head,
    trackedTree: git(root, "rev-parse", "HEAD^{tree}").trim(),
    dirty,
    node: process.version,
    scope: packages.map((p) => ({ root: p.dir, sources: p.sources.length })),
    built: {
      provenance:
        "Observed disk output; hashes bind bytes, not their origin. Build from the clean candidate before collecting evidence.",
      roots: built.roots,
    },
    exports,
    toolLockSha256: digest(readFileSync(join(tool, "pnpm-lock.yaml"))),
  };
  if (!args.includes("--exports-only")) {
    const pkg = install(tool, args.includes("--offline"));
    const { cli, ts, pins } = localTools(tool);
    const common = { root, tool, cli, ts };
    report.tool = { pnpm: pkg.version, ...pins };
    report.source = scan({
      ...common,
      view: "source",
      expected: packages.flatMap((p) => p.sources),
      entries: packages.map((p) => p.dir + "/src"),
    });
    report.emitted = scan({
      ...common,
      view: "emitted",
      expected: built.files,
      entries: libs.map((p) => p.dir + "/dist"),
    });
  }
  console.log(JSON.stringify(report, null, 2));
}
try {
  main(process.argv.slice(2));
} catch (error) {
  console.error("Architecture report incomplete:", error.message);
  process.exitCode = 1;
}
