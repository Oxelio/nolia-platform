import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { globSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, join, relative, sep } from "node:path";

export const json = <T>(file: string): T =>
  JSON.parse(readFileSync(file, "utf8")) as T;
export const digest = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
// Match the UTF-16 code-unit ordering of the original path and hash inventories.
export function compareText(a: string, b: string) {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}
export const normalized = (file: string) => file.split(sep).join("/");
export const within = (base: string, file: string) => {
  const part = relative(base, file);
  return (
    part !== "" &&
    part !== ".." &&
    !part.startsWith(".." + sep) &&
    !/^(?:[A-Za-z]:|[/\\])/.test(part)
  );
};
// Invoke only a fixed system Git, not a command selected by the checkout or PATH.
const windows = process.platform === "win32";
const gitExecutables = windows
  ? ["C:/Program Files/Git/cmd/git.exe", "C:/Program Files/Git/bin/git.exe"]
  : ["/usr/bin/git", "/bin/git"];
const gitSearchPath = windows
  ? [
      "C:/Program Files/Git/cmd",
      "C:/Program Files/Git/bin",
      "C:/Windows/System32",
    ]
  : ["/usr/bin", "/bin"];

export function git(root: string, ...args: string[]) {
  const executable = gitExecutables.find((path) =>
    statSync(path, { throwIfNoEntry: false })?.isFile(),
  );
  if (!executable) {
    throw new Error("System Git not found: " + gitExecutables.join(" or "));
  }
  // Windows treats differently cased PATH keys as the same environment variable.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"),
  );
  env.PATH = gitSearchPath.join(delimiter);
  return execFileSync(executable, args, {
    cwd: root,
    encoding: "utf8",
    env,
    maxBuffer: 8 * 1024 * 1024,
  });
}
export const isTestFixture = (file: string) =>
  /[.]fixture[.](?:[cm]?[jt]sx?|d[.][cm]?ts)$/.test(file);
export const isTest = (file: string) =>
  isTestFixture(file) ||
  /(?:^|\/)(?:__tests__|test|tests)\//.test(file) ||
  /[.](?:test|spec)[.][cm]?[jt]sx?$/.test(file);

export interface WorkspaceLocation {
  dir: string;
  name: string;
}

export function workspaces(root: string) {
  // Read the candidate, not node_modules or a possibly stale generated index.
  const tracked = git(root, "ls-files", "-z", "--", "apps", "packages")
    .split("\0")
    .filter(Boolean);
  return tracked
    .filter(
      (p) => p.endsWith("/package.json") && !p.startsWith("packages/tooling/"),
    )
    .map((p) => {
      const dir = dirname(p).replaceAll("\\", "/");
      if (
        !/^(?:apps\/[^/]+|packages\/(?:contexts|shared)\/[^/]+|packages\/adapters\/[^/]+\/[^/]+)$/.test(
          dir,
        )
      ) {
        throw new Error(
          "Unclassified product manifest (check the scope): " + p,
        );
      }
      const sources = tracked.filter(
        (file) =>
          file.startsWith(dir + "/src/") && /\.[cm]?[jt]sx?$/.test(file),
      );
      if (!sources.length) {
        throw new Error("Empty tracked source root: " + dir);
      }
      return {
        dir,
        name: json<{ name: string }>(join(root, p)).name,
        library: !dir.startsWith("apps/"),
        sources,
      };
    });
}

export function builtInventory(
  root: string,
  libraries: readonly Pick<WorkspaceLocation, "dir">[],
) {
  if (!libraries.length) {
    throw new Error("No library manifests");
  }
  const files: string[] = [];
  const roots = libraries.map(({ dir }) => {
    const matches = (pattern: string) =>
      globSync(dir + "/dist/**/" + pattern, { cwd: root })
        .map(normalized)
        .sort(compareText);
    const js = matches("*.{js,mjs,cjs}"),
      declarations = matches("*.d.{ts,mts,cts}");
    if (!js.length || !declarations.length) {
      throw new Error(
        "Missing built JS/declarations; build the candidate libraries first: " +
          dir,
      );
    }
    files.push(...js);
    const hash = createHash("sha256");
    for (const file of [...js, ...declarations].sort(compareText)) {
      hash.update(file + "\0" + digest(readFileSync(join(root, file))) + "\0");
    }
    return {
      dir,
      js: js.length,
      declarations: declarations.length,
      sha256: hash.digest("hex"),
    };
  });
  return { files, roots };
}
