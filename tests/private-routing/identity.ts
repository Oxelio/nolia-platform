import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8" }).trim();
export function qualifyHost() {
  assert.equal(
    process.platform,
    "linux",
    "A disposable Linux environment is required",
  );
  assert.notEqual(
    process.getuid?.(),
    0,
    "Chromium and test server must be unprivileged",
  );
  assert.deepEqual(
    readdirSync("/sys/class/net"),
    ["lo"],
    "Create a separate loopback-only network namespace",
  );
  assert.ok(
    networkInterfaces().lo?.some((a) => a.address === "127.0.0.1"),
    "Loopback is not up",
  );
  for (const [name, path] of [
    ["v4", "/proc/net/route"],
    ["v6", "/proc/net/ipv6_route"],
  ] as const) {
    const rows = readFileSync(path, "utf8").trim().split("\n").filter(Boolean);
    for (const row of name === "v4" ? rows.slice(1) : rows) {
      const parts = row.trim().split(/\s+/);
      assert.equal(
        name === "v4" ? parts[0] : parts.at(-1),
        "lo",
        "Non-loopback routing interface",
      );
    }
  }
  for (const v of Object.keys(process.env)) {
    assert.doesNotMatch(
      v,
      /^(?:(?:all|https?|ftp)_proxy|SSH_AUTH_SOCK|DOCKER_HOST|GITHUB_TOKEN|GH_TOKEN|AWS_ACCESS_KEY_ID)$/i,
      "Use a clean operator environment",
    );
  }
}
export function identify(
  candidate: string,
  head: string,
  base: string,
  assets: string,
  fixtures: string,
) {
  for (const s of [candidate, head, base]) {
    assert.match(s, /^[a-f0-9]{40}$/);
  }
  assert.equal(git("rev-parse", "HEAD"), candidate, "Checkout mismatch");
  assert.equal(
    git("show", "-s", "--format=%P", candidate),
    base + " " + head,
    "Expected exactly base, then PR head",
  );
  assert.equal(
    git("status", "--porcelain"),
    "",
    "Use a fresh, clean candidate checkout",
  );
  assert.equal(realpathSync(assets), resolve("apps/ai-workspace-web/dist"));
  assert.equal(
    realpathSync(fixtures),
    resolve("tests/private-routing/fixtures"),
  );
  const names = [
    "index.html",
    ...readdirSync(resolve(assets, "assets"))
      .sort()
      .map((f) => "assets/" + f),
  ];
  assert.ok(
    names.includes("assets/routing.js") && names.includes("assets/screen.js"),
  );
  return Object.fromEntries(
    names.map((n) => [
      n,
      createHash("sha256")
        .update(readFileSync(resolve(assets, n)))
        .digest("hex"),
    ]),
  );
}
