"""
`evidence --export --output FILE` writes through a temp file and a rename: a kill or a full disk leaves the previous
export or the new one, never a cut file. Only temporary directories and invented values.
"""

import os
import subprocess
import sys
import time

import pytest

from zn_gate import cli


def test_write_replaces_the_file_and_leaves_no_temp(tmp_path):
    out = tmp_path / "export.jsonl"
    out.write_text("old\n", encoding="utf-8")
    cli._write_text_atomic(str(out), '{"a":1}\n')
    assert out.read_bytes() == b'{"a":1}\n'
    assert [p.name for p in tmp_path.iterdir()] == ["export.jsonl"]


def test_newlines_are_kept_as_is(tmp_path):
    out = tmp_path / "export.csv"
    cli._write_text_atomic(str(out), "a\nb\n")
    assert out.read_bytes() == b"a\nb\n"


def test_a_failure_before_the_rename_keeps_the_old_export_and_removes_the_temp(tmp_path, monkeypatch):
    out = tmp_path / "export.jsonl"
    out.write_text("old\n", encoding="utf-8")

    def boom(_fd):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(os, "fsync", boom)
    with pytest.raises(OSError):
        cli._write_text_atomic(str(out), "new\n")
    assert out.read_text(encoding="utf-8") == "old\n"
    assert [p.name for p in tmp_path.iterdir()] == ["export.jsonl"]


@pytest.mark.skipif(os.name == "nt", reason="uses SIGKILL")
def test_a_kill_before_the_rename_keeps_the_old_export(tmp_path):
    out = tmp_path / "export.jsonl"
    out.write_text("old\n", encoding="utf-8")
    code = (
        "import os, signal, sys\n"
        "from zn_gate import cli\n"
        "os.replace = lambda a, b: os.kill(os.getpid(), signal.SIGKILL)\n"
        "cli._write_text_atomic(sys.argv[1], 'new\\n')\n"
    )
    env = dict(os.environ, HOME=str(tmp_path), USERPROFILE=str(tmp_path), ZN_HOME=str(tmp_path))
    r = subprocess.run([sys.executable, "-c", code, str(out)], env=env)
    assert r.returncode < 0
    assert out.read_text(encoding="utf-8") == "old\n"
    temps = [p for p in tmp_path.iterdir() if p.name.endswith(".zn-tmp")]
    assert len(temps) == 1
    # The next export removes the stale temp (older than a minute) and leaves only the file.
    old = time.time() - 120
    os.utime(temps[0], (old, old))
    cli._write_text_atomic(str(out), "next\n")
    assert [p.name for p in tmp_path.iterdir()] == ["export.jsonl"]
    assert out.read_text(encoding="utf-8") == "next\n"


@pytest.mark.skipif(os.name == "nt", reason="uses file modes")
def test_the_sweep_touches_only_this_files_stale_temps(tmp_path):
    out = tmp_path / "export.jsonl"
    stale = tmp_path / ".export.jsonl.123.0123456789abcdef.zn-tmp"
    recent = tmp_path / ".export.jsonl.124.0123456789abcdef.zn-tmp"
    other = tmp_path / ".other.jsonl.123.0123456789abcdef.zn-tmp"
    wrong = tmp_path / ".export.jsonl.notapid.0123456789abcdef.zn-tmp"
    for p in (stale, recent, other, wrong):
        p.write_text("x", encoding="utf-8")
    old = time.time() - 120
    for p in (stale, other, wrong):
        os.utime(p, (old, old))
    cli._write_text_atomic(str(out), "x\n")
    left = {p.name for p in tmp_path.iterdir()}
    assert stale.name not in left
    assert {recent.name, other.name, wrong.name} <= left
