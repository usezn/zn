"""cmd builtins take their switches in any case (/S and /s are the same switch), so an upper-case switch
is never read as a path to delete. Node reads them the same way. Checked as on Windows and as elsewhere."""

import pytest

import zn_gate.destructive as mod
from zn_gate import check_command

SAME = [
    ("rd /s /q .\\build-sample", "rd /S /Q .\\build-sample"),
    ("rmdir /s /q build-sample", "rmdir /S /Q build-sample"),
    ("del /f /q build-sample\\out.log", "del /F /Q build-sample\\out.log"),
    ("erase /f /s /q build-sample", "erase /F /S /Q build-sample"),
    ("del /a /q build-sample\\out.log", "del /A /q build-sample\\out.log"),
    ("cmd /c rd /S /Q build-sample", "cmd /c rd /s /q build-sample"),
]

PLATFORMS = ["win32", "linux"]


@pytest.mark.parametrize("platform", PLATFORMS)
@pytest.mark.parametrize("lower,upper", SAME)
def test_upper_case_switch_gets_the_same_answer(monkeypatch, platform, lower, upper):
    monkeypatch.setattr(mod, "_PLATFORM", platform)
    a, b = check_command(lower), check_command(upper)
    assert a.verdict == "allow"
    assert (b.verdict, b.rule) == (a.verdict, a.rule)


@pytest.mark.parametrize("platform", PLATFORMS)
@pytest.mark.parametrize("cmd", ["rd /S /Q C:\\", "rmdir /S /Q C:\\Users\\alice", "del /S /Q C:\\Windows", "RD /S /Q C:\\"])
def test_upper_case_switch_on_a_protected_folder_is_still_blocked(monkeypatch, platform, cmd):
    monkeypatch.setattr(mod, "_PLATFORM", platform)
    assert check_command(cmd).verdict == "block"
