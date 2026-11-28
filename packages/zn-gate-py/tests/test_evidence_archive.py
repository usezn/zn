"""evidence archive: closing the log in a linked segment, verify and verify --all across segments, a tampered or
missing segment or manifest, writers running during an archive, --include-archive on export and pack, the size
and age notice, and the same format read by the Node package. Only temporary folders and invented values."""
import json
import os
import shutil
import subprocess
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from zn_gate import cli
from zn_gate import evidence as ev
from zn_gate.evidence_archive import (
    ArchiveError, archive_evidence, archive_notice, segment_start, verify_all_segments,
)

NODE = shutil.which("node")
ROOT = Path(__file__).resolve().parents[2]
NODE_EVIDENCE = ROOT / "zn-gate" / "lib" / "evidence.js"
GENESIS = "0" * 64


def _write(path, label, n):
    for i in range(n):
        rec = ev.log_evidence({"tool_name": "bash", "payload": f"{label}-{i}", "verdict": "allow"}, str(path))
        assert rec is not None


def _archive_names(log):
    return sorted(os.listdir(Path(log).parent / "evidence-archive"))


def test_archive_keep_writing_verify_and_verify_all(tmp_path):
    log = tmp_path / "evidence.jsonl"
    _write(log, "a", 5)
    tip = ev.get_last_hash(str(log))
    res = archive_evidence(str(log))
    assert res["archived"] is True and res["count"] == 5 and res["tip_hash"] == tip

    assert len(_archive_names(log)) == 2
    manifest = json.loads(Path(res["manifest"]).read_text(encoding="utf-8"))
    assert manifest["format_version"] == 1 and manifest["count"] == 5
    assert manifest["tip_hash"] == tip and manifest["first_prev_hash"] == GENESIS
    assert len(manifest["sha256"]) == 64 and manifest["first_timestamp"] and manifest["last_timestamp"]
    if os.name == "posix":
        assert os.stat(res["file"]).st_mode & 0o777 == 0o600
        assert os.stat(Path(res["file"]).parent).st_mode & 0o777 == 0o700
        assert os.stat(res["manifest"]).st_mode & 0o777 == 0o600

    first = json.loads(log.read_text(encoding="utf-8").split("\n")[0])
    assert first["phase"] == "segment-open" and first["prev_hash"] == tip

    _write(log, "b", 4)
    v = ev.verify_evidence_ledger(str(log))
    assert v["valid"], v["error"]
    assert v["total"] == 5
    allv = verify_all_segments(str(log))
    assert allv["valid"], allv["error"]
    assert allv["total"] == 10 and allv["segments"] == 1

    res2 = archive_evidence(str(log))
    _write(log, "c", 2)
    assert res2["count"] == 5
    all2 = verify_all_segments(str(log))
    assert all2["valid"], all2["error"]
    assert all2["segments"] == 2 and all2["total"] == 13


def test_nothing_to_archive_for_a_missing_or_empty_log(tmp_path):
    log = tmp_path / "evidence.jsonl"
    assert archive_evidence(str(log))["archived"] is False
    log.write_text("")
    assert archive_evidence(str(log))["archived"] is False
    assert not (tmp_path / "evidence-archive").exists()


def test_tampered_or_removed_archived_file_fails_verify_all(tmp_path):
    log = tmp_path / "evidence.jsonl"
    _write(log, "a", 4)
    res = archive_evidence(str(log))
    _write(log, "b", 2)
    seg = Path(res["file"])
    original = seg.read_text(encoding="utf-8")

    seg.write_text(original.replace('"verdict":"allow"', '"verdict":"block"'), encoding="utf-8")
    bad = verify_all_segments(str(log))
    assert bad["valid"] is False and "SHA-256" in bad["error"]
    assert ev.verify_evidence_ledger(str(log))["valid"] is True  # only --all looks at the archive

    seg.write_text(original, encoding="utf-8")
    assert verify_all_segments(str(log))["valid"] is True
    seg.unlink()
    gone = verify_all_segments(str(log))
    assert gone["valid"] is False and "missing" in gone["error"]


