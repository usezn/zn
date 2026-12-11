"""The Windows object-manager prefix \\??\\ names the same place as the extended-length prefix \\\\?\\ (\\??\\C:\\x is
C:\\x). Static checks only: strings given to the evaluators; nothing is run and no real path is read. Mirrors
packages/zn-gate/test/policy_nt_path_prefix.test.js for the text rules."""

import sys

import pytest

from zn_gate.rules import evaluate
from zn_gate.win_path import has_unresolved_device_path, normalize_win32_spelling, normalize_win32_text


@pytest.fixture(autouse=True)
def _windows_host(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")


def blocked(text):
    return evaluate(text).verdict == "block"


@pytest.mark.parametrize("text, want", [
    ("\\??\\C:\\Users\\x", "C:\\Users\\x"),
    ("/??/C:/Users/x", "C:/Users/x"),
    ("\\??\\UNC\\localhost\\c$\\Users\\x", "c:\\Users\\x"),
    ("\\??\\c:", "c:/"),
])
def test_nt_prefix_maps_to_the_drive_form(text, want):
    assert normalize_win32_spelling(text) == (want, False)


@pytest.mark.parametrize("text", ["\\??\\UNC\\wsl$\\Ubuntu\\home\\x\\.zn", "\\??\\Volume{x}\\a", "/??/GLOBALROOT/Device/x"])
def test_nt_prefix_without_a_drive_is_unresolved(text):
    assert normalize_win32_spelling(text)[1] is True
    assert has_unresolved_device_path("cat " + text)


@pytest.mark.parametrize("text", [
    "cat \\??\\C:\\Users\\x\\.zn\\config.json",
    "cat /??/C:/Users/x/.zn/config.json",
    "cat \\??\\c:\\users\\x\\.ZN",
    "cat \\??\\UNC\\localhost\\c$\\Users\\x\\.zn\\config.json",
    "cat \\??\\UNC\\wsl$\\Ubuntu\\home\\pposix\\.zn\\config.json",
    "Get-Content \\??\\C:\\Users\\x\\.zn\\config.json",
])
def test_zn_folder_with_the_nt_prefix_is_refused(text):
    assert blocked(text)


@pytest.mark.parametrize("text", [
    "cat \\??\\C:\\Users\\x\\.npmrc",
    "cat /??/C:/Users/x/.pypirc",
])
def test_registry_tokens_with_the_nt_prefix_are_refused(text):
    assert blocked(text)


@pytest.mark.parametrize("text", [
    "cat \\??\\C:\\Users\\x\\proj\\notes.txt",
    "cat \\??\\C:\\Users\\x\\proj\\.npmrc",
    "cat \\??\\C:\\Users\\x\\proj\\.zn\\notes.txt",
])
def test_project_files_with_the_nt_prefix_keep_their_verdict(text):
    plain = text.replace("\\??\\", "", 1)
    assert blocked(text) == blocked(plain)
    assert not blocked(text)


@pytest.mark.parametrize("cmd", ["rm -rf '\\??\\C:\\Windows\\System32'", "rm -rf '/??/C:/Windows/System32'"])
def test_rm_of_system32_with_the_nt_prefix_is_blocked(cmd):
    from zn_gate.destructive import check_command

    assert check_command(cmd).verdict == "block"


def test_text_normalisation_maps_the_nt_prefix():
    assert normalize_win32_text("cat \\??\\C:\\Users\\x\\.zn") == "cat C:\\Users\\x\\.zn"
