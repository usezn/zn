"""Delete targets written with parameter expansion operators, unset variables, arithmetic and tilde forms, and $PWD after a cd.
Mirrors packages/zn-gate/test/destructive_expansion_targets.test.js; the wide list is in the shared corpus. Only text is checked:
nothing is run."""

import pytest

from zn_gate.destructive import check_command
from ._timing import assert_linear


def rule(cmd):
    r = check_command(cmd)
    return str(r.rule).replace("destructive:", "") if r.verdict == "block" else "allow"


ROWS = [
    ("R=xxetc; rm -rf /${R:2}", "rm_root_home"),
    ("R=etcxx; rm -rf /${R:0:3}", "rm_root_home"),
    ('R=x/etc; rm -rf "${R: 1}"', "rm_root_home"),
    ("R=/XXX; rm -rf ${R/XXX/etc}", "rm_root_home"),
    ("R=/xx; rm -rf ${R//xx/usr}", "rm_root_home"),
    ("R=/etc.bak; rm -rf ${R%.bak}", "rm_root_home"),
    ("R=/etc.a.b; rm -rf ${R%%.*}", "rm_root_home"),
    ("R=xx/etc; rm -rf ${R#xx}", "rm_root_home"),
    ("R=a/b/etc; rm -rf /${R##*/}", "rm_root_home"),
    ("R=/ETC; rm -rf ${R,,}", "rm_root_home"),
    ("R=; rm -rf ${R:-/}", "rm_root_home"),
    ("R=/etc; rm -rf ${R:-/tmp}", "rm_root_home"),
    ("R=/etc; rm -rf ${R:1}", "allow"),
    ("R=/etc/x; rm -rf ${R#/}", "allow"),
    ("R=/ETC; rm -rf ${R^^}", "allow"),
    ("R=a.b; rm -rf ${R/./}", "allow"),
    ("D=/tmp/x; rm -rf ${D:-/}", "allow"),
    ("R=/home/alice/proj; rm -rf ${R%/*}/proj", "allow"),
    ("rm -rf ${UNSET:-/}", "rm_root_home"),
    ("rm -rf ${HOME:-/tmp/x}", "rm_root_home"),
    ("rm -rf /e${UNSET}tc", "rm_root_home"),
    ("rm -rf /$((0))etc", "rm_root_home"),
    ("rm -rf ${A:-${B:-${C:-${D:-/}}}}", "rm_root_home"),
    ("rm -rf ${OUT:-./build}/cache", "allow"),
    ("rm -rf $DIR/", "allow"),
    ('rm -rf "$DIR"', "allow"),
    ("rm -rf ${HOME}/build", "allow"),
    ("echo ${UNSET:-/}", "allow"),
    ("X=${HOME:-/}; echo $X", "allow"),
    ("rm -rf ~root", "rm_root_home"),
    ("rm -rf ~alice", "rm_root_home"),
    ("rm -rf ~root/build", "allow"),
    ('cd ~; rm -rf "$PWD"', "rm_root_home"),
    ('cd ~; rm -rf "$(pwd)"', "rm_root_home"),
    ("cd ~; rm -rf ~+", "rm_root_home"),
    ('cd /srv/app/releases/1; rm -rf "$PWD"', "allow"),
    ("cd ~/proj; rm -rf $PWD/dist", "allow"),
    # The folder the line started in is not known, so $PWD and ~+ alone are not read.
    ("rm -rf $PWD", "allow"),
    ("rm -rf ~+", "allow"),
]


@pytest.mark.parametrize("cmd,want", ROWS)
def test_rows(cmd, want):
    assert rule(cmd) == want, cmd


def test_a_value_longer_than_the_operator_cap_is_left_as_it_stands():
    assert rule("R=" + "a" * 300 + "; rm -rf ${R#a}") == "allow"
    assert rule("R=etc; rm -rf /${R:0}") == "rm_root_home"


def test_the_expansion_readings_stay_linear_on_200_kb_inputs():
    for u in ("echo ${A:-b}x$((1))y; ", "echo ${HOME:-/tmp}/x; "):
        assert_linear(rule, lambda n, u=u: u * (n // len(u)), 200 * 1024 - 8, repr(u))
    assert_linear(rule, lambda n: "R=abc; echo " + "${R#a}" * n, 20000, "many pattern operators")
    assert_linear(rule, lambda n: "echo " + "${A:-b}" * n, 20000, "many defaults")
