"""
Evidence export and pack: a failure to WRITE (the private copy of the log, or standard output) is reported
as a write failure, not as a read failure; an export works from a read-only zn folder (the log is read where
it is, as the npm package does); a full disk gives one plain line; a closed pipe ends quietly with 141.
Only temporary folders and invented values.
"""

import errno
import os
import shutil
import stat
import subprocess
import sys

import pytest

from zn_gate import evidence_timesketch as ts
from zn_gate.evidence import export_evidence_ledger, log_evidence

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src")
POSIX_USER = os.name == "posix" and hasattr(os, "getuid") and os.getuid() != 0
FORMATS = ["jsonl", "csv", "timesketch", "timesketch-csv", "ocsf"]


def _ledger(zn_home, n=3):
    os.makedirs(zn_home, exist_ok=True)
    path = os.path.join(zn_home, "evidence.jsonl")
    for i in range(n):
        assert log_evidence({"verdict": "allow", "phase": "pre", "tool_name": f"example_tool_{i}"}, path)
    return path


def _env(zn_home):
    env = dict(os.environ)
    env["PYTHONPATH"] = SRC + os.pathsep + env.get("PYTHONPATH", "")
    env["HOME"] = env["USERPROFILE"] = os.path.dirname(zn_home)
    env["ZN_HOME"] = zn_home
    env["ZN_STATS"] = "off"
    return env


def _cli(zn_home, *args, stdout=subprocess.PIPE):
    return subprocess.run([sys.executable, "-m", "zn_gate.cli", "evidence", *args],
                          env=_env(zn_home), stdout=stdout, stderr=subprocess.PIPE, text=True, timeout=120)


@pytest.mark.parametrize("fmt", FORMATS)
def test_copy_write_failure_is_not_called_a_read_failure(tmp_path, monkeypatch, fmt):
    p = _ledger(str(tmp_path / "zn"))
    real_open = open

    def fake_open(file, mode="r", *a, **k):
        if "x" in mode:
            raise OSError(errno.EFBIG, "File too large")
        return real_open(file, mode, *a, **k)

    monkeypatch.setattr("builtins.open", fake_open)
    with pytest.raises(ts.EvidenceLedgerError) as e:
        with ts.ledger_snapshot(p):
            pass
    assert str(e.value) == "Cannot make a private copy of the evidence log: File too large"
    res = export_evidence_ledger(p, fmt)
    assert res["read_error"] is True and res["valid"] is False
    assert res["error"].startswith("Cannot make a private copy of the evidence log:")


@pytest.mark.skipif(not POSIX_USER, reason="needs a non-root POSIX user")
def test_pack_from_a_read_only_zn_folder_says_the_copy_cannot_be_made(tmp_path):
    zn_home = str(tmp_path / "zn")
    _ledger(zn_home)
    out = str(tmp_path / "pack")
    os.chmod(zn_home, 0o500)
    try:
        r = _cli(zn_home, "pack", "--out", out)
    finally:
        os.chmod(zn_home, 0o700)
    assert r.returncode == 1, r.stderr
    assert "Cannot make a private copy of the evidence log:" in r.stderr
    assert "Cannot read the evidence log" not in r.stderr
    assert not os.path.exists(out)


@pytest.mark.skipif(not POSIX_USER, reason="needs a non-root POSIX user")
@pytest.mark.parametrize("fmt", FORMATS)
def test_export_works_from_a_read_only_zn_folder(tmp_path, fmt):
    zn_home = str(tmp_path / "zn")
    _ledger(zn_home)
    os.chmod(zn_home, 0o500)
    try:
        r = _cli(zn_home, "--export", "--format", fmt)
        before = os.listdir(zn_home)
    finally:
        os.chmod(zn_home, 0o700)
    assert r.returncode == 0, r.stderr
    assert "example_tool_2" in r.stdout
    assert before == ["evidence.jsonl"]


@pytest.mark.skipif(not os.path.exists("/dev/full") or os.name != "posix", reason="needs /dev/full")
def test_full_disk_on_stdout_prints_one_plain_line(tmp_path):
    zn_home = str(tmp_path / "zn")
    _ledger(zn_home)
    with open("/dev/full", "wb") as full:
        r = _cli(zn_home, "--export", stdout=full)
    assert r.returncode == 1
    lines = [ln for ln in r.stderr.splitlines() if ln.strip()]
    assert len(lines) == 1, r.stderr
    assert lines[0].startswith("zn-gate: the export was not saved. The disk that holds the output is full.")
    assert "Traceback" not in r.stderr


@pytest.mark.skipif(shutil.which("bash") is None or os.name != "posix", reason="needs bash")
def test_closed_pipe_ends_quietly_with_141(tmp_path):
    zn_home = str(tmp_path / "zn")
    _ledger(zn_home, n=1500)  # more than a pipe holds, so the reader closes while the export is written
    script = '"$PY" -m zn_gate.cli evidence --export | head -c 1 > /dev/null; echo "rc=${PIPESTATUS[0]}"'
    env = _env(zn_home)
    env["PY"] = sys.executable
    r = subprocess.run(["bash", "-c", script], env=env, capture_output=True, text=True, timeout=120)
    assert "rc=141" in r.stdout, r.stdout + r.stderr
    assert r.stderr == ""
