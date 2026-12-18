import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { digest, json } from "./lib/inventory.ts";

function nativePnpm() {
  const name = process.platform === "win32" ? "pnpm.exe" : "pnpm";
  for (const folder of (process.env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)) {
    const file = resolve(folder, name);
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    const fd = openSync(file, "r"),
      head = Buffer.alloc(4);
    try {
      readSync(fd, head, 0, 4, 0);
    } finally {
      closeSync(fd);
    }
    // No Corepack/npm shell shim may download a manager before the version check.
    if (
      head.subarray(0, 2).toString() === "MZ" ||
      [
        "7f454c46",
        "feedface",
        "cefaedfe",
        "feedfacf",
        "cffaedfe",
        "cafebabe",
        "bebafeca",
        "cafebabf",
        "bfbafeca",
      ].includes(head.toString("hex"))
    )
      return realpathSync(file);
  }
  throw new Error(
    "Preprovision the native pnpm 12.21.0 executable on PATH (shell/Corepack shims are not used).",
  );
}

export function install(tool, offline) {
  const lock = join(tool, "pnpm-lock.yaml"),
    manifest = json(join(tool, "package.json"));
  const sha = digest(readFileSync(lock)); // No lock, no install.
  const exe = nativePnpm(),
    args = ["--dir", tool, "--ignore-workspace", "--pm-on-fail=error"];
  const options = {
    cwd: tool,
    encoding: "utf8",
    env: { ...process.env, COREPACK_ENABLE_NETWORK: "0" },
  };
  const version = execFileSync(exe, [...args, "--version"], options).trim();
  if ("pnpm@" + version !== manifest.packageManager)
    throw new Error("Unexpected pnpm: " + version);
  execFileSync(
    exe,
    [
      ...args,
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
      ...(offline ? ["--offline"] : []),
    ],
    { ...options, stdio: ["ignore", 2, 2] },
  );
  if (sha !== digest(readFileSync(lock)))
    throw new Error("Frozen tool lock changed");
  return { version, sha };
}
