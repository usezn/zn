"""Decisions of the destructive-command check for a PowerShell -EncodedCommand value: a valid encoded harmless command is
allowed, a valid encoded protected command is blocked, and a value that is not base64 is refused (fail closed).
Fictitious values only; nothing here is run."""

import base64

import pytest

from zn_gate.destructive import check_command

ENCODED_FLAGS = ["-enc", "-EncodedCommand", "-ENCODEDCOMMAND", "-e", "-ec", "/ec", "/e"]


def _enc(text):
    return base64.b64encode(text.encode("utf-16-le")).decode("ascii")


def _rule(cmd):
    r = check_command(cmd)
    return r.verdict, r.rule


@pytest.mark.parametrize("flag", ENCODED_FLAGS)
def test_valid_encoded_harmless_command_is_allowed(flag):
    assert _rule("pwsh " + flag + " " + _enc("Get-ChildItem")) == ("allow", "none")


@pytest.mark.parametrize("flag", ENCODED_FLAGS)
def test_valid_encoded_protected_command_is_blocked(flag):
    cmd = "pwsh -NoProfile " + flag + " " + _enc("Remove-Item -Recurse -Force C:\\ #")
    assert _rule(cmd) == ("block", "destructive:rm_root_home")


def test_protected_command_is_still_blocked_after_a_trailing_odd_byte():
    # The decoder drops an incomplete trailing UTF-16 unit; the command before it is still read.
    value = base64.b64encode("Remove-Item -Recurse -Force C:\\ #".encode("utf-16-le") + b"\x01").decode("ascii")
    assert _rule("pwsh -enc " + value) == ("block", "destructive:rm_root_home")


@pytest.mark.parametrize("value", ["!!!!", "abcde", "ab cd"])
@pytest.mark.parametrize("flag", ["-enc", "-EncodedCommand", "-e", "-ec", "/ec"])
def test_encoded_value_that_is_not_base64_is_blocked(flag, value):
    assert _rule("pwsh " + flag + " " + value)[0] == "block"


UNDECODABLE = ("block", "destructive:encoded_command_undecodable")
# Bad padding, a length no base64 text has, an empty value, and bytes that are not UTF-16LE text (a lone surrogate).
LONE_SURROGATE = base64.b64encode(b"\x00\xd8").decode("ascii")


@pytest.mark.parametrize("flag", ENCODED_FLAGS)
@pytest.mark.parametrize("value", ["!!!!", "abcde", "QUJD===", "''", LONE_SURROGATE])
def test_undecodable_encoded_value_is_refused_with_its_own_rule(flag, value):
    assert _rule("pwsh " + flag + " " + value) == UNDECODABLE


def test_undecodable_value_after_other_options_is_refused():
    assert _rule("powershell -NoProfile -NonInteractive -enc !!!!") == UNDECODABLE


def test_reason_says_the_encoded_command_could_not_be_decoded():
    assert "encoded command that could not be decoded" in check_command("pwsh -enc !!!!").reason


def test_harmless_command_with_a_trailing_odd_byte_is_allowed():
    value = base64.b64encode("Get-ChildItem".encode("utf-16-le") + b"\x01").decode("ascii")
    assert _rule("pwsh -enc " + value) == ("allow", "none")


def test_flag_without_a_value_is_not_read_as_an_encoded_value():
    assert _rule("pwsh -NoProfile -enc") == ("allow", "none")
