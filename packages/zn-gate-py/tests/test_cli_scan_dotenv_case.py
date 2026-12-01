"""
`zn-gate scan` reads .env files whatever the case of the name, and reports a linked .env instead of skipping it in silence.
Secrets are invented values assembled at runtime.
"""

import argparse
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout

from zn_gate.cli import cmd_scan

FAKE_AWS = "AKIA" + "ZNTESTFAKE" + "000000"


def _scan(path):
    buf = io.StringIO()
    with redirect_stdout(buf):
        code = cmd_scan(argparse.Namespace(path=path, exclude=None, include=None, format="json", no_fail=False))
    return code, json.loads(buf.getvalue())


class ScanDotenvCaseTests(unittest.TestCase):
    def test_upper_case_dotenv_is_scanned(self):
        for name in (".ENV", ".Env", ".ENV.local"):
            with tempfile.TemporaryDirectory() as d:
                with open(os.path.join(d, name), "w", encoding="utf-8") as f:
                    f.write("KEY=" + FAKE_AWS + "\n")
                code, out = _scan(d)
                self.assertEqual(code, 1, name)
                self.assertTrue(out["threats"], name)

    def test_linked_dotenv_is_reported_not_followed(self):
        if not hasattr(os, "symlink"):
            self.skipTest("no symbolic links")
        with tempfile.TemporaryDirectory() as outside, tempfile.TemporaryDirectory() as d:
            target = os.path.join(outside, "real.txt")
            with open(target, "w", encoding="utf-8") as f:
                f.write("KEY=" + FAKE_AWS + "\n")
            try:
                os.symlink(target, os.path.join(d, ".ENV"))
            except OSError:
                self.skipTest("cannot create links here")
            code, out = _scan(d)
            self.assertEqual(out["threats"], [])
            self.assertEqual(code, 3)
            self.assertIn(".ENV", json.dumps(out))


if __name__ == "__main__":
    unittest.main()
