"""zn-gate reach --history: a repeated --json or --sarif is named as repeated; mixing them keeps the choose-one message."""
import os
import subprocess
import sys

import pytest

_SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src")


def zn(home, *args):
    env = {"HOME": str(home), "USERPROFILE": str(home), "PATH": os.environ.get("PATH", ""),
           "ZN_STATS": "off", "PYTHONPATH": _SRC, "PYTHONIOENCODING": "utf-8"}
    return subprocess.run([sys.executable, "-m", "zn_gate.cli", "reach", "--history", *args],
                          capture_output=True, text=True, env=env, timeout=120)


@pytest.fixture
def home(tmp_path):
    h = tmp_path / "home"
    h.mkdir()
    return h


@pytest.mark.parametrize("flag", ["--json", "--sarif"])
def test_a_repeated_format_flag_says_it_was_given_more_than_once(home, flag):
    p = zn(home, flag, flag)
    assert p.returncode == 2
    assert "zn-gate reach: " + flag + " was given more than once" in p.stderr
    assert "choose one of" not in p.stderr
    assert p.stdout == ""


def test_mixing_json_and_sarif_keeps_the_choose_one_message_both_ways(home):
    for args in (["--json", "--sarif"], ["--sarif", "--json"]):
        p = zn(home, *args)
        assert p.returncode == 2
        assert "zn-gate reach: choose one of --json and --sarif" in p.stderr
        assert "more than once" not in p.stderr
        assert p.stdout == ""
