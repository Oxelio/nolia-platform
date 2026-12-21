import assert from "node:assert/strict";
import { accessSync, constants, readdirSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";

/** Check the browser process namespace, never probe an outside destination. */
export function requireIsolatedBrowserHost() {
  assert.equal(process.platform, "linux");
  assert.notEqual(process.getuid?.(), 0);
  assert.deepEqual(
    readdirSync("/sys/class/net"),
    ["lo"],
    "Use a disposable browser namespace with only loopback",
  );
  assert.ok(networkInterfaces().lo?.some((a) => a.address === "127.0.0.1"));
  for (const [name, path] of [
    ["v4", "/proc/net/route"],
    ["v6", "/proc/net/ipv6_route"],
  ] as const) {
    const rows = readFileSync(path, "utf8").trim().split("\n").filter(Boolean);
    for (const row of name === "v4" ? rows.slice(1) : rows) {
      const parts = row.trim().split(/\s+/u);
      assert.equal(name === "v4" ? parts[0] : parts.at(-1), "lo");
    }
  }
  for (const key of Object.keys(process.env)) {
    assert.doesNotMatch(
      key,
      /^(?:(?:all|https?|ftp)_proxy|SSH_AUTH_SOCK|DOCKER_HOST|GH_TOKEN|GITHUB_TOKEN|AWS_ACCESS_KEY_ID)$/iu,
    );
  }
  for (const file of ["/var/run/docker.sock", "/run/podman/podman.sock"]) {
    let accessible = false;
    try {
      accessSync(file, constants.R_OK | constants.W_OK);
      accessible = true;
    } catch {
      /* absent or inaccessible */
    }
    assert.equal(
      accessible,
      false,
      "The browser user must not have a host-control socket",
    );
  }
}
