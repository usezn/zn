"""The messages printed for commands that live only in the npm package."""
import io
import re
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

from zn_gate.cli import (
    NPM_ONLY_COMMANDS,
    NPM_ONLY_SIMPLE_COMMANDS,
    main,
    npm_only_message,
    npm_only_simple_message,
)
from zn_gate.shell_names import npx_name, zn_gate_name

NAME = re.compile(r"^[a-z]+(-[a-z]+)*$")


class TestNpmOnlyMessage(unittest.TestCase):
    def test_message_for_every_command(self):
        for cmd in sorted(NPM_ONLY_COMMANDS):
            msg = npm_only_message(cmd)
            self.assertTrue(msg.startswith(f"zn-gate {cmd}"), msg)
            self.assertIn("is in the npm package", msg)
            self.assertIn(npx_name() + " -y zn-gate init", msg)
            self.assertTrue(msg.endswith("\n"), repr(msg))


class TestNpmOnlySimpleMessage(unittest.TestCase):
    def test_message_for_every_command(self):
        for cmd in sorted(NPM_ONLY_SIMPLE_COMMANDS):
            msg = npm_only_simple_message(cmd)
            lines = msg.splitlines()
            self.assertIn(cmd, lines[0])
            self.assertIn(f"{npx_name()} -y zn-gate {cmd}", msg)
            self.assertIn(f"  {zn_gate_name()} {cmd}", lines)
            self.assertTrue(msg.endswith("\n"), repr(msg))


class TestHelpFlagAfterDoubleDash(unittest.TestCase):
    def _main(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "argv", ["zn-gate", *args]), redirect_stdout(out), redirect_stderr(err):
            code = main()
        return code, out.getvalue(), err.getvalue()

    def test_help_flag_of_the_command_to_run_is_not_a_help_request(self):
        for args in (("run", "--", "du", "-h"), ("wrap", "--", "du", "--help")):
            code, out, err = self._main(*args)
            self.assertEqual((code, out), (2, ""), args)
            self.assertIn("is in the npm package", err)

    def test_help_flag_before_the_double_dash_is_answered(self):
        for args in (("run", "-h"), ("run", "--help", "--", "du")):
            code, out, err = self._main(*args)
            self.assertEqual((code, err), (0, ""), args)
            self.assertIn("is in the npm package", out)


class TestCommandSets(unittest.TestCase):
    def test_sets_do_not_overlap(self):
        self.assertEqual(NPM_ONLY_COMMANDS & NPM_ONLY_SIMPLE_COMMANDS, frozenset())

    def test_names_are_lowercase_words(self):
        for cmd in NPM_ONLY_COMMANDS | NPM_ONLY_SIMPLE_COMMANDS:
            self.assertRegex(cmd, NAME)


if __name__ == "__main__":
    unittest.main()
