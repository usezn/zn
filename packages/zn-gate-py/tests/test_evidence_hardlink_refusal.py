"""Evidence ledger and checkpoint sidecar writers refuse hard links and foreign-owned files.

Covers _safe_io.append_line_safe, evidence._open_for_append / log_evidence, and
evidence_checkpoints.append_line_fsync. Uses temporary folders and fictitious data only."""

from __future__ import annotations

import os
import stat
from unittest import mock

import pytest

from zn_gate import evidence, evidence_checkpoints
from zn_gate._safe_io import (
    ForeignOwnerError,
    LinkError,
    NotRegularFileError,
    append_line_safe,
)

posix_only = pytest.mark.skipif(os.name != "posix", reason="POSIX modes, uids and fifos only")


def _try_hardlink(src, dst):
    try:
        os.link(src, dst)
    except OSError as e:
        pytest.skip(f"hard links not supported here ({e})")


def test_append_line_safe_appends_normal_file_and_refuses_hardlink(tmp_path):
    normal = tmp_path / "normal.log"
    append_line_safe(normal, "line1\n")
    append_line_safe(normal, "line2\n")
    assert normal.read_text(encoding="utf-8") == "line1\nline2\n"

    victim = tmp_path / "victim.txt"
    victim.write_text("keep\n", encoding="utf-8")
    linked = tmp_path / "linked.log"
    _try_hardlink(victim, linked)

    with pytest.raises(LinkError, match="hard link"):
        append_line_safe(linked, "injected\n")
    assert victim.read_text(encoding="utf-8") == "keep\n"


@posix_only
def test_append_line_safe_refuses_symlink_fifo_and_foreign_owner(tmp_path):
    target = tmp_path / "target.txt"
    target.write_text("keep\n", encoding="utf-8")
    sym = tmp_path / "sym.log"
    os.symlink(target, sym)
    with pytest.raises(LinkError, match="is a link"):
        append_line_safe(sym, "injected\n")
    assert target.read_text(encoding="utf-8") == "keep\n"

    pipe = tmp_path / "pipe.log"
    os.mkfifo(pipe)
    with pytest.raises(NotRegularFileError, match="not a regular file"):
        append_line_safe(pipe, "injected\n")

    owned = tmp_path / "owned.log"
    owned.write_text("keep\n", encoding="utf-8")
    other_uid = os.geteuid() + 1
    with mock.patch("os.geteuid", return_value=other_uid):
        with pytest.raises(ForeignOwnerError, match="another user"):
            append_line_safe(owned, "injected\n")
    assert owned.read_text(encoding="utf-8") == "keep\n"


def test_ledger_refuses_hardlink_without_writing_or_chmodding(tmp_path, monkeypatch, capsys):
    victim = tmp_path / "victim.txt"
    victim.write_text("", encoding="utf-8")
    if os.name == "posix":
        os.chmod(victim, 0o644)
    ledger = tmp_path / "evidence.jsonl"
    _try_hardlink(victim, ledger)

    with pytest.raises(evidence.EvidenceLedgerError, match="hard link"):
        with evidence._open_for_append(str(ledger)):
            pass

    monkeypatch.setattr(evidence, "_last_write_warn", None)
    res = evidence.log_evidence({"agent": "t", "payload": "ok", "verdict": "allow"}, file_path=str(ledger))
    assert res is None
    assert victim.read_text(encoding="utf-8") == ""
    if os.name == "posix":
        assert stat.S_IMODE(os.stat(victim).st_mode) == 0o644
    err = capsys.readouterr().err
    assert "hard link" in err


@posix_only
def test_ledger_refuses_foreign_owner_without_writing(tmp_path, monkeypatch, capsys):
    ledger = tmp_path / "evidence.jsonl"
    ledger.write_text("", encoding="utf-8")
    os.chmod(ledger, 0o644)
    other_uid = os.geteuid() + 1

    with mock.patch("os.geteuid", return_value=other_uid):
        with pytest.raises(evidence.EvidenceLedgerError, match="another user"):
            with evidence._open_for_append(str(ledger)):
                pass
        monkeypatch.setattr(evidence, "_last_write_warn", None)
        res = evidence.log_evidence({"agent": "t", "payload": "ok", "verdict": "allow"}, file_path=str(ledger))
        assert res is None

    assert ledger.read_text(encoding="utf-8") == ""
    assert stat.S_IMODE(os.stat(ledger).st_mode) == 0o644
    assert "another user" in capsys.readouterr().err


def test_checkpoint_sidecar_refuses_hardlink_without_writing_or_chmodding(tmp_path):
    victim = tmp_path / "victim.jsonl"
    victim.write_text("keep\n", encoding="utf-8")
    if os.name == "posix":
        os.chmod(victim, 0o644)
    sidecar = tmp_path / "evidence.checkpoints.jsonl"
    _try_hardlink(victim, sidecar)

    with pytest.raises(ValueError, match="hard link"):
        evidence_checkpoints.append_line_fsync(sidecar, '{"seq":1}')

    assert victim.read_text(encoding="utf-8") == "keep\n"
    if os.name == "posix":
        assert stat.S_IMODE(os.stat(victim).st_mode) == 0o644


@posix_only
def test_checkpoint_sidecar_refuses_foreign_owner(tmp_path):
    sidecar = tmp_path / "evidence.checkpoints.jsonl"
    sidecar.write_text("keep\n", encoding="utf-8")
    os.chmod(sidecar, 0o644)
    other_uid = os.geteuid() + 1

    with mock.patch("os.geteuid", return_value=other_uid):
        with pytest.raises(ValueError, match="another user"):
            evidence_checkpoints.append_line_fsync(sidecar, '{"seq":1}')

    assert sidecar.read_text(encoding="utf-8") == "keep\n"
    assert stat.S_IMODE(os.stat(sidecar).st_mode) == 0o644
