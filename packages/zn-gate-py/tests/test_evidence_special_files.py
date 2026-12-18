"""A named pipe (FIFO) at the evidence log never makes zn-gate wait: the writer, verify, export and pack refuse it at
once with a plain message, as the npm package does. A link to a regular log is still read. Values are fictitious."""

import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from zn_gate import evidence
from zn_gate._safe_io import NotRegularFileError, open_regular

pytestmark = pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="needs POSIX named pipes")

SRC = str(Path(__file__).resolve().parent.parent / "src")


def _cli(home, *args):
    env = dict(os.environ, ZN_HOME=str(home), HOME=str(home), USERPROFILE=str(home), PYTHONPATH=SRC, NO_COLOR="1")
    start = time.monotonic()
    result = subprocess.run([sys.executable, "-m", "zn_gate", *args], env=env, capture_output=True, text=True,
                            timeout=8)
    assert time.monotonic() - start < 4, "took too long"
    return result


def test_open_regular_reads_a_file_and_refuses_a_pipe_or_a_folder(tmp_path):
    (tmp_path / "a.txt").write_bytes(b"abc")
    with open_regular(str(tmp_path / "a.txt")) as f:
        assert f.read() == b"abc"
    os.mkfifo(tmp_path / "p")
    with pytest.raises(NotRegularFileError) as err:
        open_regular(str(tmp_path / "p"))
    assert err.value.strerror == "it is not a regular file"
    with pytest.raises(IsADirectoryError):
        open_regular(str(tmp_path))
    with pytest.raises(FileNotFoundError):
        open_regular(str(tmp_path / "missing"))


def test_open_regular_follows_a_link_to_a_regular_file(tmp_path):
    (tmp_path / "real").write_bytes(b"abc")
    os.symlink(tmp_path / "real", tmp_path / "link")
    with open_regular(str(tmp_path / "link")) as f:
        assert f.read() == b"abc"


def test_ledger_writer_refuses_a_pipe(tmp_path):
    log = tmp_path / "evidence.jsonl"
    os.mkfifo(log)
    start = time.monotonic()
    with pytest.raises(evidence.EvidenceLedgerError, match="not a regular file"):
        evidence.get_last_hash(str(log))
    with pytest.raises(evidence.EvidenceLedgerError, match="not a regular file"):
        with evidence._open_for_append(str(log)):
            pass
    assert time.monotonic() - start < 2


@pytest.mark.parametrize("args", [["evidence", "--verify"], ["evidence", "--export"], ["evidence", "pack", "--out", "PACK"]])
def test_cli_refuses_a_pipe_at_the_ledger(tmp_path, args):
    os.mkfifo(tmp_path / "evidence.jsonl")
    args = [str(tmp_path / "out-pack") if a == "PACK" else a for a in args]
    result = _cli(tmp_path, *args)
    assert result.returncode != 0
    assert "not a regular file" in result.stdout + result.stderr


def test_cli_still_reads_a_link_to_a_regular_ledger(tmp_path):
    real = tmp_path / "real-evidence.jsonl"
    evidence.log_evidence({"layer": "hook", "decision": "allow"}, str(real))
    assert real.stat().st_size > 0
    os.symlink(real, tmp_path / "evidence.jsonl")
    result = _cli(tmp_path, "evidence", "--export")
    assert result.returncode == 0, result.stderr
    assert '"id":"ev_' in result.stdout


def test_ledger_normal_path_still_appends_and_verifies(tmp_path):
    log = str(tmp_path / "evidence.jsonl")
    evidence.log_evidence({"layer": "hook", "decision": "allow"}, log)
    evidence.log_evidence({"layer": "hook", "decision": "block"}, log)
    assert evidence.verify_evidence_ledger(log)["valid"] is True
