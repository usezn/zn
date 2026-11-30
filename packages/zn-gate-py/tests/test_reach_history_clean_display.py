"""clean, display and the error line of zn_gate.reach_history, with fake values and temporary folders only."""
import os

from zn_gate import reach_history
from zn_gate.reach_history import clean, display


# clean: control characters

def test_clean_replaces_escape_vertical_tab_and_form_feed():
    assert clean("a\x1bb\x0bc\x0cd") == "a?b?c?d"


def test_clean_drops_other_c0_control_characters():
    assert clean("a\x00b\x08c\x0ed\x1fe") == "abcde"


def test_clean_replaces_delete_and_c1_control_characters():
    assert clean("a\x7fb\x85c\x9fd") == "a?b?c?d"


def test_clean_turns_line_breaks_and_tabs_into_one_space():
    assert clean("first\r\n\tsecond") == "first second"
    assert clean("a\u2028b\u2029c") == "a b c"


def test_clean_replaces_bidi_controls():
    assert clean("name\u202eexe.txt") == "name?exe.txt"
    assert clean("a\u2066b\u2069c") == "a?b?c"


def test_clean_drops_direction_marks():
    assert clean("a\u200eb\u200fc") == "abc"


def test_clean_drops_zero_width_characters():
    assert clean("ab\u200bcd") == "abcd"


def test_clean_of_none_and_of_a_number():
    assert clean(None) == ""
    assert clean(42) == "42"


def test_clean_leaves_plain_text_alone():
    assert clean("session file /tmp/example/a.jsonl") == "session file /tmp/example/a.jsonl"


# clean: long text

def test_clean_keeps_long_text_whole():
    text = "x" * 5000
    assert clean(text) == text


def test_run_cuts_a_long_error_message_to_300_characters(monkeypatch, capsys):
    monkeypatch.setenv("ZN_STATS", "on")  # run() turns stats off for the process; monkeypatch restores it
    def boom(**_kwargs):
        raise RuntimeError("e" * 1000)

    monkeypatch.setattr(reach_history, "history", boom)
    assert reach_history.run(["--history"]) == 2
    err = capsys.readouterr().err
    assert err == "zn-gate reach: could not finish: " + "e" * 300 + "\n"


# display

def test_display_shows_a_path_below_home_with_the_home_marker(tmp_path):
    home = str(tmp_path / "home")
    path = os.path.join(home, ".claude", "projects", "demo", "session.jsonl")
    assert display(home, path) == "~/.claude/projects/demo/session.jsonl"


def test_display_shows_home_itself_as_an_absolute_path(tmp_path):
    home = str(tmp_path / "home")
    assert display(home, home) == home


def test_display_shows_a_path_outside_home_as_it_is(tmp_path):
    home = str(tmp_path / "home")
    other = str(tmp_path / "other" / "session.jsonl")
    assert display(home, other) == other


def test_display_does_not_treat_a_sibling_with_the_same_prefix_as_home(tmp_path):
    home = str(tmp_path / "home")
    sibling = str(tmp_path / "home2" / "session.jsonl")
    assert display(home, sibling) == sibling


def test_display_cleans_control_characters_in_a_path_below_home(tmp_path):
    home = str(tmp_path / "home")
    path = os.path.join(home, ".codex", "a\x1bb\nc.jsonl")
    assert display(home, path) == "~/.codex/a?b c.jsonl"
