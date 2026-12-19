"""Shell patterns and Windows short names that can name a protected file (path_globs.py), and the text that must stay
allowed because it only looks like one. Fictitious users and paths; nothing is read or run."""

import sys

import pytest

from zn_gate import rules
from zn_gate.path_globs import expand_braces, names_protected_path
from zn_gate.rules import evaluate
from zn_gate.win_path import drop_name_quirks, expand_windows_home_forms


@pytest.fixture(autouse=True)
def _platform(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    rules._eval_cache.clear()
    yield
    rules._eval_cache.clear()


def blocked(text):
    return evaluate(text).verdict == "block"


@pytest.mark.parametrize("word", ["*", "*.md", "* item", ".*", "*env*", "docs/*", "src/**/*.ts", "[x]", "{a,b}", "a?b", "~/proj/*"])
def test_a_wildcard_that_cannot_name_a_protected_file_is_allowed(word):
    assert not blocked("cat " + word), word
    assert not blocked("* " + word + "\n* second bullet"), word


def test_a_markdown_list_and_a_long_word_are_not_patterns():
    assert not blocked("* first\n* second\n- third [link](https://example.com/a/b*c)")
    assert not blocked("cat " + "a*" * 600)


def test_a_glob_escaped_with_a_backslash_is_a_plain_character():
    assert not blocked("cat ~/.ssh/id_\\*")


def test_a_pattern_with_too_many_brace_alternatives_is_refused_only_when_it_spells_a_protected_folder():
    many = "{" + ",".join(str(i) for i in range(70)) + "}"
    assert expand_braces(many) is None
    assert blocked("cat ~/.ssh/" + many + "x*")
    assert not blocked("cat notes/" + many + "x*")


def test_a_brace_list_expands_to_its_alternatives():
    assert expand_braces("a{b,c}d") == ["abd", "acd"]
    assert expand_braces("{,.}x") == ["x", ".x"]


@pytest.mark.parametrize("text", ["cat /home/x/.aws/CREDEN~1", "cat /home/x/PROGRA~1/notes.txt"])
def test_a_short_name_is_an_ordinary_name_on_a_posix_host(text):
    assert not blocked(text)


def test_short_names_and_streams_on_windows(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    rules._eval_cache.clear()
    for v in ["C:\\Users\\x\\.aws\\CREDEN~1", "C:\\Users\\x\\SSH~1\\id_ed25519", '".ssh \\id_ed25519"', "~\\.aws::$INDEX_ALLOCATION\\credentials"]:
        assert blocked("type " + v), v
    for v in ["C:\\Users\\x\\proj\\CREDEN~1", "C:\\Users\\x\\PROGRA~1\\a.txt", "C:\\Users\\x\\.aws\\CONFIG~1"]:
        assert not blocked("type " + v), v


def test_home_variable_spellings_are_written_as_the_home_folder():
    assert expand_windows_home_forms('"$env:USERPROFILE"\\.zn') == '"~\\.zn'
    assert expand_windows_home_forms("$($env:USERPROFILE)\\.zn") == "~\\.zn"
    assert expand_windows_home_forms("%HOMEDRIVE%%HOMEPATH%\\.zn") == "~\\.zn"
    assert expand_windows_home_forms("%SystemDrive%\\Users\\x") == "C:\\Users\\x"
    assert expand_windows_home_forms("%APPDATA%\\..\\..\\.zn") == "~\\.zn"
    # the roaming folder itself is not the home folder
    assert expand_windows_home_forms("%APPDATA%\\.zn") == "~/AppData/Roaming\\.zn"
    assert expand_windows_home_forms("no variable here") == "no variable here"


def test_name_quirks_are_dropped_per_folder_name():
    assert drop_name_quirks(".aws::$INDEX_ALLOCATION\\credentials", False) == ".aws\\credentials"
    assert drop_name_quirks(".ssh \\id", False) == ".ssh \\id"
    assert drop_name_quirks(".ssh \\id", True) == ".ssh\\id"
    assert drop_name_quirks("C:\\x\\.aws:s\\credentials", True) == "C:\\x\\.aws\\credentials"
    assert drop_name_quirks("..\\a", True) == "..\\a"


def test_the_two_kinds_are_told_apart():
    expand = expand_windows_home_forms
    assert names_protected_path("~/.z?/config.json", "zn", False, expand)
    assert not names_protected_path("~/.z?/config.json", "secret", False, expand)
    assert names_protected_path("~/.ss?/id_rsa", "secret", False, expand)
    assert not names_protected_path("~/.ss?/id_rsa", "zn", False, expand)
