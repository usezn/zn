"""The zn state folder written with Unicode spaces, fullwidth characters or look-alike letters is refused, and cmd deletes
with upper-case switches in the project are not. Shares packages/zn-gate/test/fixtures/zn_state_delete_parity.json with
packages/zn-gate/test/zn_state_delete_parity.test.js. Static checks only: nothing is run and no real path is read."""

import json
from pathlib import Path

import pytest

from zn_gate.destructive import check_command
from zn_gate.guard import check_tool_call

FIXTURE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "zn_state_delete_parity.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf8")) if FIXTURE.is_file() else None

pytestmark = pytest.mark.skipif(CASES is None, reason="packages/zn-gate is not next to this package")


def refused(cmd):
    return check_tool_call("PowerShell", {"command": cmd}).verdict == "block" or check_command(cmd).verdict == "block"


@pytest.mark.parametrize("cmd", CASES["block"] if CASES else [])
def test_zn_state_folder_in_a_unicode_spelling_is_refused(cmd):
    assert refused(cmd), ascii(cmd)


@pytest.mark.parametrize("cmd", CASES["allow"] if CASES else [])
def test_project_relative_delete_or_read_is_allowed(cmd):
    assert not refused(cmd), ascii(cmd)
