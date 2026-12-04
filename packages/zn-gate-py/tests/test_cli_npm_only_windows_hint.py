"""The Windows hint for npm-only commands: the npm shim name, and no suggestion of `py -m zn_gate`."""
from types import SimpleNamespace

import pytest

from zn_gate import cli, shell_names


@pytest.fixture
def windows(monkeypatch):
    monkeypatch.setattr(shell_names, "os", SimpleNamespace(name="nt"))


def test_windows_names_are_cmd_forms(windows):
    assert shell_names.npx_name() == "npx.cmd"
    assert shell_names.zn_gate_name() == "zn-gate.cmd"


def test_windows_hint_with_node_uses_cmd_forms(windows, monkeypatch):
    monkeypatch.setattr(cli, "node_available", lambda: True)
    msg = cli.npm_only_simple_message("report")
    assert "  npx.cmd -y zn-gate report\n" in msg
    assert "after npm install -g zn-gate:\n  zn-gate.cmd report\n" in msg
    # py -m zn_gate runs only the Python commands, so it must not be suggested for npm-only ones.
    assert "py -m zn_gate" not in msg


def test_windows_hint_without_node_names_no_shim(windows, monkeypatch):
    monkeypatch.setattr(cli, "node_available", lambda: False)
    msg = cli.npm_only_simple_message("report")
    assert "zn-gate.cmd" not in msg
    assert "npx.cmd" not in msg
    assert "https://nodejs.org" in msg


def test_windows_npm_only_message_uses_npx_cmd(windows, monkeypatch):
    monkeypatch.setattr(cli, "node_available", lambda: True)
    msg = cli.npm_only_message("init")
    assert "  npx.cmd -y zn-gate init\n" in msg
    assert "py -m zn_gate" not in msg
