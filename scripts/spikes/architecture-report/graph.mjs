import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { summarize } from "./lib/diagnostics.ts";
import { references } from "./lib/references.ts";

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
