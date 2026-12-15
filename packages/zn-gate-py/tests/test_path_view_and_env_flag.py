"""The path view used by the sensitive path rules, and the reader of the hardening env flags.

The path view does not read HOME: home variables are folded to ~, and a home
directory written out in full stays a plain, lowercased path. Windows paths are
given here as plain strings, so these results are the same on every platform.
"""

import logging

import pytest

from zn_gate import rules
from zn_gate.rules import env_flag, sensitive_path_view


@pytest.fixture
def fake_home(tmp_path, monkeypatch):
    home = tmp_path / "Home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    return str(home)


@pytest.mark.parametrize("text, expected", [
    ("$HOME/.ssh/id_rsa", "~/.ssh/id_rsa"),
    ("${HOME}/.aws/credentials", "~/.aws/credentials"),
    ("~/.env", "~/.env"),
    ("~example/.ssh/id_rsa", "~/.ssh/id_rsa"),
    ("cat $PWD/.env", "cat\n.env"),
])
def test_home_variables_fold_to_tilde(fake_home, text, expected):
    assert sensitive_path_view(text) == expected


def test_home_written_in_full_is_not_folded(fake_home):
    # On Windows the temporary home has backslashes: the view then adds a second line
    # with the backslashes removed, so compare the first line only.
    lowered = fake_home.lower().replace("\\", "/")
    for text, expected in ((fake_home + "/.ssh/id_rsa", lowered + "/.ssh/id_rsa"),
                           (fake_home + "/./x/../.env", lowered + "/.env")):
        view = sensitive_path_view(text)
        assert view.split("\n")[0] == expected
        assert "~" not in view


@pytest.mark.parametrize("text, expected", [
    ("%USERPROFILE%\\.ssh\\id_rsa", "~/.ssh/id_rsa\n~"),
    ("$env:USERPROFILE\\.aws\\credentials", "~/.aws/credentials\n~"),
    ("%HOMEDRIVE%%HOMEPATH%\\.env", "~/.env\n~"),
    ("C:\\Users\\Example\\.ssh\\id_rsa", "c:/users/example/.ssh/id_rsa\nc:usersexample.sshid_rsa"),
    ('"C:\\Users\\a b\\.env"', "c:/users/a\nc:usersa\nb/.env\nb.env"),
    (".\\.env.", ".env\n..env"),
])
def test_windows_separators_as_plain_strings(fake_home, text, expected):
    assert sensitive_path_view(text) == expected


@pytest.fixture
def quiet_flags(monkeypatch):
    rules._ENV_FLAG_WARNED.clear()
    yield
    rules._ENV_FLAG_WARNED.clear()


def _warnings(caplog):
    return [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING and r.name == "zn_gate"]


@pytest.mark.parametrize("name", ["ZN_STRICT", "ZN_BLOCK_TRUNCATED", "ZN_ALLOW_TRUNCATED"])
def test_only_one_turns_a_flag_on(monkeypatch, caplog, quiet_flags, name):
    caplog.set_level(logging.WARNING, logger="zn_gate")
    monkeypatch.setenv(name, "1")
    assert env_flag(name) is True
    assert _warnings(caplog) == []


@pytest.mark.parametrize("value", [None, "", "0"])
def test_unset_empty_and_zero_are_off_and_quiet(monkeypatch, caplog, quiet_flags, value):
    caplog.set_level(logging.WARNING, logger="zn_gate")
    if value is None:
        monkeypatch.delenv("ZN_STRICT", raising=False)
    else:
        monkeypatch.setenv("ZN_STRICT", value)
    assert env_flag("ZN_STRICT") is False
    assert _warnings(caplog) == []


@pytest.mark.parametrize("value", ["true", "TRUE", "yes", "on", "01", " 1", "1 "])
def test_other_spellings_are_off_and_warn(monkeypatch, caplog, quiet_flags, value):
    caplog.set_level(logging.WARNING, logger="zn_gate")
    monkeypatch.setenv("ZN_STRICT", value)
    assert env_flag("ZN_STRICT") is False
    msgs = _warnings(caplog)
    assert len(msgs) == 1, msgs
    assert "only ZN_STRICT=1 turns it on" in msgs[0]