def test_missing_or_wrong_manifest_fails_closed(tmp_path):
    log = tmp_path / "evidence.jsonl"
    _write(log, "a", 3)
    res = archive_evidence(str(log))
    _write(log, "b", 2)
    manifest = Path(res["manifest"])
    saved = manifest.read_text(encoding="utf-8")

    manifest.unlink()
    v = ev.verify_evidence_ledger(str(log))
    assert v["valid"] is False and v["broken_index"] == 0
    assert "no archive manifest with that tip hash" in v["error"]
    assert verify_all_segments(str(log))["valid"] is False

    wrong = json.loads(saved)
    wrong["tip_hash"] = "f" * 64
    manifest.write_text(json.dumps(wrong), encoding="utf-8")
    v2 = ev.verify_evidence_ledger(str(log))
    assert v2["valid"] is False and "no archive manifest" in v2["error"]

    manifest.write_text(saved, encoding="utf-8")
    assert ev.verify_evidence_ledger(str(log))["valid"] is True


def test_a_forged_segment_open_without_a_manifest_does_not_verify(tmp_path):
    lone = tmp_path / "lone.jsonl"
    rec = ev._build_record({"agent": "x", "phase": "segment-open", "payload": "x"}, "a" * 64)
    lone.write_text(ev._canonical(rec) + "\n", encoding="utf-8")
    v = ev.verify_evidence_ledger(str(lone))
    assert v["valid"] is False and "no archive manifest" in v["error"]
    assert segment_start(str(lone))["hash"] == GENESIS


def test_a_log_that_does_not_verify_is_not_archived(tmp_path):
    log = tmp_path / "evidence.jsonl"
    _write(log, "a", 3)
    text = log.read_text(encoding="utf-8").replace('"verdict":"allow"', '"verdict":"block"')
    log.write_text(text, encoding="utf-8")
    with pytest.raises(ArchiveError, match="does not verify"):
        archive_evidence(str(log))
    assert log.read_text(encoding="utf-8") == text
    assert not (tmp_path / "evidence-archive").exists()


def test_threads_writing_during_archives_lose_and_duplicate_nothing(tmp_path):
    log = tmp_path / "evidence.jsonl"
    per, workers = 80, 4
    _write(log, "seed", 3)
    errors, results = [], []
    barrier = threading.Barrier(workers + 1)

    def worker(wid):
        try:
            barrier.wait()
            for i in range(per):
                results.append(ev.log_evidence({"tool_name": "bash", "payload": f"w{wid}-{i}"}, str(log), lock_wait=60.0))
        except Exception as e:  # pragma: no cover - reported below
            errors.append(e)

    threads = [threading.Thread(target=worker, args=(w,)) for w in range(workers)]
    for t in threads:
        t.start()
    barrier.wait()
    archived = 0
    while any(t.is_alive() for t in threads) or archived == 0:
        if archive_evidence(str(log))["archived"]:
            archived += 1
        if archived >= 3 and not any(t.is_alive() for t in threads):
            break
    for t in threads:
        t.join(timeout=120)
    assert not errors and all(r is not None for r in results) and len(results) == workers * per

    allv = verify_all_segments(str(log))
    assert allv["valid"], allv["error"]
    previews = []
    opens = 0
    files = sorted(Path(log).parent.joinpath("evidence-archive").glob("*.jsonl")) + [log]
    for f in files:
        for line in f.read_text(encoding="utf-8").split("\n"):
            if not line.strip():
                continue
            rec = json.loads(line)
            if rec["phase"] == "segment-open":
                opens += 1
            else:
                previews.append(rec["payload_preview"])
    assert opens == archived
    assert len(previews) == 3 + workers * per and len(set(previews)) == len(previews)
    for wid in range(workers):
        at = [previews.index(f"w{wid}-{i}") for i in range(per)]
        assert at == sorted(at)


def _args(**kw):
    base = dict(verify=False, export=False, pack_action=None, out=None, since=None, until=None, format="jsonl",
                include_preview=False, output=None, manifest=False, all_segments=False, include_archive=False)
    base.update(kw)
    return SimpleNamespace(**base)


