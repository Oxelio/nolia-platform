"""Offline checks with one direct synthetic child. No Docker or browser."""

from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import interrupt  # noqa: E402

SHA = "a" * 40
PROJECT = "nolia-e2e-" + "0" * 24

# The only way to emit the expected receipts is to receive SIGINT.
CHILD = r"""
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[1];
const project = "nolia-e2e-" + "0".repeat(24);
process.once("SIGINT", () => {
  writeFileSync(join(dir, "drained"), "ok");
  console.log("E2E interrupted failed (" + project + ").");
  console.log("profile removed");
  process.exitCode = 1;
  clearTimeout(timer);
});
console.log("E2E fixture " + project);
const timer = setTimeout(() => process.exit(2), 4000);
writeFileSync(join(dir, "ready"), "ok");
"""


class InterruptTest(unittest.TestCase):
    def test_candidate_requires_exact_commit_and_clean_checkout(self):
        for candidate, dirty in [(SHA, b""), ("a" * 7, b""), ("b" * 40, b""),
                                 (SHA, b"?? other")]:
            with self.subTest(candidate=candidate, dirty=dirty), \
                    patch.dict(os.environ, {"PATH": os.environ["PATH"]}, clear=True), \
                    patch("subprocess.check_output", side_effect=[
                        os.fsencode(interrupt.ROOT), SHA.encode(), dirty]):
                if candidate == SHA and not dirty:
                    interrupt.check_checkout(candidate)
                else:
                    with self.assertRaises(RuntimeError):
                        interrupt.check_checkout(candidate)

    def test_remote_context_and_external_origin_rejected_before_launch(self):
        for name in ("DOCKER_HOST", "DOCKER_CONTEXT", "E2E_ORIGIN", "CI", "NODE_OPTIONS"):
            with patch.dict(os.environ, {name: "override"}), \
                    patch("subprocess.check_output") as git, \
                    self.assertRaises(RuntimeError):
                interrupt.check_checkout(SHA)
            git.assert_not_called()

    def simulate(self, driver):
        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(interrupt, "DRIVER", driver), \
                patch("subprocess.run", return_value=subprocess.CompletedProcess(
                    [], 0, stdout=b"")) as docker, redirect_stdout(io.StringIO()):
            project, drain, elapsed = interrupt.rehearse(Path(tmp))
            self.assertEqual(project, PROJECT)
            self.assertLessEqual(drain, elapsed)
            commands = [call.args[0] for call in docker.call_args_list]
            self.assertEqual([cmd[3] for cmd in commands], ["ps", "network", "volume", "image"])
            for cmd in commands:
                self.assertEqual(cmd[:3], ["docker", "--host", "unix:///var/run/docker.sock"])
                self.assertEqual(cmd[-2], "--filter")
                self.assertEqual(cmd[-1], "label=" + (
                    "nolia.e2e=" if cmd[3] == "image" else "com.docker.compose.project=") + PROJECT)

    def test_only_accepts_interruption_with_verified_cleanup(self):
        self.simulate(CHILD)
        with self.assertRaisesRegex(RuntimeError, "unverified cleanup"):
            self.simulate(CHILD.replace("profile removed", "unexpected output"))

    def test_nonempty_inventory_fails_closed(self):
        with patch("subprocess.run", return_value=subprocess.CompletedProcess(
                [], 0, stdout=b"leftover")), self.assertRaisesRegex(RuntimeError, "inventory"):
            interrupt.inventory(PROJECT, Path.cwd())


if __name__ == "__main__":
    unittest.main()
