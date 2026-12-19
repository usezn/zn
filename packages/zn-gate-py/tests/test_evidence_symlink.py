"""A symlink at the evidence log path (or its lock) is refused, never followed. Values are fictitious."""

import os

import pytest

from zn_gate import evidence

pytestmark = pytest.mark.skipif(os.name != "posix", reason="POSIX symlinks only")

EV = {"agent": "test-agent", "phase": "tool-call", "tool_name": "bash", "payload": "x", "verdict": "allow"}


def test_symlinked_log_is_refused_and_target_unchanged(tmp_path, capsys, monkeypatch):
    monkeypatch.setattr(evidence, "_last_write_warn", None)
    target = tmp_path / "other.txt"
    target.write_text("precious\n")
    os.chmod(target, 0o644)
    log = tmp_path / "evidence.jsonl"
    log.symlink_to(target)
    assert evidence.log_evidence(dict(EV), str(log)) is None
    err = capsys.readouterr().err
    assert "symbolic link" in err and "Remove the link" in err and str(log) in err
    assert target.read_text() == "precious\n"
    assert (target.stat().st_mode & 0o777) == 0o644


def test_dangling_symlink_is_not_created_through(tmp_path):
    target = tmp_path / "missing.txt"
    log = tmp_path / "evidence.jsonl"
    log.symlink_to(target)
    assert evidence.log_evidence(dict(EV), str(log)) is None
    assert not target.exists()


def test_symlinked_lock_is_refused_and_target_unchanged(tmp_path):
    target = tmp_path / "other.txt"
    target.write_text("precious\n")
    log = tmp_path / "evidence.jsonl"
    (tmp_path / "evidence.jsonl.lock").symlink_to(target)
    assert evidence.log_evidence(dict(EV), str(log), lock_wait=0.1) is None
    assert target.read_text() == "precious\n"


def test_normal_log_appends_and_verifies(tmp_path):
    log = tmp_path / "evidence.jsonl"
    assert evidence.log_evidence(dict(EV), str(log))
    assert evidence.log_evidence(dict(EV), str(log))
    assert (log.stat().st_mode & 0o777) == 0o600
    assert evidence.verify_evidence_ledger(str(log))["valid"] is True
