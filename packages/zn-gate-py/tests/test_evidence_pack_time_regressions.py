"""evidence pack summary: earliest and latest timestamp and the count of times that go back.
Informational only. Temporary folders and invented values only."""

import hashlib
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from zn_gate import cli
from zn_gate import evidence as py_ev

GENESIS = "0" * 64


def _rec(timestamp):
    return {
        "timestamp": timestamp,
        "agent_environment": "agent-a",
        "phase": "tool-call",
        "tool_name": "shell",
        "payload_sha256": "0" * 64,
        "payload_preview": "preview text",
        "verdict": "allow",
        "rule": None,
        "reason": None,
        "confidence": 1,
        "latency_us": 3,
        "engine": "e",
    }


def _build_ledger(path, specs):
    prev = GENESIS
    lines = []
    for i, spec in enumerate(specs):
        base = {"id": f"ev_test_{i}", **spec, "prev_hash": prev}
        record_hash = hashlib.sha256((prev + ":" + py_ev._canonical(base)).encode("utf-8")).hexdigest()
        lines.append(py_ev._canonical({**base, "record_hash": record_hash}))
        prev = record_hash
    Path(path).write_text("".join(line + "\n" for line in lines), encoding="utf-8")


def _summary(tmp_path, monkeypatch, capsys, specs):
    log = tmp_path / "evidence.jsonl"
    _build_ledger(log, specs)
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(log))
    out = tmp_path / "pack"
    args = SimpleNamespace(verify=False, export=False, pack_action="pack", out=str(out), since=None,
                           until=None, format="jsonl", include_preview=False)
    assert cli.cmd_evidence(args) == 0
    capsys.readouterr()
    return json.loads((out / "summary.json").read_bytes())


def test_pack_reports_earliest_latest_and_counts_times_that_go_back(tmp_path, monkeypatch, capsys):
    s = _summary(tmp_path, monkeypatch, capsys, [
        _rec("2026-11-20T12:00:00.000Z"),
        _rec("2026-11-20T12:05:00.000Z"),
        _rec("2026-11-20T10:10:00.000Z"),
        _rec("2026-11-20T10:15:00.000Z"),
        _rec("2026-11-20T10:20:00.000Z"),
        _rec("not a time"),
    ])
    assert s["first_timestamp"] == "2026-11-20T12:00:00.000Z"
    assert s["last_timestamp"] == "2026-11-20T10:20:00.000Z"
    assert s["min_timestamp"] == "2026-11-20T10:10:00.000Z"
    assert s["max_timestamp"] == "2026-11-20T12:05:00.000Z"
    assert s["time_regressions"] == 1
    assert s["undated"] == 1


def test_pack_without_dated_records_has_no_range(tmp_path, monkeypatch, capsys):
    s = _summary(tmp_path, monkeypatch, capsys, [_rec("not a time")])
    assert s["min_timestamp"] is None
    assert s["max_timestamp"] is None
    assert s["time_regressions"] == 0
