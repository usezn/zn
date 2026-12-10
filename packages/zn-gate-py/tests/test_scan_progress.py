"""`zn-gate scan` shows progress on stderr only when stderr is a terminal. Everything else stays as it was."""
import argparse
import io
import os
import shutil
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

from zn_gate.cli import cmd_scan
from zn_gate.scan_progress import ScanProgress


class _Stream(io.StringIO):
    def __init__(self, tty):
        super().__init__()
        self._tty = tty

    def isatty(self):
        return self._tty


class ScanProgressTests(unittest.TestCase):
    def test_terminal_gets_throttled_progress_and_final_count(self):
        stream = _Stream(True)
        now = [1000.0]
        with mock.patch.dict(os.environ, {"TERM": "xterm"}):
            p = ScanProgress(stream, clock=lambda: now[0])
            p.searching()
            p.update(0, 10, 0)
            now[0] += 0.05
            p.update(1, 10, 0)
            now[0] += 0.3
            p.update(5, 10, 2)
            now[0] += 1.15
            p.finish(10, 2)
        text = stream.getvalue()
        self.assertIn("\rLooking for files to scan...", text)
        self.assertIn("\rScanning: 0 of 10 files, 0 finding(s)", text)
        self.assertNotIn("Scanning: 1 of 10", text)
        self.assertIn("\rScanning: 5 of 10 files, 2 finding(s)", text)
        self.assertTrue(text.endswith("Scanned 10 file(s), 2 finding(s) in 1.5 s\n"))

    def test_no_output_without_a_terminal_or_on_a_dumb_one(self):
        for tty, term in ((False, "xterm"), (True, "dumb")):
            stream = _Stream(tty)
            with mock.patch.dict(os.environ, {"TERM": term}):
                p = ScanProgress(stream)
                p.searching()
                p.update(1, 2, 0)
                p.finish(2, 0)
            self.assertEqual(stream.getvalue(), "")

    def test_scan_output_is_the_same_with_and_without_a_terminal(self):
        d = tempfile.mkdtemp()
        try:
            for i in range(30):
                with open(os.path.join(d, f"f{i}.md"), "w", encoding="utf-8") as f:
                    f.write(f"hello {i}\n")
            for fmt in ("text", "json", "github"):
                outs = []
                for tty in (False, True):
                    out, err = io.StringIO(), _Stream(tty)
                    with mock.patch.dict(os.environ, {"TERM": "xterm"}), redirect_stdout(out), redirect_stderr(err):
                        cmd_scan(argparse.Namespace(path=d, exclude=None, include=None, format=fmt, no_fail=False))
                    outs.append((out.getvalue(), err.getvalue()))
                self.assertEqual(outs[0][0], outs[1][0], fmt)
                self.assertEqual(outs[0][1], "", fmt)
                self.assertIn("Scanned 30 file(s), 0 finding(s) in ", outs[1][1], fmt)
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
