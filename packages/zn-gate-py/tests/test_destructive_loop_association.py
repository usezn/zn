"""losetup that associates a block device is a disk overwrite, like dd of=/dev/sda (same device set, same path normalisation). A
loop device with a file behind it, detach and listing stay allowed, and a write to /dev/loopN keeps its existing reading. The
cases are shared with the Node package (fixtures/loop_association_cases.json). Only the text is checked: nothing is run."""

import json
from pathlib import Path

from zn_gate.destructive import check_command

FIXTURE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "loop_association_cases.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


def _rule(cmd: str) -> str:
    r = check_command(cmd)
    return r.rule.replace("destructive:", "") if r.verdict == "block" else "allow"


def test_shared_loop_association_cases():
    assert len(CASES) >= 25
    for c in CASES:
        assert _rule(c["cmd"]) == c["rule"], c["cmd"]
