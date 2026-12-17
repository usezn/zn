"""The checkpoint sidecar lock breaks a stale lock atomically (one holder at a time), and the
ledger writer reads the last hash and appends through one descriptor."""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from zn_gate import evidence, evidence_checkpoints as ck

SRC = str(Path(__file__).resolve().parents[1] / "src")
ROOT = Path(__file__).resolve().parents[2]
NODE = shutil.which("node")
NODE_EVIDENCE = ROOT / "zn-gate" / "lib" / "evidence.js"

HOLD = 0.25  # seconds each holder keeps the lock

_HOLDER = """
import os, sys, time
sys.path.insert(0, sys.argv[1])
from zn_gate import evidence_checkpoints as ck
sidecar, log, go = sys.argv[2], sys.argv[3], float(sys.argv[4])
while time.time() < go:
    time.sleep(0.001)
def work():
    start = time.time_ns()
    time.sleep(float(sys.argv[5]))
    fd = os.open(log, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    os.write(fd, f"{start} {time.time_ns()}\\n".encode())
    os.close(fd)
try:
    ck._with_sidecar_lock(sidecar, work)
except RuntimeError:
    fd = os.open(log + ".busy", os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    os.write(fd, b"busy\\n")
    os.close(fd)
"""


def _intervals(log: Path):
    rows = [tuple(int(x) for x in line.split()) for line in log.read_text().splitlines()]
    return sorted(rows)


def test_waiters_that_all_see_a_stale_lock_never_hold_it_together(tmp_path):
    sidecar = tmp_path / "evidence.checkpoints.jsonl"
    lock = Path(str(sidecar) + ".lock")
    lock.write_text("dead-process-token")
    old = time.time() - 600
    os.utime(lock, (old, old))
    log = tmp_path / "holders.log"
    n = 8
    go = time.time() + 1.0  # everyone starts together, once all interpreters are up
    procs = [
        subprocess.Popen([sys.executable, "-c", _HOLDER, SRC, str(sidecar), str(log), str(go), str(HOLD)])
        for _ in range(n)
    ]
    for p in procs:
        assert p.wait(timeout=60) == 0
    rows = _intervals(log)
    assert not Path(str(log) + ".busy").exists(), "a waiter gave up: the 5 s wait is long enough for 8 x 0.25 s"
    assert len(rows) == n, "every waiter got the lock once, one after the other"
    for (_, end), (start, _) in zip(rows, rows[1:], strict=False):
        assert end <= start, "two processes held the sidecar lock at the same time"
    assert not lock.exists()


def test_a_live_lock_is_never_broken(tmp_path, monkeypatch):
    sidecar = str(tmp_path / "evidence.checkpoints.jsonl")
    lock = sidecar + ".lock"
    Path(lock).write_text("someone-alive")  # fresh mtime
    monkeypatch.setattr(ck, "_SIDECAR_LOCK_WAIT", 0.3)
    ran = []
    with pytest.raises(RuntimeError, match="Could not acquire checkpoint lock"):
        ck._with_sidecar_lock(sidecar, lambda: ran.append(1))
    assert ran == []
    assert Path(lock).read_text() == "someone-alive"
    assert not Path(lock + ".break").exists()


def test_a_stale_lock_is_broken_and_released_by_its_new_owner(tmp_path):
    sidecar = str(tmp_path / "evidence.checkpoints.jsonl")
    lock = Path(sidecar + ".lock")
    lock.write_text("dead")
    old = time.time() - 600
    os.utime(lock, (old, old))
    seen = []
    assert ck._with_sidecar_lock(sidecar, lambda: seen.append(lock.read_text()) or "ok") == "ok"
    assert seen and seen[0] != "dead"
    assert not lock.exists()
    assert not Path(str(lock) + ".break").exists()


def test_the_sidecar_lock_window_stays_15_seconds(tmp_path, monkeypatch):
    # 12 s old: stale for the ledger lock (10 s) but not for the sidecar lock (15 s).
    sidecar = str(tmp_path / "evidence.checkpoints.jsonl")
    lock = Path(sidecar + ".lock")
    lock.write_text("busy-checkpoint")
    old = time.time() - 12
    os.utime(lock, (old, old))
    monkeypatch.setattr(ck, "_SIDECAR_LOCK_WAIT", 0.2)
    with pytest.raises(RuntimeError):
        ck._with_sidecar_lock(sidecar, lambda: None)
    assert lock.read_text() == "busy-checkpoint"


def _chain_ledger(path, n):
    for i in range(n):
        assert evidence.log_evidence({"tool_name": "bash", "payload": f"seed-{i}"}, str(path))


@pytest.mark.skipif(
    sys.platform == "win32",
    reason="Windows refuses to rename a file that is open, so no file can be swapped in under the open descriptor",
)
def test_the_record_follows_the_descriptor_not_the_path(tmp_path, monkeypatch):
    # A file swapped in at the path between the hash read and the append must not take the record:
    # the hash came from the file that is open.
    path = tmp_path / "evidence.jsonl"
    _chain_ledger(path, 3)
    moved = tmp_path / "moved.jsonl"
    other = tmp_path / "other"
    swapped = []
    real_owns = evidence._owns_lock

    def swap_then_check(lock_path, token):
        if not swapped:
            swapped.append(1)
            os.rename(path, moved)
            other.write_bytes(b"")
            os.rename(other, path)  # a different (empty) file now lives at the path
        return real_owns(lock_path, token)

    monkeypatch.setattr(evidence, "_owns_lock", swap_then_check)
    rec = evidence.log_evidence({"tool_name": "bash", "payload": "after-swap"}, str(path))
    assert rec is not None
    assert path.read_bytes() == b"", "the record landed in the file swapped in at the path"
    v = evidence.verify_evidence_ledger(str(moved))
    assert v["valid"] is True and v["total"] == 4