def test_cli_archive_verify_all_export_and_pack_with_include_archive(tmp_path, monkeypatch, capsys):
    log = tmp_path / "evidence.jsonl"
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(log))
    monkeypatch.setattr(ev, "EVIDENCE_FILE", str(log))
    monkeypatch.setattr(ev.verify_evidence_ledger, "__defaults__", (str(log), None))
    _write(log, "a", 4)
    assert cli.cmd_evidence(_args(pack_action="archive")) == 0
    assert "Archived 4 records" in capsys.readouterr().out
    _write(log, "b", 3)

    assert cli.cmd_evidence(_args(verify=True)) == 0
    capsys.readouterr()
    assert cli.cmd_evidence(_args(verify=True, all_segments=True)) == 0
    assert "ALL 8 RECORDS VERIFIED" in capsys.readouterr().out

    assert cli.cmd_evidence(_args(export=True)) == 0
    assert len([ln for ln in capsys.readouterr().out.split("\n") if ln]) == 4
    assert cli.cmd_evidence(_args(export=True, include_archive=True)) == 0
    assert len([ln for ln in capsys.readouterr().out.split("\n") if ln]) == 8

    out_all, out_live = tmp_path / "pack-all", tmp_path / "pack-live"
    assert cli.cmd_evidence(_args(pack_action="pack", out=str(out_all), include_archive=True)) == 0
    assert "8 records in the period" in capsys.readouterr().out
    assert cli.cmd_evidence(_args(pack_action="pack", out=str(out_live))) == 0
    assert "4 records in the period" in capsys.readouterr().out

    seg = next(Path(tmp_path / "evidence-archive").glob("*.jsonl"))
    seg.write_text(seg.read_text(encoding="utf-8").replace('"verdict":"allow"', '"verdict":"block"'), encoding="utf-8")
    assert cli.cmd_evidence(_args(verify=True, all_segments=True)) == 1
    assert cli.cmd_evidence(_args(export=True, include_archive=True)) == 1
    assert cli.cmd_evidence(_args(verify=True)) == 0


def test_notice_by_size_and_age(tmp_path, monkeypatch, capsys):
    log = tmp_path / "evidence.jsonl"
    _write(log, "a", 3)
    assert archive_notice(str(log)) is None
    assert "zn-gate evidence archive" in archive_notice(str(log), max_bytes=10)
    later = datetime.now(timezone.utc) + timedelta(days=91)
    assert "91 days old" in archive_notice(str(log), now=later)
    assert archive_notice(str(log), now=datetime.now(timezone.utc) + timedelta(days=89)) is None
    assert archive_notice(str(tmp_path / "missing.jsonl")) is None
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(log))
    monkeypatch.setattr(ev.get_evidence_stats, "__defaults__", (str(log), 50))
    assert cli.cmd_evidence(_args()) == 0
    assert "Notice:" not in capsys.readouterr().out


pytestmark_node = pytest.mark.skipif(NODE is None or not NODE_EVIDENCE.is_file(), reason="Node package not available")

_NODE_DRIVER = """
const ev = require(process.argv[1]);
const [mode, file] = process.argv.slice(2);
if (mode === 'write') {
  for (let i = 0; i < 3; i++) ev.logEvidence({ agent: 'n', tool_name: 'bash', payload: 'node-' + i }, file, { noStats: true });
} else if (mode === 'archive') {
  ev.archiveEvidence(file);
} else if (mode === 'verify') {
  process.stdout.write(JSON.stringify(ev.verifyEvidenceLedger(file)));
} else {
  process.stdout.write(JSON.stringify(ev.verifyEvidenceAll(file)));
}
"""


def _node(mode, file):
    out = subprocess.run([NODE, "-e", _NODE_DRIVER, str(NODE_EVIDENCE), mode, str(file)],
                         capture_output=True, text=True, timeout=60, check=True)
    return json.loads(out.stdout) if out.stdout else None


@pytestmark_node
def test_python_reads_a_node_archive_and_node_reads_a_python_archive(tmp_path):
    log = tmp_path / "evidence.jsonl"
    _node("write", log)
    _node("archive", log)
    _write(log, "py", 2)          # Python continues the log Node started
    v = ev.verify_evidence_ledger(str(log))
    assert v["valid"], v["error"]
    allv = verify_all_segments(str(log))
    assert allv["valid"], allv["error"]
    assert allv["total"] == 3 + 1 + 2

    archive_evidence(str(log))    # Python archives, Node verifies the result
    _write(log, "py2", 1)
    nv = _node("verify", log)
    assert nv["valid"], nv["error"]
    nall = _node("verify-all", log)
    assert nall["valid"], nall["error"]
    assert nall["segments"] == 2 and nall["total"] == 3 + 1 + 2 + 1 + 1
