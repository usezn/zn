"""A machine shared by several users: what the Python package creates under ~/.zn must be closed to other users
whatever the umask. These tests run with umask 0, the most permissive one.
Modes are read back with & 0o777 on purpose: a scratch tree with the setgid bit shows a 0o700 folder as 0o2700.
Temporary folders and invented values only; no other user is needed, only mode bits."""
import io
import os
import sys
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

import pytest

from zn_gate import cli
from zn_gate import evidence as ev

POSIX = sys.platform != "win32"
pytestmark = pytest.mark.skipif(not POSIX, reason="POSIX modes")


def _mode(path):
    return os.lstat(path).st_mode & 0o777


@pytest.fixture
def umask0():
    old = os.umask(0)
    yield
    os.umask(old)


def test_evidence_log_folder_log_and_lock_are_private_under_umask_0(tmp_path, umask0):
    log = str(tmp_path / "state" / "evidence.jsonl")
    ev._ensure_dir(log)
    assert _mode(os.path.dirname(log)) == 0o700
    ev.log_evidence({"phase": "tool-call", "tool_name": "shell", "verdict": "allow", "payload": "echo hello",
                     "agent_environment": "modes-test"}, file_path=log)
    assert _mode(log) == 0o600
    assert not os.path.exists(log + ".lock"), "the write lock is released"
    # the lock file itself, while it is held
    token = ev._acquire_lock(log + ".lock")
    try:
        assert _mode(log + ".lock") == 0o600
    finally:
        ev._release_lock(log + ".lock", token)


def test_evidence_log_that_was_left_open_is_closed_again(tmp_path, umask0):
    log = tmp_path / "evidence.jsonl"
    log.write_text("")
    os.chmod(log, 0o644)
    ev.log_evidence({"phase": "tool-call", "tool_name": "shell", "verdict": "allow", "payload": "echo hello",
                     "agent_environment": "modes-test"}, file_path=str(log))
    assert _mode(log) == 0o600


def test_export_output_is_private_under_umask_0(tmp_path, umask0):
    target = tmp_path / "out.txt"
    cli._write_export_output(str(target), "records\n")
    assert _mode(target) == 0o600
    assert [p.name for p in tmp_path.iterdir()] == ["out.txt"], "no temporary file is left behind"


def _run_check():
    out, err = io.StringIO(), io.StringIO()
    with mock.patch("sys.argv", ["zn-gate", "check"]), redirect_stdout(out), redirect_stderr(err):
        code = cli.main()
    return code, out.getvalue() + err.getvalue()


def test_check_warns_about_an_open_state_folder_and_is_silent_when_private(tmp_path, monkeypatch):
    zn = tmp_path / ".zn"
    zn.mkdir(mode=0o700)
    os.chmod(zn, 0o700)
    (zn / "evidence.jsonl").write_text("")
    os.chmod(zn / "evidence.jsonl", 0o600)
    monkeypatch.setenv("ZN_HOME", str(zn))
    code, text = _run_check()
    assert code == 0, text
    assert "other users" not in text
    os.chmod(zn, 0o755)
    os.chmod(zn / "evidence.jsonl", 0o644)
    code, text = _run_check()
    assert code == 0, "a warning never changes the exit code"
    warned = [l for l in text.splitlines() if l.startswith("Warning:") and "other users" in l]
    assert len(warned) == 2, text
    assert any(f"chmod 700 {zn}" in l for l in warned)
    assert any(f"chmod 600 {zn / 'evidence.jsonl'}" in l for l in warned)
