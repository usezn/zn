"""Unit tests for two small helpers of zn_gate.cli: _is_terminal and _is_existing_path.

_is_terminal is True only when the stream has an isatty() that returns True; a
stream without isatty, or whose isatty raises OSError or ValueError, is not a
terminal. _is_existing_path is True only for non-empty, single-line text that
names a file or folder that exists. These tests use fake streams and temporary
folders only."""

import io

import pytest

from zn_gate.cli import _is_existing_path, _is_terminal


class _NoIsatty:
    """A stream-like object with write() but no isatty()."""

    def write(self, text):
        return len(text)


class _IsattyRaises(io.StringIO):
    def __init__(self, error):
        super().__init__()
        self._error = error

    def isatty(self):
        raise self._error


class _Tty(io.StringIO):
    def isatty(self):
        return True


def test_is_terminal_false_without_isatty():
    assert _is_terminal(_NoIsatty()) is False


def test_is_terminal_false_for_none():
    assert _is_terminal(None) is False


@pytest.mark.parametrize("error", [OSError("bad file descriptor"), ValueError("I/O operation on closed file")])
def test_is_terminal_false_when_isatty_raises(error):
    assert _is_terminal(_IsattyRaises(error)) is False


def test_is_terminal_false_for_plain_string_buffer():
    assert _is_terminal(io.StringIO()) is False


def test_is_terminal_true_when_isatty_returns_true():
    assert _is_terminal(_Tty()) is True


def test_is_existing_path_true_for_existing_file(tmp_path):
    target = tmp_path / "example.txt"
    target.write_text("fake content\n", encoding="utf-8")
    assert _is_existing_path(str(target)) is True


def test_is_existing_path_true_for_existing_folder(tmp_path):
    folder = tmp_path / "example-folder"
    folder.mkdir()
    assert _is_existing_path(str(folder)) is True


def test_is_existing_path_false_for_missing_path(tmp_path):
    assert _is_existing_path(str(tmp_path / "does-not-exist.txt")) is False


def test_is_existing_path_false_for_empty_string():
    assert _is_existing_path("") is False


def test_is_existing_path_false_for_text_with_newline(tmp_path):
    target = tmp_path / "example.txt"
    target.write_text("fake content\n", encoding="utf-8")
    assert _is_existing_path(str(target) + "\nsecond line") is False


def test_is_existing_path_false_for_text_with_nul(tmp_path):
    target = tmp_path / "example.txt"
    target.write_text("fake content\n", encoding="utf-8")
    assert _is_existing_path(str(target) + "\x00") is False
