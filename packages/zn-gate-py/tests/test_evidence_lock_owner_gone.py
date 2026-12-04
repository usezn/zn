"""A writer that dies while it holds the evidence lock leaves `<log>.lock` behind. When the lock was
written on this machine and its process is gone, the next writer breaks it at once instead of
waiting for the 10 second stale window. A live owner, another machine and an old token keep the age
rule. The Node package reads the same tokens: a lock left by one is broken by the other."""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from zn_gate import evidence

SRC = str(Path(__file__).resolve().parents[1] / "src")
NODE = shutil.which("node")
NODE_EVIDENCE = Path(__file__).resolve().parents[2] / "zn-gate" / "lib" / "evidence.js"

pytestmark = pytest.mark.skipif(
    os.name == "nt",
    reason="the owner check is POSIX only",
)

EVENT = {"agent": "test-agent", "phase": "tool-call", "tool_name": "bash", "payload": "echo hello",
         "verdict": "block"}

_PY_CRASHER = """
import os, signal, sys
from zn_gate import evidence
evidence._acquire_lock(sys.argv[1] + ".lock")
os.kill(os.getpid(), signal.SIGKILL)
"""

_PY_WRITER = """
import sys
from zn_gate import evidence
ev = {"agent": "w", "phase": "p", "tool_name": "t", "payload": "w" + sys.argv[2], "verdict": "block"}
sys.exit(0 if evidence.log_evidence(ev, sys.argv[1], lock_wait=float(sys.argv[3])) else 3)
"""

_NODE_CRASHER = """
const { logEvidence } = require(process.argv[1]);
logEvidence({ agent: 'crash', phase: 'p', tool_name: 't', payload: 'x', verdict: 'allow' }, process.argv[2],
  { noStats: true, _beforeAppend: () => process.kill(process.pid, 'SIGKILL') });
"""

_NODE_WRITER = """
const { logEvidence } = require(process.argv[1]);
const rec = logEvidence({ agent: 'w', phase: 'p', tool_name: 't', payload: 'node', verdict: 'block' },
  process.argv[2], { noStats: true, lockWaitMs: 500 });
process.exit(rec ? 0 : 3);
"""


def _env():
    env = dict(os.environ)
    env["PYTHONPATH"] = SRC + os.pathsep + env.get("PYTHONPATH", "")
    return env


def _crash_holding_lock(ledger):
    r = subprocess.run([sys.executable, "-c", _PY_CRASHER, ledger], env=_env(), timeout=30,
                       capture_output=True)
    assert r.returncode == -9, r.stderr
    with open(ledger + ".lock") as f:
        return f.read()


def _seed(ledger, n):
    for i in range(n):
        assert evidence.log_evidence({**EVENT, "payload": f"seed{i}"}, ledger)


