"""More ways to write a destructive command: a fork bomb held in a variable, in base64 that is decoded and run, in an alias, or
started by a parallel xargs; xargs with its input on the line; text piped or here-string'ed into a shell; ssh (the remote command
is read like a local one); alias and hash -p names; a value made by echo or printf; and a blank inside ${...}.
Mirrors packages/zn-gate/test/destructive_remaining_gaps.test.js: the rows are in the same fixture file, and the wide list is in the
shared corpus. Only text is checked: nothing is run."""

import json
from pathlib import Path

import pytest

from zn_gate.destructive import check_command
from ._timing import assert_linear

FIXTURE = json.loads(
    (Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "destructive_remaining_gaps.json").read_text(encoding="utf-8")
)


def rule(cmd):
    r = check_command(cmd)
    return str(r.rule).replace("destructive:", "") if r.verdict == "block" else "allow"


def test_the_fixture_has_rows():
    assert len(FIXTURE["rows"]) > 70


@pytest.mark.parametrize("cmd,want", FIXTURE["rows"])
def test_rows(cmd, want):
    assert rule(cmd) == want, cmd


def test_a_nested_ssh_counts_toward_the_nesting_limit():
    def deep(n):
        return "ssh h " * n + '"' + FIXTURE["danger"] + '"'

    assert rule(deep(1)) == "rm_root_home"
    assert rule(deep(2)) == "rm_root_home"
    assert rule(deep(6)) == "too_many_commands"


def test_more_than_64_uses_of_one_alias_are_refused_not_skipped():
    def many(n):
        return "alias a='ls'; " + "a; " * n

    assert rule(many(10)) == "allow"
    assert rule(many(100)) == "too_many_commands"


def test_the_new_readings_stay_linear_on_200_kb_inputs():
    for u in (
        "echo ZWNobyBoZWxsbw== | base64 -d | sh; ", "ssh host 'ls'; ", "echo a | xargs echo; ", "echo a | xargs -P4 -n1 echo; ", "x=${a b}; ",
        "X=$(echo hi); ", "echo hi | sh; ", "hash -p /bin/ls l; ", "alias ll='ls'; ", 'xargs -P4 echo <<< "a b"; ',
        "B=':(){ :|:& };:'; echo \"$B\" | cat; ",
    ):
        assert_linear(rule, lambda n, u=u: u * (n // len(u)), 200 * 1024 - 8, repr(u))
    assert_linear(rule, lambda n: "echo " + "A" * n + " | base64 -d | sh", 200 * 1024 - 40, "one long base64 text")
    assert_linear(rule, lambda n: "alias a=" + "x" * n + "; a", 200 * 1024 - 40, "one long alias body")
    assert_linear(rule, lambda n: ("echo " + "A" * 100 + " | base64 -d | sh; ") * (n // 130), 200 * 1024 - 200, "many base64 texts")
    assert_linear(rule, lambda n: "xargs " + "-n1 " * n + "echo", 60000, "many xargs options")
    assert_linear(rule, lambda n: "ssh " + "-o x " * n + "host ls", 60000, "many ssh options")
