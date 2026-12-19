"""The zn folder and the credential files named in a spelling the gates read the same way (POSIX dot segments, repeated
slashes, a quoted home variable, a macOS home, a home with a space; Windows home variables, short names, streams and
trailing spaces; shell patterns) must get the same verdict from the Python evaluator and from the Node policy in
packages/zn-gate.

The Node side is printed as JSON by packages/zn-gate/test/helpers/export_zn_folder_forms.js for the cases in
packages/zn-gate/test/fixtures/zn_folder_forms.json. A case with a "platform" runs as that platform (the Python side with
sys.platform set, the Node side with the Windows path module); a case with a "node_since" is compared with Node only when
the installed Node policy is at least that version. Fictitious users and paths; nothing is read or run. The Node comparison
is skipped with a message when `node` or the monorepo is missing (for example when testing an sdist); the Python verdicts
are checked against the fixture either way.
"""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from zn_gate import rules
from zn_gate.rules import evaluate

NODE_PKG = Path(__file__).resolve().parents[2] / "zn-gate"
EXPORT_SCRIPT = NODE_PKG / "test" / "helpers" / "export_zn_folder_forms.js"
CASES_FILE = NODE_PKG / "test" / "fixtures" / "zn_folder_forms.json"


def _cases():
    if not CASES_FILE.is_file():
        raise unittest.SkipTest("packages/zn-gate is not next to this package: skipping the zn folder spelling parity check")
    return json.loads(CASES_FILE.read_text(encoding="utf8"))["cases"]


def _python_refuses(case):
    sys.platform = case.get("platform", "linux")
    rules._eval_cache.clear()
    return evaluate(case["command"]).verdict == "block"


class ZnFolderPathFormsParityTest(unittest.TestCase):
    def setUp(self):
        self._platform = sys.platform

    def tearDown(self):
        sys.platform = self._platform
        rules._eval_cache.clear()

    def test_python_verdicts_match_the_fixture(self):
        for c in _cases():
            with self.subTest(command=c["command"], platform=c.get("platform", "linux")):
                self.assertEqual(_python_refuses(c), c["refuse"])

    def test_python_verdicts_match_node(self):
        node = shutil.which("node")
        if node is None:
            self.skipTest("node is not installed: skipping the Node.js/Python parity check")
        cases = _cases()
        with tempfile.TemporaryDirectory() as empty:
            out = subprocess.run([node, str(EXPORT_SCRIPT)], cwd=empty, check=True, capture_output=True, timeout=120).stdout
        js = json.loads(out.decode("utf8"))
        self.assertEqual(len(js), len(cases))
        for c, j in zip(cases, js, strict=True):
            with self.subTest(command=c["command"], platform=c.get("platform", "linux")):
                if c.get("node_since") and j["policy_version"] < c["node_since"]:
                    continue  # the installed Node policy predates the rule this case checks
                self.assertEqual(j["refuse"], c["refuse"], "Node differs from the fixture")
                self.assertEqual(_python_refuses(c), j["refuse"], "Python differs from Node")


if __name__ == "__main__":
    unittest.main()
