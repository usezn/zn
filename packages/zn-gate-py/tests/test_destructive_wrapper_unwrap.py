"""Wrappers that were missing from the unwrap tables, runuser -T (a flag) and the command strings of runuser, flock, script,
sg and su read like sh -c. The cases are shared with the Node package (fixtures/wrapper_unwrap_cases.json). Only the text is
checked: nothing is run."""

import json
from pathlib import Path

from zn_gate.destructive import check_command

FIXTURE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "wrapper_unwrap_cases.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


def _rule(cmd: str) -> str:
    r = check_command(cmd)
    return r.rule.replace("destructive:", "") if r.verdict == "block" else "allow"


def test_shared_unwrap_cases():
    assert len(CASES) >= 60
    for c in CASES:
        assert _rule(c["cmd"]) == c["rule"], c["cmd"]
