"""Evidence timestamps: Python now writes the same form as Node (Z, milliseconds); logs written earlier
with +00:00 and microseconds still verify, and the readers date both forms. Temporary folders only."""
import hashlib
import json
import re
from pathlib import Path
from types import SimpleNamespace

from zn_gate import cli
from zn_gate import evidence as ev
from zn_gate.evidence_timesketch import timesketch_micros

GENESIS = "0" * 64
MIXED = [
    "2026-11-02T10:00:00.123Z",
    "2026-11-02T10:00:01.123456+00:00",
    "2026-11-03T08:30:00Z",
    "2026-11-03T08:30:01+00:00",
]


def _build(path, stamps):
    prev = GENESIS
    lines = []
    for i, stamp in enumerate(stamps):
        base = {"id": f"ev_forms_{i}", "timestamp": stamp, "verdict": "allow", "tool_name": "shell", "prev_hash": prev}
        h = hashlib.sha256((prev + ":" + ev._canonical(base)).encode("utf-8")).hexdigest()
        lines.append(ev._canonical({**base, "record_hash": h}))
        prev = h
    Path(path).write_text("".join(line + "\n" for line in lines), encoding="utf-8")


def test_micros_of_both_forms_match():
    assert timesketch_micros("2026-11-02T10:00:00.123456+00:00") == timesketch_micros("2026-11-02T10:00:00.123456Z")
    assert timesketch_micros("2026-11-02T10:00:00+00:00") == timesketch_micros("2026-11-02T10:00:00Z")
    assert timesketch_micros("2026-11-02T10:00:00+02:00") == ""


def test_new_record_uses_z_with_milliseconds(tmp_path):
    f = tmp_path / "e.jsonl"
    ev.log_evidence({"verdict": "allow", "tool_name": "shell", "payload": "x"}, str(f))
    rec = json.loads(f.read_text(encoding="utf-8").splitlines()[0])
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", rec["timestamp"])
    assert ev.verify_evidence_ledger(str(f))["valid"] is True


def test_an_older_log_with_plus_zero_still_verifies_and_new_records_chain_on(tmp_path):
    f = tmp_path / "old.jsonl"
    _build(f, ["2026-11-02T10:00:00.123456+00:00", "2026-11-02T10:00:01.654321+00:00"])
    assert ev.verify_evidence_ledger(str(f))["valid"] is True
    ev.log_evidence({"verdict": "block", "tool_name": "shell", "payload": "y"}, str(f))
    res = ev.verify_evidence_ledger(str(f))
    assert res["valid"] is True and res["total"] == 3


def test_pack_keeps_every_record_of_a_mixed_log(tmp_path, monkeypatch, capsys):
    f = tmp_path / "evidence.jsonl"
    _build(f, MIXED)
    assert ev.verify_evidence_ledger(str(f))["valid"] is True
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(f))
    out = str(tmp_path / "pack")
    args = SimpleNamespace(verify=False, export=False, pack_action="pack", out=out, since="2026-11-02",
                           until="2026-11-03", format="jsonl", include_preview=False)
    assert cli.cmd_evidence(args) == 0
    capsys.readouterr()
    summary = json.loads(Path(out, "summary.json").read_text(encoding="utf-8"))
    assert summary["records"] == 4 and summary["undated"] == 0
