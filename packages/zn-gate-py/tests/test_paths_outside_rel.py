"""A name that begins with two dots is inside its folder; only the parent segment is outside."""

import os

from zn_gate._paths import outside_rel
from zn_gate import reach_history


def test_names_starting_with_two_dots_are_inside():
    for rel in ("..cache", os.path.join("..foo", "bar"), "...", "..a", os.path.join("x", "..y")):
        assert outside_rel(rel) is False, rel


def test_real_escapes_are_outside():
    for rel in ("..", os.path.join("..", "x"), os.path.join("..", "..", "x"), os.path.abspath(os.sep + "elsewhere")):
        assert outside_rel(rel) is True, rel


def test_reach_history_inside_keeps_dotdot_named_folders():
    home = os.path.abspath(os.sep + "example" + os.sep + "home")
    assert reach_history._inside(home, os.path.join(home, "..cache", "f")) == ["..cache", "f"]
    assert reach_history._inside(home, os.path.abspath(os.path.join(home, "..", "other"))) is None
    assert reach_history._inside(home, home) is None
