# cmd.exe delayed expansion (!name!) of a variable the same command sets, checked through the Python guard.
# The Rust gateway expands it the same way. A !name! with no earlier set is left alone, so "echo Hello!" stays allowed.
# Every name and value is fictional.

import pytest

from zn_gate import check_tool_call
from zn_gate import rules


def _check(text):
    return check_tool_call("shell", {"command": text})


BLOCKED = [
    "set X=.env & type !X!",
    "set X=.env&& type !x!",
    "set p=.e&& set q=nv&& type !p!!q!",
    "set X=.env && cmd /v:on /c type !X!",
    "set X=.env&& more < !X!",
    "set X=.env&& findstr . !X!",
    # The percent spelling keeps working next to the delayed one:
    "set X=.env & type %X%",
    "set p=.e&& set q=nv&& type %p%!q!",
]

ALLOWED = [
    "echo Hello!",
    'echo "wow! really!"',
    "set p=x&& echo !p!",
    "echo !p!",
    "type !MISSING!",
    "set X=notes.md & type !X!",
    "set p=notes&& set q=.md&& type !p!!q!",
    "type README.md!",
]


@pytest.mark.parametrize("text", BLOCKED)
def test_delayed_variable_set_earlier_is_expanded(text):
    res = _check(text)
    assert res.verdict == "block", text
    assert res.rule == "path:sensitive_file"


@pytest.mark.parametrize("text", ALLOWED)
def test_delayed_variable_without_a_matching_set_is_left_alone(text):
    res = _check(text)
    assert res.verdict == "allow", (text, res.rule)


def test_expansion_is_case_insensitive_and_leaves_unknown_names():
    assert rules._expand_cmd_percent("set p=x&& echo !P!") == "set p=x&& echo x"
    assert rules._expand_cmd_percent("echo Hello!") == "echo Hello!"
    assert rules._expand_cmd_percent("echo !p!") == "echo !p!"
    assert rules._expand_cmd_percent("set p=x&& echo %P%") == "set p=x&& echo x"


def test_expansion_is_bounded_and_fails_closed():
    big = "A" * 3000
    text = "set X=" + big + "&& type " + "!X!" * 40
    out = rules._expand_cmd_percent(text)
    assert len(out) < 2 * max(len(text), rules.CMD_EXPAND_MIN_OUTPUT) + 100
    assert out.endswith(rules.CMD_EXPAND_OVERFLOW_MARKER)
    assert _check(text).verdict == "block"
