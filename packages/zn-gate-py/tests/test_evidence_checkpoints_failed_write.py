"""write_file_exclusive removes the file it created when the write fails, and never an existing one."""
import os

import pytest

from zn_gate.evidence_checkpoints import write_file_exclusive


def test_failed_write_leaves_no_file_and_retry_works(tmp_path, monkeypatch):
    target = tmp_path / "checkpoint.sig.json"

    def full_disk(fd, data):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(os, "write", full_disk)
    with pytest.raises(OSError):
        write_file_exclusive(target, "signature\n")
    monkeypatch.undo()
    assert not target.exists()

    write_file_exclusive(target, "signature\n")
    assert target.read_text() == "signature\n"


def test_failed_fsync_leaves_no_file(tmp_path, monkeypatch):
    target = tmp_path / "out.sig"

    def bad_fsync(fd):
        raise OSError(5, "I/O error")

    monkeypatch.setattr(os, "fsync", bad_fsync)
    with pytest.raises(OSError):
        write_file_exclusive(target, b"data")
    monkeypatch.undo()
    assert not target.exists()


def test_existing_file_is_refused_and_kept(tmp_path):
    target = tmp_path / "keep.sig"
    target.write_text("earlier\n")
    with pytest.raises(FileExistsError):
        write_file_exclusive(target, "new")
    assert target.read_text() == "earlier\n"
