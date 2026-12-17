import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

export const json = (file) => JSON.parse(readFileSync(file, "utf8"));
export const digest = (data) => createHash("sha256").update(data).digest("hex");
export const normalized = (file) => file.split(sep).join("/");
export const within = (base, file) => {
  const part = relative(base, file);
  return (
    part !== "" &&
    part !== ".." &&
    !part.startsWith(".." + sep) &&
    !/^(?:[A-Za-z]:|[/\\])/.test(part)
  );
};
export const git = (root, ...args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
export const isTestFixture = (file) =>
  /[.]fixture[.](?:[cm]?[jt]sx?|d[.][cm]?ts)$/.test(file);
export const isTest = (file) =>
  isTestFixture(file) ||
  /(?:^|\/)(?:__tests__|test|tests)\/|[.](?:test|spec)[.][cm]?[jt]sx?$/.test(
    file,
  );

export function workspaces(root) {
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
      if (!sources.length) throw new Error("Empty tracked source root: " + dir);
      return {
        dir,
        name: json(join(root, p)).name,
        library: !dir.startsWith("apps/"),
        sources,
      };
    });
}

export function builtInventory(root, libraries) {
  if (!libraries.length) throw new Error("No library manifests");
  const files = [];
  const roots = libraries.map(({ dir }) => {
    const matches = (pattern) =>
      globSync(dir + "/dist/**/" + pattern, { cwd: root })
        .map(normalized)
        .sort();
    const js = matches("*.js"),
      declarations = matches("*.d.ts");
    if (!js.length || !declarations.length)
      throw new Error(
        "Missing built JS/declarations; build the candidate libraries first: " +
          dir,
      );
    files.push(...js);
    const hash = createHash("sha256");
    for (const file of [...js, ...declarations].sort())
      hash.update(file + "\0" + digest(readFileSync(join(root, file))) + "\0");
    return {
      dir,
      js: js.length,
      declarations: declarations.length,
      sha256: hash.digest("hex"),
    };
  });
  return { files, roots };
}
