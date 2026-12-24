"""A > glued to a word starts a redirect of its own, except inside `...` and ${...} (it belongs to the inner command or
to the expansion), and no text of a split word is lost. The Node package has the same table
(test/destructive_glued_redirect_nesting.test.js): both must give the same verdicts. Only example paths."""

import pytest

from zn_gate import check_command

CASES = [
    # A plain glued redirect onto a block device is still refused.
    ("echo x>/dev/sda", "disk_overwrite"),
    ("echo >/dev/sda", "disk_overwrite"),
    ("echo 2>/dev/sda", "disk_overwrite"),
    # The > comes after a closed `...` or ${...}: it is a redirect of the outer command.
    ("echo `echo a`>/dev/sda", "disk_overwrite"),
    ("echo ${a}>/dev/sda", "disk_overwrite"),
    ("echo ${a>b}>/dev/sda", "disk_overwrite"),
    ("cat ${f>g} x>/dev/sda", "disk_overwrite"),
    ('echo "$(cat a>/dev/sda)"', "disk_overwrite"),
    ("echo `echo x>/dev/sda`", "disk_overwrite"),
    # The > is inside ${...} (an expansion, not a redirect) or in text that is not a block device.
    ("echo ${a>/dev/sda}", "allow"),
    ("echo x${HOME:-a>/dev/sda}", "allow"),
    ("echo `cat a>b` ok", "allow"),
    ("echo x`echo />x`", "allow"),
    # Quotes and backslashes: the > is text.
    ('echo "x>/dev/sda"', "allow"),
    ("echo x\\>/dev/sda", "allow"),
    # No text is dropped: an escaped last character stays in the word, so /dev/sd\a is /dev/sda and a\; is not.
    ("echo x>/dev/sd\\a", "disk_overwrite"),
    ("echo a>/dev/sda\\;", "allow"),
    ("echo a>b\\;", "allow"),
    # A target made by a substitution is not known: it is read as the device the substitution text names.
    ("cat /tmp/example>`echo /dev/sda`", "disk_overwrite"),
    ("cat /tmp/example > `echo /dev/sda`", "disk_overwrite"),
    ("echo x 2>`echo /dev/nvme0n1`", "disk_overwrite"),
    ("echo x>>`printf /dev/mmcblk0`", "disk_overwrite"),
    ("cat /tmp/example>`echo /tmp/example.out`", "allow"),
    ("cat /tmp/example>`date`", "allow"),
]


@pytest.mark.parametrize("cmd,want", CASES)
def test_glued_redirect_inside_or_outside_a_substitution(cmd: str, want: str) -> None:
    r = check_command(cmd)
    got = r.rule.replace("destructive:", "") if r.verdict == "block" else "allow"
    assert got == want, cmd
