"""cmd builtins take their switches in any case (/S and /s are the same switch), so an upper-case switch
is never read as a path to delete. Node reads them the same way. Checked as on Windows and as elsewhere."""

import json
from pathlib import Path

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


# Look-alike letters: U+017F (long s) folds to s, U+212A (Kelvin sign) folds to k. The two readers take the
# strict side. A word is dropped as a switch only when it is plain ASCII, so a look-alike is never hidden from the
# path checks; a look-alike that folds to a recursive switch still counts as recursive, because the shell may fold it.
@pytest.mark.parametrize("word", ["/\u017f", "/\u212a"])
def test_look_alike_is_not_dropped_as_a_switch(word):
    assert not mod._is_cmd_flag(word, "del")


@pytest.mark.parametrize("word", ["/\u017f", "-recur\u017fe"])
def test_look_alike_of_a_recursive_switch_counts_as_recursive(word):
    assert mod._recursive_flag(word, "rd")


@pytest.mark.parametrize("word", ["/\u212a", "-\u212a", "-\u017f"])
def test_look_alike_of_another_letter_is_not_recursive(word):
    assert not mod._recursive_flag(word, "rd")


@pytest.mark.parametrize("platform", PLATFORMS)
@pytest.mark.parametrize("switch", ["/s", "/S", "/\u017f"])
def test_recursive_delete_of_a_drive_is_blocked_in_every_spelling(monkeypatch, platform, switch):
    monkeypatch.setattr(mod, "_PLATFORM", platform)
    assert check_command("rd " + switch + " /q C:\\").verdict == "block"


LOOKALIKES = json.loads(
    (Path(__file__).parents[2] / "zn-gate/test/fixtures/recursive_flag_lookalikes.json").read_text(encoding="utf-8")
)["cases"]


# The same cases run in Node (packages/zn-gate/test/recursive_flag_lookalikes.test.js).
@pytest.mark.parametrize("case", LOOKALIKES, ids=lambda c: ascii(c["command"]))
def test_shared_look_alike_cases(case):
    assert check_command(case["command"]).verdict == case["verdict"]
