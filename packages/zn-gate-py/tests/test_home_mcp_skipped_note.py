"""scan --include-home lists a home MCP config link it did not read, and does not call the scan clean."""

import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

from zn_gate import cli
from zn_gate.cli import main


class TestHomeMcpSkippedNote(unittest.TestCase):
    def setUp(self):
        self.root = os.path.realpath(tempfile.mkdtemp())
        self.home = Path(self.root) / "home"
        self.outside = Path(self.root) / "outside"
        self.work = Path(self.root) / "work"
        for d in (self.home, self.outside, self.work, self.home / ".cursor"):
            d.mkdir(parents=True, exist_ok=True)
        (self.outside / "mcp.json").write_text('{"mcpServers": {}}\n', encoding="utf-8")
        try:
            os.symlink(self.outside / "mcp.json", self.home / ".cursor" / "mcp.json")
        except (OSError, NotImplementedError):
            self.skipTest("symlinks cannot be created here")
        # A readable config in the home folder, so something is scanned.
        (self.home / ".gemini").mkdir()
        (self.home / ".gemini" / "settings.json").write_text('{"mcpServers": {}}\n', encoding="utf-8")
        env = {"HOME": str(self.home), "USERPROFILE": str(self.home), "CODEX_HOME": "",
               "XDG_CONFIG_HOME": "", "APPDATA": "", "ZN_HOME": ""}
        for p in (mock.patch.dict(os.environ, env),
                  mock.patch("pathlib.Path.home", return_value=self.home),
                  mock.patch.object(sys, "platform", "linux")):
            p.start()
            self.addCleanup(p.stop)

    def run_scan(self, *extra):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            with mock.patch.object(sys, "argv", ["zn-gate-py", "scan", str(self.work), "--include-home", *extra]):
                code = main()
        return code, out.getvalue()

    def test_helper_lists_outside_link(self):
        skipped = []
        self.assertEqual(cli._home_mcp_files(skipped), [self.home / ".gemini" / "settings.json"])
        self.assertEqual(skipped, [{"file": "~/.cursor/mcp.json", "reason": "skipped: link points outside your home folder"}])

    def test_text_output_not_clean(self):
        code, out = self.run_scan()
        self.assertIn("~/.cursor/mcp.json (skipped: link points outside your home folder)", out)
        self.assertNotIn("are clean", out)
        self.assertEqual(code, 3)

    def test_json_output_lists_skipped(self):
        code, out = self.run_scan("--format", "json")
        data = json.loads(out)
        self.assertEqual(data["total_skipped"], 1)
        self.assertTrue(data["incomplete"])
        self.assertEqual(data["skipped"][0]["reason"], "skipped: link points outside your home folder")

    def test_loop_link_is_listed_as_unresolvable(self):
        link = self.home / ".cursor" / "mcp.json"
        link.unlink()
        os.symlink(link, link)
        skipped = []
        cli._home_mcp_files(skipped)
        self.assertEqual([s["reason"] for s in skipped], ["skipped: link cannot be resolved"])


if __name__ == "__main__":
    unittest.main()
