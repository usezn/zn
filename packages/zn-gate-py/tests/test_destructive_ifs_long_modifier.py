"""${IFS} with a modifier of any length is read as the space it expands to: rm${IFS%<40 chars>?}-rf${IFS}/etc is
rm -rf /etc. The reading is linear, so a long line of unclosed ${IFS: stays fast. Fictitious commands; nothing is run."""
import time

import pytest

from zn_gate.destructive import _fold_ifs, check_command

LONG_MODIFIERS = ["%a?", "%" + "a" * 33 + "?", "%" + "a" * 400 + "?", ":" + "0" * 35, ":0:1", "#" + "x" * 200, "/x/y" * 30]


@pytest.mark.parametrize("mod", LONG_MODIFIERS)
def test_long_modifier_still_reads_as_a_space(mod):
    r = check_command("rm${IFS" + mod + "}-rf${IFS}/etc")
    assert r.verdict == "block"
    assert r.rule == "destructive:rm_root_home"


@pytest.mark.parametrize("mod", LONG_MODIFIERS)
def test_long_modifier_in_an_ordinary_command_stays_allowed(mod):
    assert check_command("ls${IFS" + mod + "}-la").verdict == "allow"


def test_fold_reads_each_form():
    assert _fold_ifs("a${IFS}b$IFS/c${IFS:0:1}d${IFS%" + "z" * 50 + "}e") == "a b /c d e"
    assert _fold_ifs("$IFSx ${IFSX} ${IFS") == "$IFSx ${IFSX} ${IFS"          # not the variable, or never closed
    assert _fold_ifs("${IFS:a\n}b") == "${IFS:a\n}b"                          # the closing brace is on another line


def test_many_unclosed_references_on_one_line_stay_fast():
    t0 = time.perf_counter()
    _fold_ifs("x${IFS:" * 60000 + "\n}")
    _fold_ifs("${IFS:a}" * 60000)
    assert time.perf_counter() - t0 < 2.0
