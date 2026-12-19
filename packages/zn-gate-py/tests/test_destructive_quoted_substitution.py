"""A command substitution inside double quotes ("$(...)") is read as a command of its own, and the same decision applies to the
whole line; a variable set earlier on the line is filled in. One that cannot be read (not closed, nested more than three deep) is
refused, and harmless substitutions stay allowed. The cases are shared with the Node package
(fixtures/quoted_subst_cases.json). Only the text is checked: nothing is run."""

import json
from pathlib import Path

from zn_gate.destructive import check_command

FIXTURE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "quoted_subst_cases.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


def _rule(cmd: str) -> str:
    r = check_command(cmd)
    return r.rule.replace("destructive:", "") if r.verdict == "block" else "allow"


def test_shared_quoted_substitution_cases():
    assert len(CASES) >= 40
    for c in CASES:
        assert _rule(c["cmd"]) == c["rule"], c["cmd"]
