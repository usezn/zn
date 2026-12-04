"""Stress tests for the evidence lock and for `verify` while writers are running.

Covers more than 30 writers (Python and Node together), a writer killed with SIGKILL while it holds
the lock, a slow disk, and `verify_evidence_ledger` looking at the log while a Node writer has written
only half of a record. Children print "ready" and wait for a line on stdin, so the start is
synchronised with pipes, not with timers.
"""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from zn_gate.evidence import log_evidence, verify_evidence_ledger

SRC = str(Path(__file__).resolve().parents[1] / "src")
NODE = shutil.which("node")
NODE_EVIDENCE = Path(__file__).resolve().parents[2] / "zn-gate" / "lib" / "evidence.js"

pytestmark = pytest.mark.skipif(os.name == "nt", reason="needs POSIX signals and blocking pipes")
needs_node = pytest.mark.skipif(NODE is None or not NODE_EVIDENCE.is_file(), reason="Node package not available")

PY_PRELUDE_SLOW = """
import os, time
_w = os.write
def _slow_write(fd, data):
    time.sleep(0.015)
    return _w(fd, data)
os.write = _slow_write
_o = os.open
def _slow_open(*a, **k):
    time.sleep(0.015)
    return _o(*a, **k)
os.open = _slow_open
"""

PY_WRITER = """
import sys
from zn_gate.evidence import log_evidence
file, wid, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
sys.stdout.write("ready\\n"); sys.stdout.flush()
sys.stdin.readline()
for i in range(n):
    rec = log_evidence({"agent": "w", "phase": "p", "tool_name": "t", "payload": "w%s-%d" % (wid, i), "verdict": "block"},
                       file, lock_wait=60.0)
    if rec is None:
        sys.exit(3)
"""

NODE_WRITER = """
const { logEvidence } = require(process.argv[1]);
const [file, id, n] = [process.argv[2], process.argv[3], Number(process.argv[4])];
process.stdout.write('ready\\n');
const b = Buffer.alloc(1);
for (;;) { let k; try { k = require('fs').readSync(0, b, 0, 1, null); } catch (e) { if (e.code === 'EAGAIN') continue; throw e; } if (k === 0 || b[0] === 10) break; }
for (let i = 0; i < n; i++) {
  const rec = logEvidence({ agent: 'w', phase: 'p', tool_name: 't', payload: 'w' + id + '-' + i, verdict: 'block' }, file, { noStats: true, lockWaitMs: 60000 });
  if (!rec) process.exit(3);
}
"""

# Takes the lock, reports, and hangs just before the append until it is killed.
PY_HOLDER = """
import sys, time
from zn_gate import evidence
evidence._acquire_lock(sys.argv[1] + ".lock")
sys.stdout.write("holding\\n"); sys.stdout.flush()
sys.stdin.readline()
"""

# Writes the first half of a record, reports, and writes the rest after "go".
NODE_HALF_WRITER = """
const fs = require('fs');
const orig = fs.writeSync;
fs.writeSync = function (fd, data, ...rest) {
  if (typeof data === 'string' && data.startsWith('{"id":"ev_')) {
    const buf = Buffer.from(data, 'utf8');
    const cut = Math.floor(buf.length / 2);
    orig.call(fs, fd, buf.subarray(0, cut));
    process.stdout.write('half\\n');
    const b = Buffer.alloc(1);
    for (;;) { let k; try { k = fs.readSync(0, b, 0, 1, null); } catch (e) { if (e.code === 'EAGAIN') continue; throw e; } if (k === 0 || b[0] === 10) break; }
    return cut + orig.call(fs, fd, buf.subarray(cut));
  }
  return orig.call(fs, fd, data, ...rest);
};
const { logEvidence } = require(process.argv[1]);
const rec = logEvidence({ agent: 'w', phase: 'p', tool_name: 't', payload: 'half', verdict: 'block' }, process.argv[2], { noStats: true });
process.exit(rec ? 0 : 3);
"""


