"""Unicode white space is read the same by the Node.js and Python command checks (twin of the Node.js test)."""

import json
from pathlib import Path

import pytest

from zn_gate.destructive import check_command

TABLE = json.loads(
    (Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "destructive_unicode_spaces.json").read_text(encoding="utf-8")
)
SPACES = [chr(int(h, 16)) for h in TABLE["spaces"]]


@pytest.mark.parametrize("space", SPACES, ids=lambda s: "U+%04x" % ord(s))
def test_unicode_space_does_not_hide_a_blocked_command(space):
    for case in TABLE["blocked"]:
        text = case["cmd"].replace("{S}", space)
        assert check_command(text).rule == case["rule"], (hex(ord(space)), case["cmd"])


@pytest.mark.parametrize("space", SPACES, ids=lambda s: "U+%04x" % ord(s))
def test_unicode_space_in_an_ordinary_command_stays_allowed(space):
    for cmd in TABLE["allowed"]:
        text = cmd.replace("{S}", space)
        assert check_command(text).verdict == "allow", (hex(ord(space)), cmd)
