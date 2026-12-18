"""Small text helpers of zn_gate.cli: _plain_text, _lead and _home_display.

They do not wrap or clean text: _plain_text only reads the environment, _lead
returns the symbol (or its ASCII marker) and one space, and _home_display
shortens a path under HOME to ~/... and keeps it as is otherwise. These tests
pin that behaviour with fake values and temporary folders."""

import io
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from zn_gate.cli import ALERT, CHECK, LOCK, SHIELD, _home_display, _lead, _plain_text

ANSI_RED = "\x1b[31m"
ANSI_RESET = "\x1b[0m"


class _Tty(io.StringIO):
    def isatty(self):
        return True


class _BrokenTty(io.StringIO):
    def isatty(self):
        raise ValueError("closed")


def _env(**changes):
    """The current environment without NO_COLOR, TERM and CI, plus `changes`."""
    env = {k: v for k, v in os.environ.items() if k not in ("NO_COLOR", "TERM", "CI")}
    env.update(changes)
    return mock.patch.dict(os.environ, env, clear=True)


class PlainTextTest(unittest.TestCase):
    def test_nothing_set_is_not_plain(self):
        with _env():
            self.assertFalse(_plain_text())

    def test_no_color_with_any_value_is_plain(self):
        for value in ("1", "0", "false", " "):
            with self.subTest(value=value), _env(NO_COLOR=value):
                self.assertTrue(_plain_text())

    def test_empty_no_color_is_not_plain(self):
        with _env(NO_COLOR=""):
            self.assertFalse(_plain_text())

    def test_term_dumb_is_plain_and_other_terms_are_not(self):
        with _env(TERM="dumb"):
            self.assertTrue(_plain_text())
        for term in ("xterm-256color", "DUMB", "dumb ", ""):
            with self.subTest(term=term), _env(TERM=term):
                self.assertFalse(_plain_text())

    def test_ci_alone_does_not_ask_for_plain_text(self):
        with _env(CI="true"):
            self.assertFalse(_plain_text())

    def test_ansi_codes_in_term_are_not_read_as_dumb(self):
        with _env(TERM=f"{ANSI_RED}dumb{ANSI_RESET}"):
            self.assertFalse(_plain_text())


class LeadTest(unittest.TestCase):
    def test_markers_for_every_symbol_on_a_pipe(self):
        expected = {SHIELD: "[+] ", ALERT: "[!] ", CHECK: "[ok] ", LOCK: "[ok] "}
        with _env():
            for symbol, lead in expected.items():
                with self.subTest(symbol=symbol):
                    self.assertEqual(_lead(symbol, io.StringIO()), lead)

    def test_symbol_without_a_marker_gives_nothing_on_a_pipe(self):
        with _env():
            self.assertEqual(_lead("*", io.StringIO()), "")

    def test_symbol_without_a_marker_is_kept_on_a_terminal(self):
        with _env():
            self.assertEqual(_lead("*", _Tty()), "* ")

    def test_a_long_symbol_is_not_wrapped_or_cut(self):
        long_symbol = "#" * 200
        with _env():
            self.assertEqual(_lead(long_symbol, _Tty()), long_symbol + " ")

    def test_ansi_codes_in_the_symbol_are_kept_on_a_terminal(self):
        coloured = f"{ANSI_RED}!{ANSI_RESET}"
        with _env():
            self.assertEqual(_lead(coloured, _Tty()), coloured + " ")
        with _env(NO_COLOR="1"):
            self.assertEqual(_lead(coloured, _Tty()), "")

    def test_a_stream_whose_isatty_fails_gets_the_marker(self):
        with _env():
            self.assertEqual(_lead(ALERT, _BrokenTty()), "[!] ")


class HomeDisplayTextTest(unittest.TestCase):
    def setUp(self):
        self.home = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.home, True)
        patcher = mock.patch.dict(os.environ, {"HOME": self.home, "USERPROFILE": self.home})
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_long_path_under_home_is_one_line(self):
        parts = [f"folder-{i:02d}" for i in range(30)]
        path = Path(self.home, *parts, "notes.md")
        got = _home_display(path)
        self.assertEqual(got, "~/" + "/".join(parts) + "/notes.md")
        self.assertNotIn("\n", got)
        self.assertGreater(len(got), 200)

    def test_ansi_codes_in_a_name_are_kept(self):
        name = f"{ANSI_RED}report{ANSI_RESET}.txt"
        self.assertEqual(_home_display(Path(self.home, "docs", name)), f"~/docs/{name}")

    def test_path_outside_home_is_unchanged(self):
        with tempfile.TemporaryDirectory() as other:
            path = Path(other, "project", "config.json")
            self.assertEqual(_home_display(path), str(path))

    def test_relative_path_is_unchanged(self):
        path = Path("project", "config.json")
        self.assertEqual(_home_display(path), str(path))


if __name__ == "__main__":
    unittest.main()
