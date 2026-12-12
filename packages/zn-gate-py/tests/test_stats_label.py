"""Unit tests for stats._label, which makes labels read from the stats file safe to print."""

import pytest

from zn_gate import stats


@pytest.mark.parametrize("text", ["claude-code", "AWS access key", "Grüße", "日本語", "café ñ ø", ""])
def test_ordinary_and_non_ascii_text_is_unchanged(text):
    assert stats._label(text) == text


@pytest.mark.parametrize("raw,expected", [
    ("\x1b[31mred\x1b[0m", " red "),
    ("a\x1b[1;32mb", "a b"),
    ("a\x1b[?25lb", "a b"),
    ("a\x1b[2Kb", "a b"),
])
def test_escape_sequence_becomes_one_space(raw, expected):
    assert stats._label(raw) == expected


@pytest.mark.parametrize("char", ["\x00", "\t", "\n", "\r", "\x07", "\x1b", "\x7f", "\x85", "\x9f",
                                  "\u2028", "\u2029", "\u202a", "\u202e", "\u2066", "\u2069"])
def test_control_character_becomes_a_space(char):
    assert stats._label("a" + char + "b") == "a b"


def test_characters_next_to_the_control_ranges_are_kept():
    text = "\x20\x7e\xa0\u2027\u202f\u2065\u206a"
    assert stats._label(text) == text


def test_value_longer_than_4096_characters_is_cut():
    assert stats._label("x" * 5000) == "x" * 4096
    assert stats._label("x" * 4096) == "x" * 4096


def test_cut_happens_before_cleaning():
    # The escape sequence is split by the cut: its lone ESC becomes a space and "[" stays.
    assert stats._label("a" * 4094 + "\x1b[31m" + "tail") == "a" * 4094 + " ["
    # A sequence before the cut shrinks to one space, so the result is shorter than 4096.
    out = stats._label("\x1b[31m" + "b" * 5000)
    assert out == " " + "b" * 4091
    assert len(out) == 4092


@pytest.mark.parametrize("value,expected", [
    (42, "42"),
    (-7, "-7"),
    (0, "0"),
    (1.5, "1.5"),
    (None, "None"),
    (True, "True"),
    (["a"], "['a']"),
])
def test_non_string_values_are_converted_with_str(value, expected):
    assert stats._label(value) == expected


def test_large_int_is_converted_then_cut():
    assert stats._label(10 ** 4199) == "1" + "0" * 4095
