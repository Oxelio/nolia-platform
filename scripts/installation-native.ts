import { spawnSync } from "node:child_process";
import { existsSync, globSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  cleanEnvironment,
  digest,
  requireCondition,
} from "./installation-config.ts";
import { atomicJson, readJson } from "./installation-state.ts";

function artifacts(repository: string): string {
  const files = globSync(
    [
      "apps/api/dist/**/*",
      "apps/oauth/dist/**/*",
      "apps/worker/dist/**/*",
      "packages/**/dist/**/*",
    ],
    { cwd: repository, exclude: ["**/node_modules/**"] },
  )
    .filter(
      (name) =>
        /\.(?:mjs|cjs|js|json)$/u.test(name) &&
        lstatSync(join(repository, name)).isFile(),
    )
    .sort((a, b) => a.localeCompare(b, "en"));
  for (const [runtime, filename] of [
    ["api", "main.mjs"],
    ["oauth", "main.mjs"],
    ["worker", "main.js"],
  ]) {
    requireCondition(
      existsSync(
        join(repository, "apps", runtime ?? "", "dist", filename ?? ""),
      ),
      "NATIVE_BUILD_OUTPUT_MISSING",
    );
  }
  return digest(
    files.map((name) => [
      name,
      digest(readFileSync(join(repository, name)).toString("base64")),
    ]),
  );
}
export function verifyNativeBuild(
  repository: string,
  directory: string,
  source: string,
  build: boolean,
): void {
  const stampPath = join(directory, "native-build.json");
  if (build) {
    console.log("Building the native API/OAuth/Worker dependency graph.");
    // Same npm_execpath convention as run-workspace-tests.ts; Windows .cmd shims need no shell.
    const launcher = process.env["npm_execpath"];
    requireCondition(
      launcher && !/\.cmd$/iu.test(launcher),
      "RUN_NATIVE_BUILD_THROUGH_PNPM_INFRA",
    );
    const args = [
      "--filter",
      "api...",
      "--filter",
      "oauth...",
      "--filter",
      "worker...",
      "build",
    ];
    const javascript = /\.[cm]?js$/u.test(launcher);
    const result = spawnSync(
      javascript ? process.execPath : launcher,
      javascript ? [launcher, ...args] : args,
      {
        cwd: repository,
        env: cleanEnvironment(process.env),
        encoding: "utf8",
        windowsHide: true,
        timeout: 1_200_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    requireCondition(result.status === 0, "NATIVE_BUILD_FAILED");
    atomicJson(stampPath, { source, artifacts: artifacts(repository) });
  }
  requireCondition(
    existsSync(stampPath),
    "NATIVE_BUILD_STALE_USE_NATIVE_BUILD",
  );
  const stamp = readJson(stampPath) as { source: string; artifacts: string };
  requireCondition(
    stamp.source === source && stamp.artifacts === artifacts(repository),
    "NATIVE_BUILD_STALE_USE_NATIVE_BUILD",
  );
}
