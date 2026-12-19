"""The double-quoted substitutions of one command line share one reading budget: 200 bodies and 256 KiB of body text, nested
readings included. A line within the budget is read as usual; one past it is refused (fail closed), not guessed at. The same
limits apply in the Node package (test/destructive_quoted_substitution_budget.test.js). Only the text is checked."""

from zn_gate.destructive import check_command


def _rule(cmd: str) -> str:
    r = check_command(cmd)
    return r.rule.replace("destructive:", "") if r.verdict == "block" else "allow"


def _bodies(n: int) -> str:
    return 'echo "$(date)"; ' * n + "true"


def _nested(n: int) -> str:
    return 'echo "$(echo "$(date)")"; ' * n + "true"


def _wide(n: int) -> str:
    # Each body is read with the assignment before it: "A=<2040 x>; date" is 2048 characters, so 128 of them are 256 KiB.
    return "A=" + "x" * 2040 + "; " + 'echo "$(date)" ' * n


def test_200_bodies_read_201_refused():
    assert _rule(_bodies(200)) == "allow"
    assert _rule(_bodies(201)) == "too_many_commands"


def test_nested_bodies_share_the_budget():
    assert _rule(_nested(100)) == "allow"
    assert _rule(_nested(101)) == "too_many_commands"


def test_256_kib_of_body_text_read_one_more_refused():
    assert (2040 + 8) * 128 == 256 * 1024
    assert _rule(_wide(128)) == "allow"
    assert _rule(_wide(129)) == "too_many_commands"


def test_budget_belongs_to_one_command_line():
    for _ in range(3):
        assert _rule(_bodies(200)) == "allow"
    assert _rule(_bodies(201)) == "too_many_commands"
    assert _rule(_bodies(200)) == "allow"


def test_destructive_body_inside_the_budget_is_found():
    assert _rule(_bodies(199) + '; echo "$(rm -rf /)"') == "rm_root_home"
