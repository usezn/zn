"""_lead and _plain_text with fake streams: the symbol on a terminal, the ASCII
marker off a terminal, and the environment values that force plain output."""

import io
import os
import unittest
from unittest import mock

from zn_gate.cli import ALERT, CHECK, LOCK, SHIELD, _lead, _plain_text

MARKERS = {SHIELD: "[+]", ALERT: "[!]", CHECK: "[ok]", LOCK: "[ok]"}
NO_MARKER = "☃"  # a symbol with no ASCII marker


class _Tty(io.StringIO):
    """A stand-in for a UTF-8 terminal stream."""

    encoding = "utf-8"

    def isatty(self):
        return True


class _Pipe(io.StringIO):
    """A stand-in for a stream that is piped or redirected to a file."""

    def isatty(self):
        return False


class _BrokenTty(io.StringIO):
    """A stream whose isatty() raises, as a closed or detached stream can."""

    def __init__(self, error):
        super().__init__()
        self._error = error

    def isatty(self):
        raise self._error


class _NoIsatty:
    """A stream-like object without an isatty method."""

    encoding = "utf-8"

    def write(self, text):
        return len(text)


def _env(**changes):
    """The current environment without NO_COLOR, TERM and CI, plus `changes`."""
    env = {k: v for k, v in os.environ.items() if k not in ("NO_COLOR", "TERM", "CI")}
    env.update(changes)
    return mock.patch.dict(os.environ, env, clear=True)


class TestPlainText(unittest.TestCase):
    def test_false_without_no_color_or_term(self):
        with _env():
            self.assertFalse(_plain_text())

    def test_any_non_empty_no_color_value_forces_plain(self):
        for value in ("1", "0", "false", "no", " "):
            with self.subTest(value=value), _env(NO_COLOR=value):
                self.assertTrue(_plain_text())

    def test_empty_no_color_does_not_force_plain(self):
        with _env(NO_COLOR=""):
            self.assertFalse(_plain_text())

    def test_term_dumb_forces_plain(self):
        with _env(TERM="dumb"):
            self.assertTrue(_plain_text())

    def test_other_term_values_do_not_force_plain(self):
        for value in ("xterm-256color", "DUMB", "dumb ", "vt100", ""):
            with self.subTest(value=value), _env(TERM=value):
                self.assertFalse(_plain_text())

    def test_ci_alone_is_not_a_plain_text_request(self):
        with _env(CI="true"):
            self.assertFalse(_plain_text())


class TestLeadSymbols(unittest.TestCase):
    def test_every_symbol_on_a_terminal_is_the_symbol_and_one_space(self):
        with _env():
            for symbol in MARKERS:
                with self.subTest(symbol=symbol):
                    self.assertEqual(_lead(symbol, _Tty()), f"{symbol} ")

    def test_every_symbol_off_a_terminal_is_its_marker_and_one_space(self):
        with _env():
            for symbol, marker in MARKERS.items():
                with self.subTest(symbol=symbol):
                    self.assertEqual(_lead(symbol, _Pipe()), f"{marker} ")

    def test_plain_request_gives_the_marker_on_a_terminal_for_every_symbol(self):
        for changes in ({"NO_COLOR": "1"}, {"TERM": "dumb"}):
            for symbol, marker in MARKERS.items():
                with self.subTest(changes=changes, symbol=symbol), _env(**changes):
                    self.assertEqual(_lead(symbol, _Tty()), f"{marker} ")

    def test_symbol_without_a_marker_is_empty_off_a_terminal(self):
        with _env():
            self.assertEqual(_lead(NO_MARKER, _Pipe()), "")

    def test_symbol_without_a_marker_is_empty_when_plain_is_forced(self):
        with _env(NO_COLOR="1"):
            self.assertEqual(_lead(NO_MARKER, _Tty()), "")

    def test_symbol_without_a_marker_is_kept_on_a_terminal(self):
        with _env():
            self.assertEqual(_lead(NO_MARKER, _Tty()), f"{NO_MARKER} ")

    def test_isatty_that_raises_counts_as_not_a_terminal(self):
        for error in (OSError("detached"), ValueError("closed")):
            with self.subTest(error=type(error).__name__), _env():
                self.assertEqual(_lead(ALERT, _BrokenTty(error)), "[!] ")

    def test_stream_without_isatty_counts_as_not_a_terminal(self):
        with _env():
            self.assertEqual(_lead(SHIELD, _NoIsatty()), "[+] ")

    def test_lead_without_a_stream_follows_stdout(self):
        with _env(), mock.patch("sys.stdout", _Pipe()):
            self.assertEqual(_lead(LOCK), "[ok] ")
        with _env(), mock.patch("sys.stdout", _Tty()):
            self.assertEqual(_lead(LOCK), f"{LOCK} ")


if __name__ == "__main__":
    unittest.main()
