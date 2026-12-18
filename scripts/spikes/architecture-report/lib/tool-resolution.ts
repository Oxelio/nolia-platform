import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { json, within } from "./inventory.ts";

export function localTools(tool: string) {
  const base = realpathSync(join(tool, "node_modules"));
  if (!within(realpathSync(tool), base)) {
    throw new Error("Tool install is outside the pilot");
  }
  const pins = json<{ dependencies: Record<string, string> }>(
    join(tool, "package.json"),
  ).dependencies;
  for (const [name, version] of Object.entries(pins)) {
    const manifest = realpathSync(join(base, name, "package.json"));
    if (
      !within(base, manifest) ||
      json<{ version: string }>(manifest).version !== version
    ) {
      throw new Error("Unexpected tool installation: " + name);
    }
  }
  const dc = join(base, "dependency-cruiser");
  const cli = realpathSync(
    join(
      dc,
      json<{ bin: { depcruise: string } }>(join(dc, "package.json")).bin
        .depcruise,
    ),
  );
  const req = createRequire(cli),
    tsFile = realpathSync(req.resolve("typescript"));
  const ownTs = realpathSync(
    createRequire(join(tool, "package.json")).resolve("typescript"),
  );
  if (!within(base, cli) || !within(base, tsFile) || ownTs !== tsFile) {
    throw new Error("dependency-cruiser did not resolve isolated TypeScript");
  }
  const ts: typeof import("typescript") = req(tsFile);
  return { cli, ts, pins };
}
