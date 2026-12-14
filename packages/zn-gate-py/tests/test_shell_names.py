"""npx.cmd on Windows, npx elsewhere, in the messages that tell a person what to type."""
import unittest
from unittest import mock

import pytest

from zn_gate import shell_names
from zn_gate.cli import npm_only_message
from zn_gate.shell_names import npx_name


class TestNpxName(unittest.TestCase):
    def test_windows_uses_the_cmd_shim(self):
        with mock.patch("zn_gate.shell_names.os.name", "nt"):
            self.assertEqual(npx_name(), "npx.cmd")

    def test_posix_is_unchanged(self):
        with mock.patch("zn_gate.shell_names.os.name", "posix"):
            self.assertEqual(npx_name(), "npx")

    def test_init_message_names_the_cmd_form_on_windows(self):
        with mock.patch("zn_gate.shell_names.os.name", "nt"):
            msg = npm_only_message("init")
        self.assertIn("  npx.cmd -y zn-gate init\n", msg)

    def test_init_message_is_unchanged_on_posix(self):
        with mock.patch("zn_gate.shell_names.os.name", "posix"):
            msg = npm_only_message("init")
        self.assertIn("  npx -y zn-gate init\n", msg)
        self.assertNotIn("npx.cmd", msg)

    def test_secret_follow_up_names_the_cmd_forms_typed_on_windows(self):
        from zn_gate.mcp_secrets import mcp_next_step
        with mock.patch("zn_gate.shell_names.os.name", "nt"), mock.patch("zn_gate.mcp_secrets.node_available", return_value=True):
            msg = mcp_next_step("environment variable", "API_KEY")
        self.assertIn("run npx.cmd -y zn-gate secret set ", msg)
        self.assertIn("run zn.cmd secret allow ", msg)
        self.assertIn("which lets the server receive the value through zn.", msg)
        self.assertIn("set the server's command to zn (written zn, not zn.cmd: this file is read by the agent, not typed in a terminal) and put run, --secrets", msg)
        self.assertNotIn("run zn secret allow", msg)
        self.assertNotIn("npx.cmd -y zn-gate run", msg)

    def test_secret_follow_up_without_node_names_no_npx_command(self):
        from zn_gate.mcp_secrets import mcp_next_step
        for os_name in ("nt", "posix"):
            with mock.patch("zn_gate.shell_names.os.name", os_name), mock.patch("zn_gate.mcp_secrets.node_available", return_value=False):
                msg = mcp_next_step("environment variable", "API_KEY")
            self.assertNotIn("npx", msg)

    def test_secret_follow_up_is_unchanged_on_posix(self):
        from zn_gate.mcp_secrets import mcp_next_step
        with mock.patch("zn_gate.shell_names.os.name", "posix"), mock.patch("zn_gate.mcp_secrets.node_available", return_value=True):
            msg = mcp_next_step("environment variable", "API_KEY")
        self.assertIn("run npx -y zn-gate secret set ", msg)
        self.assertIn("run zn secret allow ", msg)
        self.assertNotIn(".cmd", msg)


class TestShellNames(unittest.TestCase):
    def test_zn_gate_name_is_cmd_on_windows(self):
        from zn_gate import shell_names
        with mock.patch("zn_gate.shell_names.os.name", "nt"):
            self.assertEqual(shell_names.zn_gate_name(), "zn-gate.cmd")
            self.assertEqual(shell_names.zn_name(), "zn.cmd")
        with mock.patch("zn_gate.shell_names.os.name", "posix"):
            self.assertEqual(shell_names.zn_gate_name(), "zn-gate")
            self.assertEqual(shell_names.zn_name(), "zn")

    def test_npm_only_note_names_the_cmd_shim_on_windows(self):
        from zn_gate import cli
        with mock.patch("zn_gate.shell_names.os.name", "nt"), mock.patch("zn_gate.cli.node_available", return_value=True):
            msg = cli.npm_only_simple_message("connect")
        self.assertIn("  npx.cmd -y zn-gate connect", msg)
        self.assertIn("  zn-gate.cmd connect", msg)


_NAME_FUNCTIONS = (
    ("npx_name", "npx"),
    ("zn_name", "zn"),
    ("zn_gate_name", "zn-gate"),
)


@pytest.mark.parametrize("func_name,plain", _NAME_FUNCTIONS)
def test_windows_form_is_the_plain_name_plus_cmd(monkeypatch, func_name, plain):
    monkeypatch.setattr(shell_names.os, "name", "nt")
    assert getattr(shell_names, func_name)() == plain + ".cmd"


@pytest.mark.parametrize("os_name", ["posix", "java"])
@pytest.mark.parametrize("func_name,plain", _NAME_FUNCTIONS)
def test_every_other_system_gets_the_plain_name(monkeypatch, func_name, plain, os_name):
    monkeypatch.setattr(shell_names.os, "name", os_name)
    name = getattr(shell_names, func_name)()
    assert name == plain
    assert not name.endswith((".cmd", ".ps1", ".exe"))


@pytest.mark.parametrize("func_name,plain", _NAME_FUNCTIONS)
def test_name_follows_the_platform_on_each_call(monkeypatch, func_name, plain):
    func = getattr(shell_names, func_name)
    monkeypatch.setattr(shell_names.os, "name", "nt")
    assert func() == plain + ".cmd"
    monkeypatch.setattr(shell_names.os, "name", "posix")
    assert func() == plain
    monkeypatch.setattr(shell_names.os, "name", "nt")
    assert func() == plain + ".cmd"


if __name__ == "__main__":
    unittest.main()
