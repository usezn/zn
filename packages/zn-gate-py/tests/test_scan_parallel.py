"""A large scan is read by several processes and reports exactly what one process reports."""
import argparse
import io
import os
import shutil
import tempfile
import unittest
from contextlib import redirect_stdout

from zn_gate import cli
from zn_gate.cli import cmd_scan

_FAKE = "aws_access_key_id = " + "AKIA" + "IOSFODNN7EXAMPLE"


def _run(path, fmt):
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = cmd_scan(argparse.Namespace(path=path, exclude=None, include=None, format=fmt, no_fail=False))
    return rc, buf.getvalue()


class ParallelScanTests(unittest.TestCase):
    def test_parallel_report_equals_single_process_report(self):
        d = tempfile.mkdtemp()
        try:
            for i in range(40):
                sub = os.path.join(d, "src", "d%02d" % (i % 5))
                os.makedirs(sub, exist_ok=True)
                with open(os.path.join(sub, "f%02d.txt" % i), "w", encoding="utf-8") as f:
                    f.write("hello %d\n" % i + (_FAKE + "\n" if i % 7 == 0 else ""))
            os.makedirs(os.path.join(d, "node_modules", "p"))
            with open(os.path.join(d, "node_modules", "p", "x.txt"), "w") as f:
                f.write(_FAKE + "\n")
            old_min, old_workers = cli._PARALLEL_MIN_FILES, cli._scan_workers
            try:
                cli._PARALLEL_MIN_FILES = 10 ** 9
                serial = {fmt: _run(d, fmt) for fmt in ("json", "text")}
                cli._PARALLEL_MIN_FILES = 2
                cli._scan_workers = lambda: 2
                parallel = {fmt: _run(d, fmt) for fmt in ("json", "text")}
            finally:
                cli._PARALLEL_MIN_FILES, cli._scan_workers = old_min, old_workers
            self.assertEqual(serial, parallel)
            self.assertEqual(serial["json"][0], 1)
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
