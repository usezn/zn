"""Links and the Python guard: path:sensitive_file reads the path text and never the file system.

The Node.js hook resolves symbolic links and compares hard links by inode (packages/zn-gate/test/policy_links.test.js).
This package has no hook layer: check_tool_call judges the text of an argument, so a protected file reached through a link
with an innocent name is seen only when the text names the protected place. The test fixes that limit with real links in
a temporary home folder (fake contents), so a change to it is deliberate.
"""

import os
import tempfile
import unittest
from pathlib import Path

from zn_gate import check_tool_call

RULE = "path:sensitive_file"


@unittest.skipIf(os.name == "nt", "POSIX links")
class TestLinksAreText(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.home = Path(self._tmp.name).resolve() / "home"
        (self.home / ".ssh").mkdir(parents=True)
        (self.home / "proj").mkdir()
        self.key = self.home / ".ssh" / "id_ed25519"
        self.key.write_text("FAKE-KEY-NOT-REAL\n")
        self.proj = self.home / "proj"

    def verdict(self, path):
        return {tool: check_tool_call(tool, args).rule == RULE
                for tool, args in (("read_file", {"path": str(path)}), ("shell", {"command": "cat " + str(path)}))}

    def test_names_that_say_the_protected_place_are_blocked(self):
        (self.proj / "docs").symlink_to(self.home / ".ssh")
        self.assertEqual(self.verdict(self.key), {"read_file": True, "shell": True})
        self.assertEqual(self.verdict(self.proj / "docs" / ".." / ".ssh" / "id_ed25519"), {"read_file": True, "shell": True})

    def test_innocent_names_are_not_followed(self):
        # Limit, same as the Rust gateway: no file system access in the text rule. The Node.js hook blocks all of these.
        (self.proj / "notes.txt").symlink_to(self.key)
        (self.proj / "docs").symlink_to(self.home / ".ssh")
        os.link(self.key, self.proj / "copy.txt")
        for p in (self.proj / "notes.txt", self.proj / "docs" / "id_ed25519", self.proj / "copy.txt"):
            with self.subTest(path=p.name):
                self.assertEqual(self.verdict(p), {"read_file": False, "shell": False})
