"""Invalid UTF-8 bytes, overlong encodings, lone surrogates and NUL bytes in a command or a path never hide a protected
path or a destructive command, and ordinary non-ASCII names stay allowed. Shares
packages/zn-gate/test/fixtures/non_utf8_decision_parity.json with packages/zn-gate/test/non_utf8_decision_parity.test.js.
Static checks only: nothing is run and no real path is read."""

import base64
import json
from pathlib import Path

import pytest

from zn_gate.destructive import check_command
from zn_gate.guard import check_tool_call

FIXTURE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "non_utf8_decision_parity.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf8"))["cases"] if FIXTURE.is_file() else None

pytestmark = pytest.mark.skipif(CASES is None, reason="packages/zn-gate is not next to this package")


def text_of(c):
    return base64.b64decode(c["b64"]).decode("utf-8", "replace") if "b64" in c else c["text"]


def refused(c):
    s = text_of(c)
    shell = c["tool"].lower() == "bash"
    arguments = {"command": s} if shell else {"file_path": s, "content": "x"}
    if check_tool_call(c["tool"], arguments).verdict == "block":
        return True
    return shell and check_command(s).verdict == "block"


@pytest.mark.parametrize("case", [c for c in CASES or [] if c["expect"] == "block"], ids=lambda c: c["id"])
def test_malformed_text_that_could_hide_a_protected_path_or_a_destructive_command_is_refused(case):
    assert refused(case)


@pytest.mark.parametrize("case", [c for c in CASES or [] if c["expect"] == "allow"], ids=lambda c: c["id"])
def test_ordinary_non_ascii_names_and_a_stray_byte_in_an_unprotected_name_are_allowed(case):
    assert not refused(case)
