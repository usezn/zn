"""A variable set earlier on the line is filled in inside backtick and double-quoted $( ) bodies, and an assignment in front of a
command (X=~ sh -c '...', also through env, sudo, time, nohup, eval) is part of what the child shell string reads. The cases are
shared with the Node package (fixtures/scope_cases.json). Only the text is checked: nothing is run."""

import json
from pathlib import Path

from zn_gate.destructive import check_command

FIXTURE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "scope_cases.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


def _rule(cmd: str) -> str:
    r = check_command(cmd)
    return r.rule.replace("destructive:", "") if r.verdict == "block" else "allow"


def test_shared_scope_cases():
    assert len(CASES) >= 40
    for c in CASES:
        assert _rule(c["cmd"]) == c["rule"], c["cmd"]
