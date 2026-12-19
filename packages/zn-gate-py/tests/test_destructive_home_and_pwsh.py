"""A folder named by $PWD, ${PWD}, ~+ (the folder the line has reached), $OLDPWD, ~- (the previous folder, not tracked) and
~user / ~root (that user's home) is read like the same folder written another way. A download piped to pwsh or pwsh-preview is a
download piped to a shell, and pwsh-preview is read as PowerShell. The cases are shared with the Node package
(fixtures/home_pwsh_cases.json). Only the text is checked: nothing is run."""

import json
from pathlib import Path

from zn_gate.destructive import check_command

FIXTURE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "home_pwsh_cases.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


def _rule(cmd: str) -> str:
    r = check_command(cmd)
    return r.rule.replace("destructive:", "") if r.verdict == "block" else "allow"


def test_shared_home_and_pwsh_cases():
    assert len(CASES) >= 60
    for c in CASES:
        assert _rule(c["cmd"]) == c["rule"], c["cmd"]
