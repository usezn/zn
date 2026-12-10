"""
Evidence export and pack: a failure to WRITE (the private copy of the log, or standard output) is reported
as a write failure, not as a read failure; an export from a read-only zn folder is refused with that plain
error (the live log is never read instead of a private copy); a full disk gives one plain line; a closed pipe ends quietly with 141.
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
def test_export_from_a_read_only_zn_folder_is_refused_not_read_in_place(tmp_path, fmt):
    zn_home = str(tmp_path / "zn")
    _ledger(zn_home)
    os.chmod(zn_home, 0o500)
    try:
        r = _cli(zn_home, "--export", "--format", fmt)
        before = os.listdir(zn_home)
    finally:
        os.chmod(zn_home, 0o700)
    assert r.returncode == 1, r.stderr
    assert "example_tool" not in r.stdout
    assert "Cannot make a private copy of the evidence log:" in r.stderr + r.stdout
    assert before == ["evidence.jsonl"]


@pytest.mark.parametrize("fmt", FORMATS)
def test_no_private_folder_means_no_export_and_the_live_log_is_not_opened(tmp_path, monkeypatch, fmt):
    p = _ledger(str(tmp_path / "zn"))

    def boom(*a, **k):
        raise OSError(errno.EROFS, "Read-only file system")

    monkeypatch.setattr(ts, "private_work_dir", boom)
    real_open_regular = ts.open_regular
    opened = []
    monkeypatch.setattr(ts, "open_regular", lambda path, *a, **k: (opened.append(path), real_open_regular(path, *a, **k))[1])
    res = export_evidence_ledger(p, fmt)
    assert res["read_error"] is True and res["valid"] is False
    assert res["error"] == "Cannot make a private copy of the evidence log: Read-only file system"
    assert "example_tool" not in res["content"]
    # Only the open that fails closed: the log is never read, in place or otherwise.
    assert opened == [p]


@pytest.mark.parametrize("fmt", ["jsonl", "csv"])
def test_plain_export_reads_one_snapshot(tmp_path, monkeypatch, fmt):
    p = _ledger(str(tmp_path / "zn"))
    snapshots = []
    real = ts.ledger_snapshot

    def spy(path, *a, **k):
        cm = real(path, *a, **k)

        class _W:
            def __enter__(self):
                s = cm.__enter__()
                snapshots.append(s)
                return s

            def __exit__(self, *e):
                return cm.__exit__(*e)

        return _W()

    monkeypatch.setattr(ts, "ledger_snapshot", spy)
    res = ts.export_plain(p, fmt)
    assert res["valid"] is True and "example_tool_2" in res["content"]
    assert len(snapshots) == 1 and snapshots[0] != p


@pytest.mark.skipif(os.name != "posix", reason="needs posix")
def test_other_stdout_oserror_gives_the_plain_error_not_a_name_error(tmp_path):
    zn_home = str(tmp_path / "zn")
    _ledger(zn_home)
    code = (
        "import sys, errno, os\n"
        "FD = os.open(os.devnull, os.O_WRONLY)\n"
        "class B:\n"
        "    def write(self, d): raise OSError(errno.EIO, 'Input/output error')\n"
        "    def flush(self): pass\n"
        "class S:\n"
        "    buffer = B()\n"
        "    def write(self, d): pass\n"
        "    def flush(self): pass\n"
        "    def fileno(self): return FD\n"
        "    def isatty(self): return False\n"
        "    encoding = 'utf-8'\n"
        "    errors = 'strict'\n"
        "sys.stdout = S()\n"
        "sys.argv = ['zn-gate', 'evidence', '--export']\n"
        "from zn_gate import cli\n"
        "sys.exit(cli.main())\n"
    )
    r = subprocess.run([sys.executable, "-c", code], env=_env(zn_home), capture_output=True, text=True, timeout=120)
    assert r.returncode == 1, r.stderr
    assert "NameError" not in r.stderr and "Traceback" not in r.stderr
    assert r.stderr.startswith("zn-gate: the export was not saved."), r.stderr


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
