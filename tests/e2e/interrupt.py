"""Local browser-phase SIGINT rehearsal only. See README.md for prerequisites."""

import os
from pathlib import Path
import re
import selectors
import signal
import subprocess as sp
import sys
import tempfile
import time

E2E = Path(__file__).resolve().parent
ROOT = E2E.parent.parent
SOCKET = "/var/run/docker.sock"

# The runner's private E2E_SUITE points at our random, ignored test directory.
# No @E2E tags: the probe can never yield journey evidence.
PROBE = r"""
import { test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

test("browser shutdown probe only", async ({ browser, page }) => {
  const response = await page.goto("/");
  if (browser.browserType().name() !== "chromium" ||
      response?.status() !== 200 || !(await response.securityDetails()) ||
      new URL(page.url()).origin !== process.env.E2E_ORIGIN ||
      !browser.isConnected() || page.isClosed()) throw new Error();
  writeFileSync(join(process.env.E2E_SUITE!, "ready"), "ok", {flag:"wx", mode:0o600});
  await page.waitForEvent("close", { timeout: 20_000 });
  throw new Error("Page closed without interruption");
});
"""

# withFixture owns the signal handler, subreaper receipt and scoped cleanup.
# Only write the drain receipt when the real runner was aborted and drained.
DRIVER = r"""
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withFixture } from "./tests/e2e/fixture.ts";
import { runSuite } from "./tests/e2e/runner.ts";
const suite = process.argv[1];
let home;
try {
  await withFixture(async f => {
    home = f.home;
    try {
      await runSuite("headless", suite, f.origin, f);
    } finally {
      if (f.signal.aborted && f.profile.drained) {
        writeFileSync(join(suite, "drained"), "ok", {flag:"wx", mode:0o600});
      }
    }
  });
  process.exitCode = 2;
} catch (error) {
  const line = error instanceof Error ? error.message : "";
  if (/^E2E [a-z]+ failed \(nolia-e2e-[a-f0-9]{24}\)\.$/u.test(line)) {
    console.log(line);
  }
  if (home && !existsSync(home)) console.log("profile removed");
  process.exitCode = 1;
}
"""


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def check_checkout(candidate):
    def git(*args):
        return sp.check_output(["git", *args], timeout=20, stderr=sp.DEVNULL,
                               env={"PATH": os.environ["PATH"]}).rstrip(b"\n")

    require(re.fullmatch(r"[a-f0-9]{40}", candidate), "Expected full candidate SHA")
    require(sys.platform == "linux" and os.getuid() != 0 and
            sys.version_info >= (3, 9), "Non-root Linux / Python 3.9+ required")
    require(not any(k.startswith("E2E_") or k in
                    ("CI", "DOCKER_HOST", "DOCKER_CONTEXT", "NODE_OPTIONS")
                    for k in os.environ), "Use a clean local shell without overrides")
    require(Path.cwd() == ROOT and E2E == ROOT / "tests/e2e" and
            git("rev-parse", "--show-toplevel") == os.fsencode(ROOT) and
            git("rev-parse", "HEAD") == candidate.encode() and
            not git("status", "--porcelain", "--untracked-files=normal",
                    "--ignore-submodules=none"), "Expected clean checkout of " + candidate)


def inventory(project, directory):
    label = "label=com.docker.compose.project=" + project
    rows = (("ps", "-aq", "--filter", label),
            ("network", "ls", "-q", "--filter", label),
            ("volume", "ls", "-q", "--filter", label),
            ("image", "ls", "-aq", "--filter", "label=nolia.e2e=" + project))
    for args in rows:
        result = sp.run(["docker", "--host", "unix://" + SOCKET, *args],
                        env={"PATH": os.environ["PATH"], "HOME": str(directory)},
                        timeout=10, stdout=sp.PIPE, stderr=sp.DEVNULL, check=True)
        require(not result.stdout.strip(), "Nonempty run inventory: " + args[0])


def wait_for(child, marker, deadline):
    while time.monotonic() < deadline:
        exited = child.poll() is not None
        if marker.is_file() and marker.read_bytes() == b"ok":
            return True
        if exited:
            return False
        time.sleep(0.025)
    return False


def rehearse(directory):
    (directory / "interrupt.spec.ts").write_text(PROBE, encoding="utf-8")
    env = {k: os.environ[k] for k in ("PATH", "HOME", "PLAYWRIGHT_BROWSERS_PATH")
           if k in os.environ}
    child = sp.Popen(["node", "--input-type=module", "-e", DRIVER, str(directory)],
                     stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.DEVNULL,
                     env=env, start_new_session=True, text=True)
    try:
        # Child emits exactly one safe start line before the bounded setup.
        with selectors.DefaultSelector() as selector:
            selector.register(child.stdout, selectors.EVENT_READ)
            require(selector.select(60), "No fixture start within 60 s")
            line = child.stdout.readline(80).rstrip("\n")
        match = re.fullmatch(r"E2E fixture (nolia-e2e-[0-9a-f]{24})", line)
        require(match, "Fixture preflight failed; check README prerequisites")
        project = match[1]
        print(line, flush=True)
        ready = directory / "ready"
        require(wait_for(child, ready, time.monotonic() + 720),
                "No trusted Chromium page in time; interruption not proven")
        require(0 <= time.time() - ready.stat().st_mtime < 2 and child.poll() is None,
                "Stale browser marker")
        start = time.monotonic()
        # Signal only the live direct child controlled by this Popen handle.
        child.send_signal(signal.SIGINT)
        print("Chromium HTTPS 200; SIGINT sent to fixture", flush=True)
        drained = wait_for(child, directory / "drained", start + 8)
        drain_time = time.monotonic() - start
        out, _ = child.communicate(timeout=max(0.1, start + 98 - time.monotonic()))
        elapsed = time.monotonic() - start
        require(drained and drain_time <= 8 and elapsed <= 98, "Stop budget exceeded")
        require(child.returncode == 1 and out.splitlines() ==
                [f"E2E interrupted failed ({project}).", "profile removed"],
                "Unexpected exit or unverified cleanup")
        inventory(project, directory)
        return project, drain_time, elapsed
    finally:
        if child.poll() is None:
            child.terminate()  # Ask only this fixture to run its normal shutdown.
            child.wait(timeout=105)
        child.stdout.close()


def main():
    require(len(sys.argv) == 2, "Supply the exact expected candidate SHA")
    candidate = sys.argv[1]
    check_checkout(candidate)
    require(Path(f"/proc/self/task/{os.getpid()}/children").is_file(),
            "Linux procfs children required")
    require(Path(SOCKET).is_socket(), "Local Docker socket required")
    print("Candidate " + candidate, flush=True)
    with tempfile.TemporaryDirectory(prefix=".runner-interrupt-", dir=E2E) as temp:
        project, drain, elapsed = rehearse(Path(temp))
    check_checkout(candidate)
    print(f"PASS browser SIGINT only | {candidate} | {project} | "
          f"drain={drain:.3f}s | total={elapsed:.3f}s | "
          "profile removed | Docker inventory empty | NOT journey evidence")


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as err:
        sys.exit("INCONCLUSIVE: " + str(err))
    except (OSError, sp.SubprocessError, KeyboardInterrupt, UnicodeError, KeyError):
        sys.exit("INCONCLUSIVE: check prerequisites, child exit and scoped inventory.")