def _env():
    env = dict(os.environ)
    env["PYTHONPATH"] = SRC + os.pathsep + env.get("PYTHONPATH", "")
    return env


def _spawn(argv):
    return subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, env=_env())


def _py(code, *args):
    return _spawn([sys.executable, "-c", code, *args])


def _node(code, *args):
    return _spawn([NODE, "-e", code, *args])


def _expect(proc, word):
    line = proc.stdout.readline().strip()
    assert line == word, "expected %r, got %r (stderr: %s)" % (word, line, proc.stderr.read() if proc.poll() is not None else "")


def _go(proc):
    try:
        proc.stdin.write("go\n")
        proc.stdin.flush()
    except OSError:
        pass


def _finish(procs, timeout=120):
    out = []
    for p in procs:
        try:
            _, err = p.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            p.kill()
            _, err = p.communicate()
            pytest.fail("a writer did not finish")
        out.append((p.returncode, err))
    return out


@pytest.fixture
def procs():
    alive = []
    yield alive
    for p in alive:
        if p.poll() is None:
            p.kill()
            p.wait()


def _records(path):
    with open(path, "r", encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def _payloads(recs):
    out = []
    for r in recs:
        p = str(r.get("payload_preview") or r.get("payload") or "")
        if p.startswith("w") and "-" in p:
            out.append(p)
    return sorted(out)


def _expected(ids, per):
    return sorted("w%s-%d" % (i, j) for i in ids for j in range(per))


def _leftovers(path):
    base = os.path.basename(path)
    return [n for n in os.listdir(os.path.dirname(path)) if n != base]


@needs_node
def test_more_than_30_mixed_writers_lose_nothing(tmp_path, procs):
    path = str(tmp_path / "evidence.jsonl")
    per = 3
    py_ids = ["p%d" % i for i in range(24)]
    node_ids = ["n%d" % i for i in range(10)]  # 34 writers in all
    for i in py_ids:
        procs.append(_py(PY_WRITER, path, i, str(per)))
    for i in node_ids:
        procs.append(_node(NODE_WRITER, str(NODE_EVIDENCE), path, i, str(per)))
    for p in procs:
        _expect(p, "ready")
    for p in procs:
        _go(p)
    for rc, err in _finish(procs):
        assert rc == 0, err
    recs = _records(path)
    assert len(recs) == len(procs) * per
    assert _payloads(recs) == _expected(py_ids + node_ids, per)
    assert len({r["id"] for r in recs}) == len(recs)
    res = verify_evidence_ledger(path)
    assert res["valid"] is True, res
    assert res["total"] == len(procs) * per
    assert _leftovers(path) == []


def test_writers_on_a_slow_disk_lose_nothing(tmp_path, procs):
    path = str(tmp_path / "evidence.jsonl")
    ids = ["s%d" % i for i in range(8)]
    for i in ids:
        procs.append(_py(PY_PRELUDE_SLOW + PY_WRITER, path, i, "3"))
    for p in procs:
        _expect(p, "ready")
    for p in procs:
        _go(p)
    for rc, err in _finish(procs):
        assert rc == 0, err
    recs = _records(path)
    assert _payloads(recs) == _expected(ids, 3)
    res = verify_evidence_ledger(path)
    assert res["valid"] is True, res
    assert _leftovers(path) == []


def test_writer_killed_holding_the_lock_does_not_lose_or_double_records(tmp_path, procs):
    path = str(tmp_path / "evidence.jsonl")
    for i in range(2):
        assert log_evidence({"agent": "seed", "payload": "seed%d" % i, "tool_name": "t"}, path)
    holder = _py(PY_HOLDER, path)
    procs.append(holder)
    _expect(holder, "holding")
    assert os.path.exists(path + ".lock")

    ids = ["k%d" % i for i in range(12)]
    writers = [_py(PY_WRITER, path, i, "2") for i in ids]
    procs.extend(writers)
    for w in writers:
        _expect(w, "ready")
    for w in writers:
        _go(w)  # they now spin on the live lock
    holder.kill()
    holder.wait()
    assert holder.returncode < 0

    for rc, err in _finish(writers):
        assert rc == 0, err
    recs = _records(path)
    assert len(recs) == 2 + len(ids) * 2
    assert _payloads(recs) == _expected(ids, 2)
    assert len({r["id"] for r in recs}) == len(recs)
    res = verify_evidence_ledger(path)
    assert res["valid"] is True, res
    assert _leftovers(path) == []


@needs_node
def test_verify_during_a_half_written_node_record_is_not_tampering(tmp_path, procs):
    path = str(tmp_path / "evidence.jsonl")
    for i in range(3):
        assert log_evidence({"agent": "seed", "payload": "seed%d" % i, "tool_name": "t"}, path)
    w = _node(NODE_HALF_WRITER, str(NODE_EVIDENCE), path)
    procs.append(w)
    _expect(w, "half")
    mid = verify_evidence_ledger(path)
    assert mid["valid"] is False
    assert mid.get("truncated_tail") is True, mid
    assert mid["verified"] == 3
    for word in ("Tamper", "hash mismatch", "Broken chain"):
        assert word not in mid["error"]
    _go(w)
    (rc, err), = _finish([w])
    assert rc == 0, err
    res = verify_evidence_ledger(path)
    assert res["valid"] is True, res
    assert res["total"] == 4


@needs_node
def test_verify_in_a_loop_while_node_and_python_writers_append(tmp_path, procs):
    path = str(tmp_path / "evidence.jsonl")
    per = 10
    for i in range(3):
        procs.append(_node(NODE_WRITER, str(NODE_EVIDENCE), path, "n%d" % i, str(per)))
    for i in range(3):
        procs.append(_py(PY_WRITER, path, "p%d" % i, str(per)))
    for p in procs:
        _expect(p, "ready")
    for p in procs:
        _go(p)
    checks = 0
    while any(p.poll() is None for p in procs):
        res = verify_evidence_ledger(path)
        checks += 1
        assert res["valid"] or res.get("truncated_tail") is True, res
    assert checks >= 1
    for rc, err in _finish(procs):
        assert rc == 0, err
    res = verify_evidence_ledger(path)
    assert res["valid"] is True, res
    assert res["total"] == 6 * per


def test_record_completed_between_the_read_and_the_tail_check_is_not_damage(tmp_path, monkeypatch):
    from zn_gate import evidence

    path = str(tmp_path / "evidence.jsonl")
    for i in range(3):
        assert log_evidence({"agent": "seed", "payload": "seed%d" % i, "tool_name": "t"}, path)
    full = str(tmp_path / "full.jsonl")
    shutil.copyfile(path, full)
    assert log_evidence({"agent": "w", "payload": "late", "tool_name": "t"}, full)
    with open(full, "rb") as f:
        last = f.read().splitlines(keepends=True)[-1]
    cut = len(last) // 2
    with open(path, "ab") as f:
        f.write(last[:cut])
    real = evidence.open_regular
    finished = []

    class FinishOnClose:
        # The writer completes its record right after verify has read the log and closed it.
        def __init__(self, f):
            self.f = f

        def __enter__(self):
            return self.f.__enter__()

        def __exit__(self, *exc):
            r = self.f.__exit__(*exc)
            if not finished:
                finished.append(True)
                with open(path, "ab") as out:
                    out.write(last[cut:])
            return r

    def open_then_finish(file_path):
        f = real(file_path)
        return FinishOnClose(f) if file_path == path else f

    monkeypatch.setattr(evidence, "open_regular", open_then_finish)
    res = verify_evidence_ledger(path)
    monkeypatch.undo()
    assert finished, "the record was completed after the read"
    assert res["valid"] or res.get("truncated_tail") is True, res
    assert res.get("truncated_tail") is True, res
    assert res["verified"] == 3
    after = verify_evidence_ledger(path)
    assert after["valid"] is True, after
    assert after["total"] == 4
