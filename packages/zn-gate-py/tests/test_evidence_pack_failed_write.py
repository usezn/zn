"""_write_new removes the file it created when the write fails, and never an existing one."""
import os

import pytest

from zn_gate.evidence_pack import _write_new


def test_failed_write_leaves_no_file_and_retry_works(tmp_path, monkeypatch):
    target = tmp_path / "manifest.json"

    def full_disk(fd, data):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(os, "write", full_disk)
    with pytest.raises(OSError):
        _write_new(str(target), b"{}\n")
    monkeypatch.undo()
    assert not target.exists()

    meta = _write_new(str(target), b"{}\n")
    assert target.read_bytes() == b"{}\n"
    assert meta["bytes"] == 3


def test_short_writes_are_completed(tmp_path, monkeypatch):
    target = tmp_path / "records.jsonl"
    real = os.write

    def one_byte(fd, data):
        return real(fd, bytes(data[:1]))

    monkeypatch.setattr(os, "write", one_byte)
    _write_new(str(target), b"abcdef")
    monkeypatch.undo()
    assert target.read_bytes() == b"abcdef"


def test_existing_file_is_refused_and_kept(tmp_path):
    target = tmp_path / "manifest.json"
    target.write_text("earlier\n")
    with pytest.raises(FileExistsError):
        _write_new(str(target), b"new")
    assert target.read_text() == "earlier\n"
