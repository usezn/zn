"""
long_input_mode() reads an explicit value first and ZN_LONG_INPUT second. The
value is matched without case or surrounding spaces; a known "off" name turns
long-input windows off, and anything else falls back to the default "windows".
"""

import os
import unittest
from unittest import mock

from zn_gate import client

OFF_NAMES = ("off", "none", "truncate", "0", "false", "no")


class TestLongInputModeExplicitValue(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ, {}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("ZN_LONG_INPUT", None)

    def test_none_without_env_is_windows(self):
        self.assertEqual(client.long_input_mode(None), "windows")

    def test_empty_and_blank_strings_are_windows(self):
        for value in ("", " ", "\t\n"):
            with self.subTest(value=value):
                self.assertEqual(client.long_input_mode(value), "windows")

    def test_off_names_in_upper_case_with_spaces(self):
        for name in OFF_NAMES:
            for value in (name.upper(), f"  {name.upper()}  ", f"\t{name.title()}\n"):
                with self.subTest(value=value):
                    self.assertEqual(client.long_input_mode(value), "off")

    def test_windows_in_upper_case_with_spaces(self):
        for value in ("WINDOWS", "  Windows ", "\twindows\n"):
            with self.subTest(value=value):
                self.assertEqual(client.long_input_mode(value), "windows")

    def test_unknown_names_fall_back_to_windows(self):
        for value in ("on", "yes", "1", "true", "o f f", "off-ish", "window"):
            with self.subTest(value=value):
                self.assertEqual(client.long_input_mode(value), "windows")


class TestLongInputModeFromEnv(unittest.TestCase):
    def test_none_reads_env_upper_case_with_spaces(self):
        with mock.patch.dict(os.environ, {"ZN_LONG_INPUT": "  TRUNCATE "}):
            self.assertEqual(client.long_input_mode(None), "off")

    def test_empty_env_is_windows(self):
        with mock.patch.dict(os.environ, {"ZN_LONG_INPUT": ""}):
            self.assertEqual(client.long_input_mode(None), "windows")

    def test_unknown_env_falls_back_to_windows(self):
        with mock.patch.dict(os.environ, {"ZN_LONG_INPUT": "sometimes"}):
            self.assertEqual(client.long_input_mode(), "windows")

    def test_explicit_value_wins_over_env(self):
        with mock.patch.dict(os.environ, {"ZN_LONG_INPUT": "off"}):
            self.assertEqual(client.long_input_mode("windows"), "windows")
            self.assertEqual(client.long_input_mode("unknown"), "windows")
        with mock.patch.dict(os.environ, {"ZN_LONG_INPUT": "windows"}):
            self.assertEqual(client.long_input_mode(" No "), "off")

    def test_explicit_empty_string_does_not_read_env(self):
        with mock.patch.dict(os.environ, {"ZN_LONG_INPUT": "off"}):
            self.assertEqual(client.long_input_mode(""), "windows")


if __name__ == "__main__":
    unittest.main()
