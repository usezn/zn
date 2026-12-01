"""A ${IFS} or cmd-caret reading that hits a limit is refused, not allowed: the plain reading of the same line
does not reach the limit, so only the folded reading can overflow. A caret is an escape only for cmd, and the
brace alternatives of one line share a work budget. Fictitious commands; nothing is run."""
import json

import pytest

from zn_gate.destructive import check_command


def _nest(prefix, sep, depth):
    cmd = "echo hi"
    for _ in range(depth):
        cmd = prefix + sep + "-c" + sep + json.dumps(cmd)
    return cmd


@pytest.mark.parametrize("prefix,sep", [("sh", "${IFS}"), ("s^h", " ")])
def test_folded_reading_past_the_depth_limit_is_refused(monkeypatch, prefix, sep):
    import zn_gate.destructive as mod

    monkeypatch.setattr(mod, "_PLATFORM", "win32")
    r = check_command(_nest(prefix, sep, 4))
    assert r.verdict == "block"
    assert r.rule == "destructive:too_many_commands"


@pytest.mark.parametrize("prefix,sep", [("sh", "${IFS}"), ("s^h", " ")])
def test_folded_reading_within_the_limit_stays_allowed(monkeypatch, prefix, sep):
    import zn_gate.destructive as mod

    monkeypatch.setattr(mod, "_PLATFORM", "win32")
    assert check_command(_nest(prefix, sep, 2)).verdict == "allow"


@pytest.mark.parametrize("cmd", ["echo${IFS}hi", "ec^ho hi"])
def test_an_overflow_from_a_folded_reading_is_returned(monkeypatch, cmd):
    import zn_gate.destructive as mod

    monkeypatch.setattr(mod, "_PLATFORM", "win32")
    real = mod._analyze_text

    def limited(text, *args, **kwargs):
        # only the folded reading (not the line as written) reaches a limit
        return real(text, *args, **kwargs) if text == cmd else mod._OVERFLOW

    monkeypatch.setattr(mod, "_analyze_text", limited)
    assert mod._analyze(cmd) == mod._OVERFLOW


def test_a_caret_is_an_escape_only_for_cmd(monkeypatch):
    import zn_gate.destructive as mod

    monkeypatch.setattr(mod, "_PLATFORM", "linux")
    assert check_command("r^m -rf /").verdict == "allow"
    assert check_command("./r^m -rf /").verdict == "allow"
    assert check_command('cmd /c "r^m -rf /"').verdict == "block"
    monkeypatch.setattr(mod, "_PLATFORM", "win32")
    assert check_command("r^m -rf /").verdict == "block"


def test_many_brace_words_spend_a_shared_budget_and_are_refused():
    r = check_command("echo " + " ".join("{a%d,b,c}" % i for i in range(1500)))
    assert r.verdict == "block"
    assert r.rule == "destructive:too_many_commands"
    for ok in ["echo {a,b,c}", "mkdir -p src/{lib,test}", "ls {a,b}/{c,d}", "cp file{,.bak}"]:
        assert check_command(ok).verdict == "allow", ok
    # the count starts again for every line
    assert check_command("echo {a,b,c}").verdict == "allow"
