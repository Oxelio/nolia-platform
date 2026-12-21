import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";

import { expectedOverlay } from "./overlay.ts";

export function checkRevision(
  candidate?: string,
  base?: string,
  head?: string,
  controlled = false,
) {
  for (const sha of [candidate, base, head]) {
    assert.match(sha ?? "", /^[0-9a-f]{40}$/u);
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  assert.equal(git("rev-parse", "HEAD"), candidate, "Candidate changed");
  assert.equal(
    git("show", "-s", "--format=%P", "HEAD"),
    base + " " + head,
    "Expected exact base and PR head parents",
  );
  const status = git("status", "--porcelain", "--untracked-files=all");
  if (!controlled) {
    assert.equal(status, "", "A clean worktree is required");
  } else {
    assert.deepEqual(
      status
        .split("\n")
        .map((l) => l.trimStart().split(/\s+/u).slice(1).join(" "))
        .sort(),
      [...expectedOverlay().keys()].sort(),
      "Unexpected overlay paths",
    );
    for (const [file, expected] of expectedOverlay()) {
      assert.ok(
        lstatSync(file).isFile() && readFileSync(file, "utf8") === expected,
        "Unexpected controlled source bytes",
      );
    }
  }
}
