import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { expectedOverlay } from "./overlay.ts";
import { checkRevision } from "./revision.ts";

const [candidate, base, head] = process.argv.slice(2);
checkRevision(candidate, base, head);
assert.equal(
  execFileSync("git", ["branch", "--show-current"], {
    encoding: "utf8",
  }).trim(),
  "",
  "Use a separate detached disposable worktree",
);
const files = expectedOverlay();
for (const [file, body] of files) {
  writeFileSync(file, body);
}
console.log(
  "Controlled-only overlay on " +
    candidate +
    "; no image, service or browser started.",
);
console.log([...files.keys()].map((f) => resolve(f)).join("\n"));
