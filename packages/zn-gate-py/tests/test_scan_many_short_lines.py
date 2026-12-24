import argparse
import io
import json
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from zn_gate import cli


class _FakeTime:
    """The clock of the scan: every reading is `step` seconds after the one before; the rest is the real time module."""

    def __init__(self, step):
        self.now = 0.0
        self.step = step

    def monotonic(self):
        value = self.now
        self.now += self.step
        return value

    def __getattr__(self, name):
        return getattr(time, name)


def _scan(path, fmt="text", **kw):
    ns = argparse.Namespace(path=str(path), format=fmt, no_fail=kw.get("no_fail", False),
                            allow_partial=kw.get("allow_partial", False), include=None, exclude=None)
    buf = io.StringIO()
    with redirect_stdout(buf):
        code = cli.cmd_scan(ns)
    return code, buf.getvalue()


class ScanTimeLimitTest(unittest.TestCase):
    def _slow_scan(self, content, step=1.0):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "lines.txt"
            f.write_bytes(content)
            with mock.patch.object(cli, "time", _FakeTime(step)):
                return cli._scan_file(f)

    def test_the_limit_stops_at_the_first_check_after_it_and_says_what_was_not_checked(self):
        # The deadline is 10 s after the first reading; a check is made every 256 lines and each reading is 1 s later,
        # so the first check past the limit is the 11th one: line 2816.
        found = self._slow_scan(b"x\n" * 5000)
        limits = [v for v in found if v["type"] == "limit"]
        self.assertEqual(len(limits), 1)
        self.assertEqual(limits[0]["rule"], "scan:time_limit")
        self.assertEqual(limits[0]["line"], 2816)
        self.assertIn("longer than 10 seconds", limits[0]["reason"])
        self.assertIn("not checked", limits[0]["reason"])

    def test_blank_lines_do_not_get_past_the_time_limit(self):
        found = self._slow_scan((b"x\n" * 255 + b"\n") * 40)  # every 256th line is blank
        limits = [v for v in found if v["type"] == "limit"]
        self.assertEqual(len(limits), 1)
        self.assertEqual(limits[0]["line"], 2816)

    def test_a_scan_that_stays_within_the_limit_has_no_limit_finding(self):
        found = self._slow_scan(b"x\n" * 5000, step=0.0)
        self.assertEqual([v for v in found if v["type"] == "limit"], [])

    def test_a_small_file_is_scanned_whole_with_no_limit_finding(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "lines.txt"
            f.write_bytes(b"x\n" * 2000)
            found = cli._scan_file(f)
        self.assertEqual([v for v in found if v["type"] == "limit"], [])


class ScanReportsAnIncompleteFileTest(unittest.TestCase):
    def _dir(self, d):
        (Path(d) / "slow.txt").write_bytes(b"x\n" * 5000)
        (Path(d) / "ok.md").write_text("hello there, nothing to see\n")

    def test_exit_3_in_every_format_and_the_file_is_not_a_threat(self):
        with tempfile.TemporaryDirectory() as d:
            self._dir(d)
            with mock.patch.object(cli, "time", _FakeTime(1.0)):
                code, out = _scan(d)
                self.assertEqual(code, 3)
                self.assertIn("scan is incomplete", out)
                self.assertIn("slow.txt", out)
                self.assertNotIn("threat vectors", out)
                self.assertNotIn("are clean", out)
                code, out = _scan(d, "github")
                self.assertEqual(code, 3)
                self.assertIn("::warning title=Incomplete scan::", out)
                self.assertIn("::notice file=", out)
                self.assertNotIn("::error", out)
                code, out = _scan(d, "json")
                self.assertEqual(code, 3)
                data = json.loads(out)
                self.assertTrue(data["incomplete"])
                self.assertEqual(data["total_threats"], 0)
                self.assertEqual(data["total_files"], 1)
                self.assertEqual(len(data["skipped"]), 1)
                self.assertIn("not checked", data["skipped"][0]["reason"])

    def test_allow_partial_accepts_it_and_no_fail_always_exits_0(self):
        with tempfile.TemporaryDirectory() as d:
            self._dir(d)
            with mock.patch.object(cli, "time", _FakeTime(1.0)):
                code, out = _scan(d, allow_partial=True)
                self.assertEqual(code, 0)
                self.assertIn("Partial coverage accepted", out)
                code, _ = _scan(d, no_fail=True)
                self.assertEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
