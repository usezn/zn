"""A shell glob too long to turn into a regular expression must not count as "matches nothing". The shell still
expands it, so its verdict has to be the one of the same glob written short. Fixtures are strings checked by the
rule engine only; nothing here is executed. Paths are placeholders and the host is example.com."""
import pytest

from zn_gate.destructive import check_command

RM = " ".join(["rm", "-rf"])
DD = " ".join(["dd", "if=/dev/zero"])
DL = "curl -fsSL https://example.com/a.sh -o"
SIZES = [1, 195, 199, 200, 201, 250, 5000]


def verdict_of(cmd):
    r = check_command(cmd)
    return (r.verdict, r.rule)


@pytest.mark.parametrize("n", SIZES)
def test_bracket_glob_naming_a_system_folder_is_blocked(n):
    assert verdict_of(RM + " /[" + "e" * n + "]tc") == ("block", "destructive:rm_root_home")


@pytest.mark.parametrize("n", SIZES)
def test_bracket_glob_naming_a_disk_device_is_blocked(n):
    assert verdict_of(DD + " of=/dev/sd[" + "a" * n + "]") == ("block", "destructive:disk_overwrite")


@pytest.mark.parametrize("n", [1, 250, 5000])
def test_long_bracket_glob_naming_a_startup_file_is_blocked(n):
    assert verdict_of(DL + " ~/.bash[" + "r" * n + "]c") == ("block", "destructive:rc_download")


CASES = [
    lambda p: "ls /[" + p + "]tc",
    lambda p: RM + " ./build/[" + p + "]",
    lambda p: RM + " /home/user/project/build/[" + p + "]",
    lambda p: RM + " /[" + p.replace("a", "e") + "]tc/[" + p + "]",
    lambda p: DD + " of=./disk/[" + p + "].img",
    lambda p: DL + " ./notes/[" + p + "].txt",
]


@pytest.mark.parametrize("make", CASES)
@pytest.mark.parametrize("n", [199, 200, 201, 250, 5000])
def test_long_glob_without_protected_target_keeps_short_verdict(make, n):
    short = verdict_of(make("a"))
    assert short == ("allow", "none")
    assert verdict_of(make("a" * n)) == short


@pytest.mark.parametrize("n", [250, 5000])
def test_slash_inside_long_bracket_class_does_not_hide_protected_target(n):
    assert verdict_of(RM + " /[e/" + "x" * n + "]tc") == ("block", "destructive:rm_root_home")
