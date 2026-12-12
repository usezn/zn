"""How zn_gate.reach_history cleans text from the disk and shows paths, with fake values only."""
import os

from zn_gate import reach_history
from zn_gate.reach_history import clean, display

ESC = chr(0x1B)
BEL = chr(0x07)
NUL = chr(0x00)
DEL = chr(0x7F)
C1 = chr(0x85)
RLO = chr(0x202E)
ZWSP = chr(0x200B)


def test_bell_and_null_characters_are_removed():
    assert clean("a" + BEL + "b" + NUL + "c") == "abc"


def test_escape_delete_and_c1_controls_are_replaced_with_a_question_mark():
    assert clean("a" + ESC + "[31mb") == "a?[31mb"
    assert clean("a" + DEL + "b" + C1 + "c") == "a?b?c"


def test_a_direction_override_is_replaced():
    assert clean("name" + RLO + "txt.jsonl") == "name?txt.jsonl"


def test_a_zero_width_character_is_removed():
    assert clean("se" + ZWSP + "ssion") == "session"


def test_line_breaks_and_tabs_become_one_space():
    assert clean("one\ntwo\r\nthree\tfour") == "one two three four"
    assert clean("a" + chr(0x2028) + "b" + chr(0x2029) + "c") == "a b c"
    assert clean("a\n\n\tb") == "a b"


def test_none_and_non_text_values_are_turned_into_text():
    assert clean(None) == ""
    assert clean(42) == "42"


def test_plain_text_is_unchanged():
    assert clean("projects/example-session.jsonl") == "projects/example-session.jsonl"


def test_a_path_under_a_fake_home_is_shown_with_the_home_marker(tmp_path):
    home = str(tmp_path / "home")
    path = os.path.join(home, ".claude", "projects", "demo", "session.jsonl")
    assert display(home, path) == "~/.claude/projects/demo/session.jsonl"


def test_a_path_outside_the_fake_home_is_shown_in_full(tmp_path):
    home = str(tmp_path / "home")
    path = str(tmp_path / "elsewhere" / "history.jsonl")
    assert display(home, path) == path


def test_a_folder_next_to_home_with_the_same_prefix_is_not_shown_with_the_marker(tmp_path):
    home = str(tmp_path / "home")
    path = str(tmp_path / "home2" / "history.jsonl")
    assert display(home, path) == path


def test_the_home_folder_itself_is_shown_in_full(tmp_path):
    home = str(tmp_path / "home")
    assert display(home, home) == home


def test_a_shown_path_has_its_control_characters_cleaned(tmp_path):
    home = str(tmp_path / "home")
    path = os.path.join(home, ".codex", "sessions", "bad" + ESC + "name\nx.jsonl")
    assert display(home, path) == "~/.codex/sessions/bad?name x.jsonl"


def test_run_cuts_a_long_error_message_to_300_characters(monkeypatch, capsys):
    # run() turns stats off for the whole process: setting the variable through monkeypatch first
    # makes pytest put it back as it was afterwards, so later tests still count.
    monkeypatch.setenv("ZN_STATS", "off")

    def fail(**_kwargs):
        raise RuntimeError("x" * 1000)

    monkeypatch.setattr(reach_history, "history", fail)
    assert reach_history.run(["--history"]) == 2
    err = capsys.readouterr().err
    assert err == "zn-gate reach: could not finish: " + "x" * 300 + "\n"
