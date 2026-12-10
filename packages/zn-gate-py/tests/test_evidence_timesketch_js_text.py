"""
Direct tests for the two JavaScript text helpers of the Timesketch export:
_number_text follows String(number) and _json_string follows JSON.stringify(string).
Only invented values.
"""
import pytest

from zn_gate import evidence_timesketch as ts


# ------------------------------------------------------------------ _number_text

@pytest.mark.parametrize("value, text", [
    (float("nan"), "NaN"),
    (float("inf"), "Infinity"),
    (float("-inf"), "-Infinity"),
    (0.0, "0"),
    (-0.0, "0"),
    (1.5, "1.5"),
    (-2.5, "-2.5"),
    (1e20, "100000000000000000000"),
    (1e21, "1e+21"),
    (1e-7, "1e-7"),
    (0.000001, "0.000001"),
])
def test_number_text_is_javascript_string_of_number(value, text):
    assert ts._number_text(value) == text


# ------------------------------------------------------------------ _json_string

def test_json_string_escapes_quote_and_backslash():
    assert ts._json_string('a"b\\c') == '"a\\"b\\\\c"'


def test_json_string_empty():
    assert ts._json_string("") == '""'


def test_json_string_short_escapes_for_common_controls():
    assert ts._json_string("\n") == '"\\n"'
    assert ts._json_string("\b\f\r\t") == '"\\b\\f\\r\\t"'


@pytest.mark.parametrize("ch, escaped", [
    ("\u0000", "\\u0000"),
    ("\u0001", "\\u0001"),
    ("\u000b", "\\u000b"),
    ("\u001f", "\\u001f"),
])
def test_json_string_other_controls_as_lowercase_unicode_escape(ch, escaped):
    assert ts._json_string("x" + ch + "y") == '"x' + escaped + 'y"'


@pytest.mark.parametrize("ch, escaped", [
    ("\ud800", "\\ud800"),
    ("\udbff", "\\udbff"),
    ("\udc00", "\\udc00"),
    ("\udfff", "\\udfff"),
])
def test_json_string_escapes_lone_surrogates(ch, escaped):
    assert ts._json_string("a" + ch + "b") == '"a' + escaped + 'b"'


def test_json_string_leaves_delete_and_non_ascii_as_they_are():
    text = "\u007f é € \U0001F600 \u2028"
    assert ts._json_string(text) == '"' + text + '"'
