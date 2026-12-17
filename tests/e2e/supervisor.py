"""Linux-only subreaper for one fixture launch, including detached browsers."""

import ctypes
import os
from pathlib import Path
import signal
import sys
import time

PR_SET_CHILD_SUBREAPER = 36


def children():
    # Only this single-threaded supervisor's own children. Never scan host PIDs.
    path = Path(f"/proc/self/task/{os.getpid()}/children")
    return [int(value) for value in path.read_text().split()]


def enable():
    if sys.version_info < (3, 9):
        raise RuntimeError("Python 3.9+ required")
    if ctypes.CDLL(None).prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        raise RuntimeError("Subreaper unavailable")


def terminate(candidates, sig):
    for pid in candidates:
        try:
            # Do not signal a stale PID. Only direct children can be waited on.
            # WNOWAIT also prevents PID reuse between this check and kill.
            flags = os.WNOHANG | os.WEXITED | os.WNOWAIT
            if pid > 0 and os.waitid(os.P_PID, pid, flags) is None:
                os.kill(pid, sig)
        except (ChildProcessError, ProcessLookupError):
            continue


def supervise(command, timeout, owned=children):
    stopped = False

    def stop(*_):
        nonlocal stopped
        stopped = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    enable()
    owned()  # Require enumeration before spawning any process.
    if not command:
        return 0
    deadline = time.monotonic() + timeout
    main = os.posix_spawn(command[0], command, os.environ, file_actions=[
        (os.POSIX_SPAWN_OPEN, 1, os.devnull, os.O_WRONLY, 0),
    ])
    result = None
    draining = None
    while True:
        now = time.monotonic()
        if now >= deadline:
            stopped = True
        try:
            pid, status = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            # Only ECHILD proves that detached descendants have also exited.
            if stopped or result is None or result < 0:
                return 1
            return result
        if pid == main:
            result = os.waitstatus_to_exitcode(status)
        if stopped or result is not None:
            if draining is None:
                draining = now
            if now - draining >= 5:
                raise TimeoutError("Process cleanup unverified")
            # As each parent exits, detached children are reparented here.
            terminate(owned(), signal.SIGTERM if now - draining < 2 else signal.SIGKILL)
        if not pid:
            time.sleep(0.025)


if __name__ == "__main__":
    code = supervise(sys.argv[2:], float(sys.argv[1]))
    print("drained")
    sys.exit(code)
