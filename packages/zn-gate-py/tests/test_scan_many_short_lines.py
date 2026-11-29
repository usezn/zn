import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from zn_gate import cli


class ScanManyShortLinesTest(unittest.TestCase):
    def test_a_million_short_lines_finish_in_seconds_and_say_what_was_not_checked(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "lines.txt"
            f.write_text("x\n" * 1000000)
            t = time.monotonic()
            with mock.patch.object(cli, "_SCAN_FILE_SECONDS", 2.0):
                found = cli._scan_file(f)
            took = time.monotonic() - t
        self.assertLess(took, 15, "took %.1f s" % took)
        limits = [v for v in found if v["type"] == "limit"]
        self.assertEqual(len(limits), 1)
        self.assertEqual(limits[0]["rule"], "scan:time_limit")
        self.assertIn("not checked", limits[0]["reason"])

    def test_a_small_file_is_scanned_whole_with_no_limit_finding(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "lines.txt"
            f.write_text("x\n" * 2000)
            found = cli._scan_file(f)
        self.assertEqual([v for v in found if v["type"] == "limit"], [])


if __name__ == "__main__":
    unittest.main()
