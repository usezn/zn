"""
Every command of the Python CLI, run the way a CI job or an agent runs it: standard input closed,
no terminal, CI=true, NO_COLOR=1, TERM=dumb, a throwaway home and a 10 second limit.
No command may wait for input, print colour codes or a progress bar, or end with a code the
exit-code page does not list.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

_SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src")

# (arguments, expected exit code, output is one JSON document)
CASES = [
    (["version"], 0, False),
    (["--help"], 0, False),
    (["test", "hello"], 0, False),
    (["test"], 2, False),
    (["analyze", "hello", "--local-only"], 0, True),
    (["analyze"], 2, False),
    (["scan", "."], 0, False),
    (["scan", ".", "--format", "json"], 0, True),
    (["scan", "no-such-folder"], 1, False),
    (["evidence"], 0, False),
    (["evidence", "--verify"], 0, False),
    (["status"], 0, False),
    (["stats", "--json"], 0, True),
    (["check"], 0, False),
    (["reach", "--history", "--json"], 0, True),
    (["audit"], 2, False),
    (["init"], 2, False),
    (["help"], 2, False),
]


def _run(args, cwd, home):
    env = {
        "PATH": os.environ.get("PATH", ""),
        "PYTHONPATH": _SRC,
        "HOME": home,
        "USERPROFILE": home,
        "CI": "true",
        "NO_COLOR": "1",
        "TERM": "dumb",
        "PYTHONIOENCODING": "utf-8",
    }
    return subprocess.run(
        [sys.executable, "-m", "zn_gate", *args],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        env=env,
        cwd=cwd,
        timeout=10,
    )


class TestCommandsWithoutATerminal(unittest.TestCase):
    def test_every_command_finishes_without_input_and_prints_plain_text(self):
        for args, code, is_json in CASES:
            with self.subTest(args=args), tempfile.TemporaryDirectory() as home, tempfile.TemporaryDirectory() as cwd:
                with open(os.path.join(cwd, "a.md"), "w", encoding="utf-8") as fh:
                    fh.write("hello\n")
                proc = _run(args, cwd, home)
                self.assertEqual(proc.returncode, code, proc.stdout + proc.stderr)
                out = proc.stdout + proc.stderr
                self.assertNotIn("\x1b[", out)
                self.assertNotIn("\r", out)
                self.assertNotIn("Traceback", out)
                if is_json:
                    json.loads(proc.stdout)


if __name__ == "__main__":
    unittest.main()
