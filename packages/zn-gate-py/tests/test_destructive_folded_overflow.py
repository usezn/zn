"""A ${IFS} or cmd-caret reading that hits a limit is refused, not allowed: the plain reading of the same line
does not reach the limit, so only the folded reading can overflow. Fictitious commands; nothing is run."""
import json

import pytest

from zn_gate.destructive import check_command


def _nest(prefix, sep, depth):
    cmd = "echo hi"
    for _ in range(depth):
        cmd = prefix + sep + "-c" + sep + json.dumps(cmd)
    return cmd


@pytest.mark.parametrize("prefix,sep", [("sh", "${IFS}"), ("s^h", " ")])
def test_folded_reading_past_the_depth_limit_is_refused(prefix, sep):
    r = check_command(_nest(prefix, sep, 4))
    assert r.verdict == "block"
    assert r.rule == "destructive:too_many_commands"


@pytest.mark.parametrize("prefix,sep", [("sh", "${IFS}"), ("s^h", " ")])
def test_folded_reading_within_the_limit_stays_allowed(prefix, sep):
    assert check_command(_nest(prefix, sep, 2)).verdict == "allow"


@pytest.mark.parametrize("cmd", ["echo${IFS}hi", "ec^ho hi"])
def test_an_overflow_from_a_folded_reading_is_returned(monkeypatch, cmd):
    import zn_gate.destructive as mod

    real = mod._analyze_text

    def limited(text, *args, **kwargs):
        # only the folded reading (not the line as written) reaches a limit
        return real(text, *args, **kwargs) if text == cmd else mod._OVERFLOW

    monkeypatch.setattr(mod, "_analyze_text", limited)
    assert mod._analyze(cmd) == mod._OVERFLOW
