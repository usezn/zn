"""The Python evidence verifier gives the same verdict and reason class as the Node one (and the
Rust audit chain) on the shared fixture logs in tests/fixtures/audit-chain-parity.

The Node side is packages/zn-gate/test/audit_chain_parity.test.js; both read expected.json.
"""
import hashlib
import json
from pathlib import Path

import pytest

from zn_gate.evidence import verify_evidence_ledger

DIR = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "audit-chain-parity"
pytestmark = pytest.mark.skipif(not DIR.is_dir(), reason="shared fixtures not in this checkout")
EXPECTED = json.loads((DIR / "expected.json").read_text(encoding="utf-8")) if DIR.is_dir() else {"scenarios": {}, "large": {}}
GENESIS = "0" * 64


def _kind(r):
    if r["valid"]:
        return None
    if r.get("truncated_tail"):
        return "cut_tail"
    e = r.get("error") or ""
    for prefix, k in (("Invalid UTF-8", "invalid_utf8"), ("Malformed", "malformed"),
                      ("Broken chain link", "chain_link"), ("Tamper detected", "tamper")):
        if e.startswith(prefix):
            return k
    return "other: " + e


@pytest.mark.parametrize("name", sorted(EXPECTED["scenarios"]))
def test_fixture(name):
    want = EXPECTED["scenarios"][name]
    r = verify_evidence_ledger(str(DIR / (name + ".jsonl")))
    assert r["valid"] is want["valid"], r
    assert _kind(r) == want["kind"]
    assert (None if r["valid"] else r["broken_index"]) == want["broken_index"]


def _write_large(path, n, eol=b"\n", tamper_at=-1):
    prev = GENESIS
    buf = []
    with open(path, "wb") as f:
        for i in range(n):
            rec = {
                "id": f"ev_example_{i}", "timestamp": "2026-01-01T00:00:00.000Z", "agent_environment": "example",
                "phase": "tool-call", "tool_name": "bash",
                "payload_sha256": hashlib.sha256(f"example-{i}".encode()).hexdigest(),
                "payload_preview": f"example-{i}", "verdict": "allow", "rule": "", "reason": "", "confidence": 1,
                "latency_us": 0, "engine": "example", "prev_hash": prev,
            }
            h = hashlib.sha256((prev + ":" + json.dumps(rec, separators=(",", ":"), ensure_ascii=False)).encode()).hexdigest()
            if i == tamper_at:
                rec["verdict"] = "block"
            rec["record_hash"] = h
            buf.append(json.dumps(rec, separators=(",", ":"), ensure_ascii=False).encode() + eol)
            prev = h
            if len(buf) == 5000:
                f.write(b"".join(buf))
                buf = []
        f.write(b"".join(buf))


def test_large_log(tmp_path):
    n = EXPECTED["large"]["records"]
    ok = tmp_path / "ok.jsonl"
    _write_large(ok, n)
    r = verify_evidence_ledger(str(ok))
    assert r["valid"] is True, r.get("error")
    assert r["total"] == n
    bad = tmp_path / "bad.jsonl"
    _write_large(bad, n, eol=b"\r\n", tamper_at=EXPECTED["large"]["tamper_index"])
    b = verify_evidence_ledger(str(bad))
    assert b["valid"] is False
    assert _kind(b) == EXPECTED["large"]["tamper_kind"]
    assert b["broken_index"] == EXPECTED["large"]["tamper_index"]
