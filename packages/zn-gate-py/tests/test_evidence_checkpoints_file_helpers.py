"""File helpers in evidence_checkpoints: regular-file reads, exclusive writes and fsync appends."""
import os
import stat
import sys

import pytest

from zn_gate.evidence_checkpoints import (
    append_line_fsync,
    assert_regular_no_symlink,
    ensure_private_dir,
    read_regular_utf8,
    read_sidecar_lines,
    sidecar_truncated_recovery_procedure,
    write_file_exclusive,
)


def test_read_regular_utf8_returns_file_text(tmp_path):
    p = tmp_path / "note.txt"
    p.write_bytes("hello é\nsecond line\n".encode("utf-8"))
    assert read_regular_utf8(p) == "hello é\nsecond line\n"
    assert stat.S_ISREG(assert_regular_no_symlink(p).st_mode)


@pytest.mark.skipif(sys.platform == "win32", reason="symlinks need extra privileges on Windows")
def test_symlink_is_refused(tmp_path):
    target = tmp_path / "target.txt"
    target.write_text("data\n", encoding="utf-8")
    link = tmp_path / "link.txt"
    os.symlink(target, link)
    with pytest.raises(ValueError, match="Refused symlink"):
        assert_regular_no_symlink(link)
    with pytest.raises(ValueError, match="Refused symlink"):
        read_regular_utf8(link)


def test_directory_is_refused(tmp_path):
    d = tmp_path / "subdir"
    d.mkdir()
    with pytest.raises(ValueError, match="Refused non-regular file"):
        assert_regular_no_symlink(d)
    with pytest.raises(ValueError, match="Refused non-regular file"):
        read_regular_utf8(d)


def test_write_file_exclusive_creates_then_refuses_overwrite(tmp_path):
    p = tmp_path / "key.pem"
    write_file_exclusive(p, "first\n")
    assert p.read_text(encoding="utf-8") == "first\n"
    with pytest.raises(FileExistsError):
        write_file_exclusive(p, "second\n")
    assert p.read_text(encoding="utf-8") == "first\n"


@pytest.mark.skipif(os.name == "nt", reason="POSIX permission bits")
def test_ensure_private_dir_creates_dir_with_mode_0700(tmp_path):
    d = tmp_path / "keys" / "nested"
    ensure_private_dir(d)
    st = os.lstat(d)
    assert stat.S_ISDIR(st.st_mode)
    assert stat.S_IMODE(st.st_mode) == 0o700


def test_append_line_fsync_and_read_sidecar_lines(tmp_path):
    p = tmp_path / "checkpoints.jsonl"
    append_line_fsync(p, '{"n":1}')
    assert p.read_text(encoding="utf-8") == '{"n":1}\n'
    append_line_fsync(p, '{"n":2}\n')
    append_line_fsync(p, '{"n":3}')
    assert p.read_text(encoding="utf-8") == '{"n":1}\n{"n":2}\n{"n":3}\n'
    result = read_sidecar_lines(str(p))
    assert result == {
        "exists": True,
        "lines": ['{"n":1}', '{"n":2}', '{"n":3}'],
        "truncated_tail": False,
    }


def test_read_sidecar_lines_missing_file(tmp_path):
    result = read_sidecar_lines(str(tmp_path / "absent.jsonl"))
    assert result == {"exists": False, "lines": [], "truncated_tail": False}


def test_recovery_procedure_returns_text(tmp_path):
    sidecar = str(tmp_path / "checkpoints.jsonl")
    key_dir = str(tmp_path / "keys")
    text = sidecar_truncated_recovery_procedure(sidecar, key_dir)
    assert isinstance(text, str)
    assert text.strip()
    assert sidecar in text
    assert key_dir in text
