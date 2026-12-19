"""A redirect whose target is a command substitution is read to its end: nesting of $( ), backticks, quotes and ${ } is
honoured, the text after the closing parenthesis belongs to the target, and the target counts as every device the
substitution text can name. The Node package has the same table (test/destructive_substituted_redirect_target.test.js):
both must give the same verdicts. Only inert strings and example paths."""

import time

import pytest

from zn_gate import check_command

CASES = [
    # The device is named by the substitution, or by the text that follows its closing parenthesis.
    ("echo x > $(echo /dev/sda)", "disk_overwrite"),
    ("echo x > $(echo /dev)/sda", "disk_overwrite"),
    ("echo x>$(echo /dev)/sda", "disk_overwrite"),
    ("echo x >> $(echo /dev/nvme0n1)", "disk_overwrite"),
    ("echo x 2> $(printf /dev/mmcblk0)", "disk_overwrite"),
    ("echo x > $(true)/dev/sda", "disk_overwrite"),
    ("echo x > /dev/s$(echo da)", "disk_overwrite"),
    ('echo x > "$(echo /dev)/sda"', "disk_overwrite"),
    ('echo x > "$(echo /dev/sda)"', "disk_overwrite"),
    # Nesting, quotes and expansions inside the substitution do not end it early.
    ('echo x > $(echo "a)b" /dev/sda)', "disk_overwrite"),
    ("echo x > $(echo ')' /dev/sda)", "disk_overwrite"),
    ("echo x > $(echo $(echo /dev)/sda)", "disk_overwrite"),
    ("echo x > $(echo ${HOME:-a)b} /dev/sda)", "disk_overwrite"),
    ("echo x > $(echo `echo /dev/sda`)", "disk_overwrite"),
    ("echo x > $(echo (a) /dev/sda)", "disk_overwrite"),
    # A backtick target is read to its closing backtick, past ; and |.
    ("echo x > `echo a; echo /dev/sda`", "disk_overwrite"),
    ("echo x > `echo a | cat /dev/sda`", "disk_overwrite"),
    # An expansion with a default names a target as well.
    ("echo x > ${V:-/dev/sda}", "disk_overwrite"),
    # A substitution that is not closed is read to the end of the line.
    ("echo x > $(echo /dev/sda", "disk_overwrite"),
    ("echo x > `echo /dev/sda", "disk_overwrite"),
    # Redirects inside substitutions and process substitutions are read too.
    ("echo $(echo x > $(echo /dev/sda))", "disk_overwrite"),
    ("echo `echo x > $(echo /dev)/sda`", "disk_overwrite"),
    ("cat <(echo a) > $(echo /dev/sda)", "disk_overwrite"),
    ("tee >(cat > $(echo /dev/sda))", "disk_overwrite"),
    # A target that names no device stays allowed.
    ("echo x > $(echo /tmp/example)", "allow"),
    ("echo x > $(echo /tmp/example)/out.txt", "allow"),
    ("echo x > $(mktemp)", "allow"),
    ('echo x > "$(date)".log', "allow"),
    ('echo x > $(echo "a b")/c', "allow"),
    ("echo x > $(echo a", "allow"),
    ("echo x > $VAR/sda", "allow"),
    # The device is not the target: a descriptor copy, a source, a quoted string, a later command.
    ("echo x 2>&1 $(echo /dev/sda)", "allow"),
    ("echo $(echo /dev/sda) > /tmp/example.out", "allow"),
    ("echo '$(echo /dev/sda)' > /tmp/example.out", "allow"),
    ("echo x > $(echo /tmp/example) ; ls /dev/sda", "allow"),
    ('echo "x > $(echo /dev/sda)"', "allow"),
]


def _rule(cmd: str) -> str:
    r = check_command(cmd)
    return r.rule.replace("destructive:", "") if r.verdict == "block" else "allow"


@pytest.mark.parametrize("cmd,want", CASES)
def test_redirect_target_made_by_a_substitution(cmd, want):
    assert _rule(cmd) == want, cmd


def test_long_and_deeply_nested_substitution_targets_are_read_in_bounded_time():
    inputs = [
        "echo x > $(echo a)" * 2000,
        "echo x > $(echo " * 1000,
        "echo x > " + "$(" * 500 + "echo a" + ")" * 500,
        "echo x > `" + "echo a; " * 3000 + "`",
    ]
    for cmd in inputs:
        t0 = time.monotonic()
        check_command(cmd)
        assert time.monotonic() - t0 < 5, cmd[:40]