def _lines(ledger):
    with open(ledger, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def _leftovers(ledger):
    return sorted(n for n in os.listdir(os.path.dirname(ledger)) if n != os.path.basename(ledger))


def _needs_tag():
    if hasattr(evidence, "_host_tag") and not evidence._host_tag():
        pytest.skip("the machine id is not known on this host")


def test_lock_left_by_a_killed_writer_is_broken_at_once_and_chains_on(tmp_path):
    _needs_tag()
    ledger = str(tmp_path / "evidence.jsonl")
    _seed(ledger, 2)
    last = _lines(ledger)[1]["record_hash"]
    _crash_holding_lock(ledger)
    started = time.monotonic()
    rec = evidence.log_evidence(EVENT, ledger, lock_wait=0.5)
    assert rec is not None
    assert time.monotonic() - started < 0.5
    assert rec["prev_hash"] == last
    assert len(_lines(ledger)) == 3
    assert evidence.verify_evidence_ledger(ledger)["valid"] is True
    assert _leftovers(ledger) == []


def test_lock_held_by_a_live_process_is_respected(tmp_path):
    _needs_tag()
    ledger = str(tmp_path / "evidence.jsonl")
    _seed(ledger, 1)
    token = _crash_holding_lock(ledger)
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        live = re.sub(r"^\d+:", f"{child.pid}:", token)
        with open(ledger + ".lock", "w") as f:
            f.write(live)
        assert evidence.log_evidence(EVENT, ledger, lock_wait=0.3) is None
        with open(ledger + ".lock") as f:
            assert f.read() == live
        assert len(_lines(ledger)) == 1
    finally:
        child.kill()
        child.wait(timeout=10)


def test_lock_from_another_machine_or_old_token_waits_for_the_stale_window(tmp_path):
    _needs_tag()
    ledger = str(tmp_path / "evidence.jsonl")
    _seed(ledger, 1)
    pid, rand = _crash_holding_lock(ledger).split(":")[:2]
    for other in (f"{pid}:{rand}:0000000000000000", f"{pid}:{rand}"):
        with open(ledger + ".lock", "w") as f:
            f.write(other)
        assert evidence.log_evidence(EVENT, ledger, lock_wait=0.3) is None, other
        with open(ledger + ".lock") as f:
            assert f.read() == other
    old = time.time() - 60
    os.utime(ledger + ".lock", (old, old))
    assert evidence.log_evidence(EVENT, ledger, lock_wait=0.3) is not None
    assert evidence.verify_evidence_ledger(ledger)["valid"] is True


def test_many_writers_breaking_the_same_dead_lock_write_each_record_once(tmp_path):
    _needs_tag()
    ledger = str(tmp_path / "evidence.jsonl")
    _seed(ledger, 2)
    _crash_holding_lock(ledger)
    n = 8
    procs = [subprocess.Popen([sys.executable, "-c", _PY_WRITER, ledger, str(i), "2.0"], env=_env(),
                              stderr=subprocess.PIPE) for i in range(n)]
    for p in procs:
        _, err = p.communicate(timeout=60)
        assert p.returncode == 0, err
    recs = _lines(ledger)
    assert len(recs) == 2 + n
    assert len({r["id"] for r in recs}) == len(recs)
    assert evidence.verify_evidence_ledger(ledger)["valid"] is True
    assert _leftovers(ledger) == []


def test_owner_checks_only_count_a_gone_process_on_this_machine():
    _needs_tag()
    tag = evidence._host_tag()
    assert re.fullmatch(rf"{os.getpid()}:[0-9a-f]{{16}}:{tag}", evidence._new_lock_token())
    child = subprocess.Popen([sys.executable, "-c", "pass"])
    child.wait(timeout=30)
    gone = child.pid
    assert evidence._owner_is_gone(f"{gone}:0123456789abcdef:{tag}") is True
    assert evidence._owner_is_gone(f"{gone}:0123456789abcdef") is False
    assert evidence._owner_is_gone(f"{gone}:0123456789abcdef:ffffffffffffffff") is False
    assert evidence._owner_is_gone(f"{os.getpid()}:0123456789abcdef:{tag}") is False
    assert evidence._owner_is_gone(f"1:0123456789abcdef:{tag}") is False
    for bad in ("", None, f"0:0123456789abcdef:{tag}", f"99999999999:0123456789abcdef:{tag}",
                f"{gone}:xyz:{tag}", f"{gone}:0123456789abcdef:{tag}\n"):
        assert evidence._owner_is_gone(bad) is False, bad


@pytest.mark.skipif(NODE is None or not NODE_EVIDENCE.is_file(), reason="Node package not available")
def test_node_and_python_break_each_others_dead_locks(tmp_path):
    _needs_tag()
    ledger = str(tmp_path / "evidence.jsonl")
    _seed(ledger, 1)
    # Node writer dies holding the lock; Python breaks it at once.
    r = subprocess.run([NODE, "-e", _NODE_CRASHER, str(NODE_EVIDENCE), ledger], timeout=30,
                       capture_output=True)
    assert r.returncode != 0 and os.path.exists(ledger + ".lock"), r.stderr
    assert evidence.log_evidence(EVENT, ledger, lock_wait=0.5) is not None
    # Python writer dies holding the lock; Node breaks it at once.
    _crash_holding_lock(ledger)
    r = subprocess.run([NODE, "-e", _NODE_WRITER, str(NODE_EVIDENCE), ledger], timeout=30,
                       capture_output=True)
    assert r.returncode == 0, r.stderr
    assert len(_lines(ledger)) == 3
    assert evidence.verify_evidence_ledger(ledger)["valid"] is True
    assert _leftovers(ledger) == []
