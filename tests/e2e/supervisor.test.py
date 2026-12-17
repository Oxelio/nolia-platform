"""Synthetic children only: no Docker socket, browser, or system PID scan."""

import os
from pathlib import Path
import signal
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
from supervisor import children, supervise  # noqa: E402

# A detached, uncooperative child which cannot linger beyond the test budget.
LEAF = """
import os, signal, sys, time
from pathlib import Path
signal.signal(signal.SIGTERM,signal.SIG_IGN)
Path(sys.argv[1]).write_text(str(os.getpid()))
time.sleep(12)
"""

PARENT = """
import os, subprocess, sys, time
from pathlib import Path
path = Path(sys.argv[1])
path.write_text(str(os.getpid()))
child = subprocess.Popen([sys.executable, "-c",sys.argv[2],str(path)+"-child"],start_new_session=True)
deadline = time.monotonic()+3
while not Path(str(path)+"-child").exists() and time.monotonic()<deadline:
    time.sleep(0.01)
if sys.argv[3]!="exit":
    time.sleep(12)
"""


class SupervisorTest(unittest.TestCase):
    def run_tree(self, mode):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "main"
            leaf = Path(tmp) / "main-child"

            def synthetic_children():
                # On minimal kernels replace only the procfs list, never the
                # kernel's own child-ownership check, signaling, or waitpid.
                return [int(p.read_text()) for p in (path, leaf) if p.exists() and p.stat().st_size]

            try:
                children()
                owned = children
            except FileNotFoundError:
                print("Synthetic child list: procfs children unavailable", flush=True)
                owned = synthetic_children
            interrupted = False
            sleep = time.sleep

            def tick(delay):
                nonlocal interrupted
                if mode == "interrupt" and not interrupted and leaf.exists() and leaf.stat().st_size:
                    # Run synchronously in the supervisor, never target a parent PID.
                    signal.raise_signal(signal.SIGTERM)
                    interrupted = True
                sleep(delay)

            with patch("supervisor.time.sleep", tick):
                status = supervise(
                    [sys.executable, "-c", PARENT, str(path), LEAF, mode],
                    1 if mode == "timeout" else 6,
                    owned,
                )
            self.assertEqual(interrupted, mode == "interrupt")
            self.assertEqual(status, 0 if mode == "exit" else 1)
            self.assertTrue(path.is_file() and leaf.is_file())
            with self.assertRaises(ChildProcessError):
                os.waitpid(-1,os.WNOHANG)
            for p in (path,leaf):
                self.assertFalse(Path("/proc",p.read_text()).exists())

    def test_interruption(self):
        self.run_tree("interrupt")

    def test_timeout(self):
        self.run_tree("timeout")

    def test_normal_parent_exit(self):
        self.run_tree("exit")


if __name__ == "__main__":
    unittest.main()
