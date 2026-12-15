"""A shell glob too long to turn into a regular expression must not count as "matches nothing". The shell still
expands it, so its verdict has to be the one of the same glob written short. Fixtures are strings checked by the
rule engine only; nothing here is executed. Paths are placeholders and the host is example.com."""
import time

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


def test_200000_unclosed_brackets_with_slashes_are_linear_and_keep_the_short_verdict():
    t0 = time.perf_counter()
    v = verdict_of(RM + " /" + "[" * 200000 + "/etc")
    assert time.perf_counter() - t0 < 1.0
    assert v == verdict_of(RM + " /[[[/etc") == ("allow", "none")
    t1 = time.perf_counter()
    mixed = verdict_of(RM + " /[e/" + "[" * 200000 + "]tc")
    assert time.perf_counter() - t1 < 1.0
    assert mixed[0] == "block"


@pytest.mark.parametrize("n", [250, 5000])
def test_closed_classes_holding_slashes_are_not_counted(n):
    pad = "x" * n
    assert verdict_of(RM + " /[[[e/" + pad + "]tc") == ("block", "destructive:rm_root_home")
    assert verdict_of(RM + " /[e/" + pad + "]tc/[[[") == ("allow", "none")


def stars(n):
    return "**/" * n


# With globstar a ** component stands for zero or more folders, so a long glob of them can still name a protected folder.
@pytest.mark.parametrize("n", [70, 200, 2000])
@pytest.mark.parametrize("tail", ["etc", "usr", "?tc"])
def test_long_globstar_glob_naming_a_system_folder_is_blocked(n, tail):
    assert verdict_of(RM + " /" + stars(n) + tail) == ("block", "destructive:rm_root_home")


@pytest.mark.parametrize("n", [70, 500])
def test_long_globstar_glob_mixed_with_star_and_question_mark_is_blocked(n):
    assert verdict_of(RM + " /" + stars(n) + "e?c") == ("block", "destructive:rm_root_home")
    assert verdict_of(RM + " /" + stars(n) + "*tc") == ("block", "destructive:rm_root_home")
    assert verdict_of(RM + " /" + stars(n) + "u[s]*") == ("block", "destructive:rm_root_home")


@pytest.mark.parametrize("n", [70, 500])
def test_long_globstar_glob_without_protected_target_is_allowed(n):
    assert verdict_of(RM + " /" + stars(n) + "*/" + stars(n) + "zzz") == ("allow", "none")
    assert verdict_of(RM + " ./" + stars(n) + "build") == ("allow", "none")
    assert verdict_of(RM + " /home/user/project/" + stars(n) + "zzz") == ("allow", "none")


# The short form (under 200 characters) goes through the regular expression: a ** component stands for zero or more folders there too.
@pytest.mark.parametrize("g", ["/**/etc", "/**/**/etc", "/**/**/**/usr", "/**/?tc", "/**/e*", "/**/[e]tc", "/etc/**", "/**/etc/**", "/home/**", "/**/**"])
def test_short_globstar_glob_naming_a_system_folder_is_blocked(g):
    assert verdict_of(RM + " " + g) == ("block", "destructive:rm_root_home")


def test_short_globstar_glob_in_the_middle_keeps_the_verdict_of_the_plain_path():
    assert verdict_of(RM + " /usr/**/bin") == verdict_of(RM + " /usr/bin")
    assert verdict_of(RM + " /usr/**/**/bin") == verdict_of(RM + " /usr/bin")


@pytest.mark.parametrize("g", ["./**/build", "/home/user/project/**/zzz", "/**/*/zzz", "./build/**", "/tmp/**/x"])
def test_short_globstar_glob_without_protected_target_is_allowed(g):
    assert verdict_of(RM + " " + g) == ("allow", "none")
