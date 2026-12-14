"""is_verbose for each ZN_VERBOSE value, read from a mapping passed in.

The table matches the one in the Node.js test (packages/zn-gate/test/verbose.test.js),
so both packages give the same answer for the same environment."""

import os
import unittest
from unittest import mock

from zn_gate.verbose import is_verbose

UNSET = object()

# (ZN_VERBOSE value, expected answer). Only the exact string "1" turns the detail on.
ZN_VERBOSE_TABLE = [
    (UNSET, False),
    ("", False),
    ("0", False),
    ("1", True),
    ("true", False),
    ("TRUE", False),
    ("false", False),
    ("yes", False),
    (" ", False),
    (" 1", False),
    ("1 ", False),
    (" 1 ", False),
]


class TestZnVerboseValues(unittest.TestCase):
    def test_each_value(self):
        for value, expected in ZN_VERBOSE_TABLE:
            env = {} if value is UNSET else {"ZN_VERBOSE": value}
            with self.subTest(value=None if value is UNSET else value):
                self.assertIs(is_verbose(env), expected)

    def test_unrelated_variable_does_not_turn_it_on(self):
        self.assertFalse(is_verbose({"VERBOSE": "1"}))
        self.assertFalse(is_verbose({"ZN_DEBUG": "1"}))
        self.assertFalse(is_verbose({"zn_verbose": "1"}))
        self.assertFalse(is_verbose({"ZN_VERBOSE_EXTRA": "1", "HOME": "/tmp/example-home"}))

    def test_unrelated_variable_does_not_turn_it_off(self):
        self.assertTrue(is_verbose({"ZN_VERBOSE": "1", "VERBOSE": "0", "DEBUG": "express:*"}))

    def test_debug_padded_with_spaces(self):
        for value in ["   ", ",", " , "]:
            with self.subTest(debug=value):
                self.assertFalse(is_verbose({"DEBUG": value}))
        for value in [" zn ", "  zn-gate:x,"]:
            with self.subTest(debug=value):
                self.assertTrue(is_verbose({"DEBUG": value}))

    def test_zn_verbose_zero_does_not_hide_debug_zn(self):
        self.assertTrue(is_verbose({"ZN_VERBOSE": "0", "DEBUG": "zn"}))


class TestDefaultEnvironment(unittest.TestCase):
    """With no mapping, is_verbose reads the process environment."""

    def test_reads_os_environ_when_no_mapping_given(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertFalse(is_verbose())
            os.environ["ZN_VERBOSE"] = "1"
            self.assertTrue(is_verbose())
            os.environ["ZN_VERBOSE"] = "yes"
            self.assertFalse(is_verbose())

    def test_mapping_given_ignores_os_environ(self):
        with mock.patch.dict(os.environ, {"ZN_VERBOSE": "1", "DEBUG": "zn"}, clear=True):
            self.assertFalse(is_verbose({}))


if __name__ == "__main__":
    unittest.main()
