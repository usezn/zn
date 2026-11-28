"""A write cut off in the last record no longer stops the log (the cut bytes are set aside and the
chain continues), and a lock left by a killed writer is broken at once."""
import json
import os
import subprocess
import sys
import time

import pytest

from zn_gate import evidence


@pytest.fixture(autouse=True)
def _reset_warnings(monkeypatch):
    monkeypatch.setattr(evidence, "_last_warn", None)
    monkeypatch.setattr(evidence, "_last_write_warn", None)


def _ledger(tmp_path, n=3):
    file = str(tmp_path / "evidence.jsonl")
    for i in range(n):
        assert evidence.log_evidence({"payload": f"example-{i}", "tool_name": "bash"}, file)
    return file


def _asides(tmp_path):
    return [n for n in os.listdir(tmp_path) if n.startswith("evidence.jsonl.truncated-")]


def test_cut_last_record_is_set_aside_and_recording_continues(tmp_path, capsys):
    file = _ledger(tmp_path)
    with open(file, "rb") as f:
        data = f.read()
    with open(file, "wb") as f:
        f.write(data[:-40])
    lines = data[:-40].decode().split("\n")
    cut = lines[-1]
    last_good = json.loads(lines[1])["record_hash"]
    assert evidence.verify_evidence_ledger(file)["truncated_tail"] is True

    rec = evidence.log_evidence({"payload": "after", "tool_name": "bash"}, file)
    assert rec is not None
    assert rec["prev_hash"] == last_good
    err = capsys.readouterr().err
    assert "was cut off" in err and "truncated-" in err
    asides = _asides(tmp_path)
    assert len(asides) == 1
    with open(tmp_path / asides[0], encoding="utf-8") as f:
        assert f.read() == cut
    v = evidence.verify_evidence_ledger(file)
    assert v["valid"] is True, v
    assert v["total"] == 3
    assert evidence.log_evidence({"payload": "again"}, file)
    assert evidence.verify_evidence_ledger(file)["total"] == 4
    assert len(_asides(tmp_path)) == 1


def test_only_a_cut_first_record_restarts_from_genesis(tmp_path):
    file = _ledger(tmp_path, 1)
    with open(file, "rb") as f:
        data = f.read()
    with open(file, "wb") as f:
        f.write(data[:30])
    rec = evidence.log_evidence({"payload": "after"}, file)
    assert rec is not None and rec["prev_hash"] == "0" * 64
    assert evidence.verify_evidence_ledger(file)["valid"] is True
    assert len(_asides(tmp_path)) == 1


def test_other_damage_is_not_repaired(tmp_path):
    for tail in (b"garbage", b'{"id":"ev_1","broken\n'):
        file = _ledger(tmp_path, 2)
        with open(file, "ab") as f:
            f.write(tail)
        with open(file, "rb") as f:
            before = f.read()
        assert evidence.log_evidence({"payload": "after"}, file) is None
        with open(file, "rb") as f:
            assert f.read() == before
        assert _asides(tmp_path) == []
        os.unlink(file)


def _dead_pid():
    p = subprocess.run([sys.executable, "-c", "import os;print(os.getpid())"], capture_output=True, text=True)
    return int(p.stdout.strip())


def test_fresh_lock_of_a_dead_process_is_broken_at_once(tmp_path):
    file = str(tmp_path / "evidence.jsonl")
    with open(file + ".lock", "w") as f:
        f.write(f"{_dead_pid()}:0123456789abcdef")
    t0 = time.monotonic()
    assert evidence.log_evidence({"payload": "x"}, file) is not None
    assert time.monotonic() - t0 < 1.0
    assert not os.path.exists(file + ".lock")
    assert evidence.verify_evidence_ledger(file)["valid"] is True


def test_fresh_lock_of_a_live_process_or_unreadable_token_is_kept(tmp_path):
    file = str(tmp_path / "evidence.jsonl")
    for token in (f"{os.getppid()}:0123456789abcdef", "", "not-a-token"):
        with open(file + ".lock", "w") as f:
            f.write(token)
        assert evidence.log_evidence({"payload": "x"}, file, lock_wait=0.15) is None, token
        with open(file + ".lock") as f:
            assert f.read() == token