_APPENDER = """
import sys
sys.path.insert(0, sys.argv[1])
from zn_gate import evidence
path, wid, n = sys.argv[2], sys.argv[3], int(sys.argv[4])
for i in range(n):
    if evidence.log_evidence({"tool_name": "bash", "payload": f"w{wid}-{i}"}, path, lock_wait=60.0) is None:
        sys.exit(3)
"""


def test_concurrent_appenders_make_one_valid_chain(tmp_path):
    path = tmp_path / "evidence.jsonl"
    workers, per = 4, 40
    procs = [subprocess.Popen([sys.executable, "-c", _APPENDER, SRC, str(path), str(w), str(per)])
             for w in range(workers)]
    for p in procs:
        assert p.wait(timeout=120) == 0
    v = evidence.verify_evidence_ledger(str(path))
    assert v["valid"] is True, v
    assert v["total"] == workers * per
    hashes = {json.loads(line)["record_hash"] for line in path.read_text().splitlines()}
    assert len(hashes) == workers * per


@pytest.mark.skipif(NODE is None or not NODE_EVIDENCE.is_file(), reason="Node package not available")
def test_a_node_writer_and_a_python_writer_share_one_chain(tmp_path):
    path = tmp_path / "evidence.jsonl"
    per = 40
    node_writer = (
        "const ev = require(process.argv[1]);"
        "for (let i = 0; i < Number(process.argv[3]); i++) {"
        "if (!ev.logEvidence({ tool_name: 'bash', payload: 'n' + i }, process.argv[2], { noStats: true, lockWaitMs: 60000 })) process.exit(3); }"
    )
    pn = subprocess.Popen([NODE, "-e", node_writer, str(NODE_EVIDENCE), str(path), str(per)])
    pp = subprocess.Popen([sys.executable, "-c", _APPENDER, SRC, str(path), "p", str(per)])
    assert pn.wait(timeout=120) == 0
    assert pp.wait(timeout=120) == 0
    v = evidence.verify_evidence_ledger(str(path))
    assert v["valid"] is True and v["total"] == 2 * per, v
    out = subprocess.run(
        [NODE, "-e", "console.log(JSON.stringify(require(process.argv[1]).verifyEvidenceLedger(process.argv[2])))",
         str(NODE_EVIDENCE), str(path)], capture_output=True, text=True, timeout=60, check=True)
    nv = json.loads(out.stdout)
    assert nv["valid"] is True and nv["total"] == 2 * per


def test_a_waiter_that_judged_the_lock_stale_does_not_remove_a_fresh_one(tmp_path):
    # The stale lock was broken and a new owner created its lock; a late waiter that had judged the
    # old one stale must find the lock fresh inside the break mutex and leave it alone.
    lock = tmp_path / "evidence.checkpoints.jsonl.lock"
    lock.write_text("1:new-owner")
    assert evidence._break_stale_lock(str(lock), "2:late-waiter", 15.0) is True  # retry, nothing removed
    assert lock.read_text() == "1:new-owner"
    assert not Path(str(lock) + ".break").exists()


def test_a_second_breaker_cannot_touch_the_lock_while_one_is_breaking(tmp_path, monkeypatch):
    lock = tmp_path / "evidence.checkpoints.jsonl.lock"
    lock.write_text("dead")
    old = time.time() - 600
    os.utime(lock, (old, old))
    inside = []

    def second_breaker(mutex):
        inside.append(evidence._break_stale_lock(str(lock), "2:second", 15.0))
        inside.append(lock.exists())

    monkeypatch.setitem(evidence._test_hooks, "after_mutex_create", second_breaker)
    assert evidence._break_stale_lock(str(lock), "1:first", 15.0) is True
    assert inside == [False, True], "the second breaker went ahead while the first held the break mutex"
    assert not lock.exists()


@pytest.mark.skipif(not hasattr(os, 'mkfifo'), reason='needs POSIX named pipes')
def test_a_pipe_at_the_ledger_path_is_reported_not_raised(tmp_path, monkeypatch, capsys):
    path = tmp_path / 'evidence.jsonl'
    os.mkfifo(path)
    monkeypatch.setattr(evidence, '_last_warn', None)
    assert evidence.log_evidence({'tool_name': 'bash', 'payload': 'x'}, str(path)) is None
    assert 'is damaged' in capsys.readouterr().err
    assert not path.is_file(), 'the pipe was replaced by a file'
    assert not Path(str(path) + '.lock').exists()


def test_open_for_append_opens_a_file_that_appears_between_the_two_opens(tmp_path, monkeypatch):
    path = tmp_path / 'evidence.jsonl'
    real = evidence._open_ledger_fd
    calls = []

    def racing(file_path, create=True):
        calls.append(create)
        if len(calls) == 1:
            raise FileNotFoundError(file_path)
        if len(calls) == 2:
            Path(file_path).write_bytes(b'')  # another process creates it first
        return real(file_path, create)

    monkeypatch.setattr(evidence, '_open_ledger_fd', racing)
    with evidence._open_for_append(str(path)):
        pass
    assert calls == [False, True, False]
