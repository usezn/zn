"""evidence: honest chain wording and tip hash in --verify, `evidence pack --check`, and pack hygiene (modes
0600/0700 whatever the umask, no log copy in the system temporary folder, summary counts keyed by rule names
such as "constructor" and "__proto__", byte parity with the Node package for those names).
Only temporary folders and invented values."""
import hashlib
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from zn_gate import cli
from zn_gate import evidence as py_ev
from zn_gate.evidence_pack import check_evidence_pack, write_evidence_pack

NODE = shutil.which("node")
ROOT = Path(__file__).resolve().parents[2]
NODE_EVIDENCE = ROOT / "zn-gate" / "lib" / "evidence.js"
GENESIS = "0" * 64
FIXED_NOW = datetime(2026, 11, 27, 10, 0, 0, tzinfo=timezone.utc)
POSIX = sys.platform != "win32"


def _rec(timestamp, **extra):
    base = {"timestamp": timestamp, "agent_environment": "agent-a", "phase": "tool-call", "tool_name": "shell",
            "payload_sha256": "0" * 64, "payload_preview": "preview for " + timestamp, "verdict": "allow",
            "rule": None, "reason": None, "confidence": 1, "latency_us": 3, "engine": "e"}
    base.update(extra)
    return base


def _build_ledger(path, specs):
    prev = GENESIS
    lines = []
    for i, spec in enumerate(specs):
        base = {"id": f"ev_test_{i}", **spec, "prev_hash": prev}
        record_hash = hashlib.sha256((prev + ":" + py_ev._canonical(base)).encode("utf-8")).hexdigest()
        lines.append(py_ev._canonical({**base, "record_hash": record_hash}))
        prev = record_hash
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("".join(line + "\n" for line in lines))
    return lines, prev


SPECS = [
    _rec("2026-11-01T10:00:00.000Z"),
    _rec("2026-11-02T00:00:00.000Z", verdict="block", rule="R-SHELL-1"),
    _rec("2026-11-03T23:59:59.999Z", rule="R-NET-2"),
]
PROTO_NAMES = ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", "10", "2"]
PROTO_SPECS = [_rec(f"2026-11-0{i + 1}T10:00:00.000Z", rule=n, agent_environment=n, verdict="block" if i % 2 else "allow")
               for i, n in enumerate(PROTO_NAMES)]


@pytest.fixture
def ledger(tmp_path, monkeypatch):
    log = tmp_path / "evidence.jsonl"
    lines, tip = _build_ledger(log, SPECS)
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(log))
    monkeypatch.setattr(py_ev, "EVIDENCE_FILE", str(log))
    real_verify = py_ev.verify_evidence_ledger
    monkeypatch.setattr(cli, "verify_evidence_ledger", lambda *_a, **_k: real_verify(str(log)))
    return SimpleNamespace(log=str(log), lines=lines, tip=tip, dir=tmp_path, out=str(tmp_path / "pack"))


def _args(**kw):
    base = dict(verify=False, export=False, pack_action=None, out=None, check=None, since=None, until=None,
                format="jsonl", include_preview=False)
    base.update(kw)
    return SimpleNamespace(**base)


def test_verify_says_chain_intact_with_tip_and_the_limit(ledger, capsys):
    assert cli.cmd_evidence(_args(verify=True)) == 0
    out = capsys.readouterr().out
    assert "CHAIN INTACT, 3 records (no record was changed or removed in the middle)" in out
    assert f"Tip Hash : {ledger.tip}" in out
    assert "This does not prove the log was not cut short or rewritten as a whole" in out
    assert "IMMUTABLE" not in out and "VERIFIED" not in out


def test_verify_result_has_the_tip_and_an_empty_log_has_none(ledger):
    assert py_ev.verify_evidence_ledger(ledger.log)["tip_record_hash"] == ledger.tip
    Path(ledger.log).write_text("", encoding="utf-8")
    assert py_ev.verify_evidence_ledger(ledger.log)["tip_record_hash"] is None
    assert py_ev.verify_evidence_ledger(str(ledger.dir / "missing.jsonl"))["tip_record_hash"] is None


def test_pack_output_says_intact_with_tip_not_verified(ledger, capsys):
    assert cli.cmd_evidence(_args(pack_action="pack", out=ledger.out)) == 0
    out = capsys.readouterr().out
    assert f"chain intact (3 records in the log, tip {ledger.tip})." in out
    assert "VERIFIED" not in out
    readme = Path(ledger.out, "README.txt").read_text(encoding="utf-8")
    assert "evidence pack --check" in readme
    assert 'Compare its "Tip Hash" and "Total Records" with "tip_record_hash" and "records" in chain.json' in readme


def _write_manifest_for(out, name):
    data = Path(out, name).read_bytes()
    mpath = Path(out, "manifest.json")
    manifest = json.loads(mpath.read_text(encoding="utf-8"))
    manifest["files"][name] = {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
    mpath.write_text(json.dumps(manifest, separators=(",", ":")) + "\n", encoding="utf-8")


def test_pack_check_good_pack_with_and_without_preview(ledger, capsys):
    assert cli.cmd_evidence(_args(pack_action="pack", out=ledger.out, include_preview=True)) == 0
    capsys.readouterr()
    assert cli.cmd_evidence(_args(pack_action="pack", check=ledger.out)) == 0
    out = capsys.readouterr().out
    assert "Pack files match manifest.json" in out
    assert "Record hashes recomputed from the pack: 3." in out
    assert f"Tip hash when the pack was made: {ledger.tip}" in out
    msha = hashlib.sha256(Path(ledger.out, "manifest.json").read_bytes()).hexdigest()
    assert f"manifest.json sha256: {msha}" in out
    shutil.rmtree(ledger.out)
    assert cli.cmd_evidence(_args(pack_action="pack", out=ledger.out)) == 0
    capsys.readouterr()
    assert cli.cmd_evidence(_args(pack_action="pack", check=ledger.out)) == 0
    assert "cannot be recomputed from the pack" in capsys.readouterr().out


def test_pack_check_catches_edits_extra_files_and_a_missing_manifest(ledger, capsys):
    assert cli.cmd_evidence(_args(pack_action="pack", out=ledger.out, include_preview=True)) == 0
    capsys.readouterr()
    records = Path(ledger.out, "records.jsonl")
    original = records.read_bytes()
    records.write_bytes(original.replace(b"R-NET-2", b"R-NET-3"))
    res = check_evidence_pack(ledger.out)
    assert not res["ok"] and "records.jsonl: sha256 does not match manifest.json" in res["problems"]
    _write_manifest_for(ledger.out, "records.jsonl")
    res = check_evidence_pack(ledger.out)
    assert not res["ok"] and "record ev_test_2: its hash does not match its content" in res["problems"]
    records.write_bytes(original)
    _write_manifest_for(ledger.out, "records.jsonl")
    assert check_evidence_pack(ledger.out)["ok"]
    Path(ledger.out, "extra.txt").write_text("x", encoding="utf-8")
    assert "extra.txt is in the folder but not in manifest.json" in check_evidence_pack(ledger.out)["problems"]
    Path(ledger.out, "extra.txt").unlink()
    Path(ledger.out, "manifest.json").unlink()
    assert cli.cmd_evidence(_args(pack_action="pack", check=ledger.out)) == 1
    assert "manifest.json is missing or unreadable" in capsys.readouterr().err
    assert cli.cmd_evidence(_args(pack_action="pack", check=str(ledger.dir / "nope"))) == 1


def test_pack_check_chain_json_counts_must_match(ledger, capsys):
    assert cli.cmd_evidence(_args(pack_action="pack", out=ledger.out)) == 0
    cpath = Path(ledger.out, "chain.json")
    chain = json.loads(cpath.read_text(encoding="utf-8"))
    chain["range_records"] = 99
    cpath.write_text(json.dumps(chain, separators=(",", ":")) + "\n", encoding="utf-8")
    _write_manifest_for(ledger.out, "chain.json")
    assert "records.jsonl has 3 records but chain.json says 99" in check_evidence_pack(ledger.out)["problems"]


@pytest.mark.skipif(not POSIX, reason="POSIX modes")
def test_pack_modes_are_0600_and_0700_whatever_the_umask(ledger):
    old = os.umask(0)
    try:
        write_evidence_pack(ledger.log, ledger.out, include_preview=True, generator="t")
        existing = str(ledger.dir / "pack2")
        os.mkdir(existing, 0o755)
        os.chmod(existing, 0o755)
        write_evidence_pack(ledger.log, existing, generator="t")
    finally:
        os.umask(old)
    for out in (ledger.out, str(ledger.dir / "pack2")):
        assert os.stat(out).st_mode & 0o777 == 0o700
        for f in os.listdir(out):
            assert os.stat(os.path.join(out, f)).st_mode & 0o777 == 0o600, f


def test_log_copy_is_in_the_private_folder_not_next_to_the_pack_or_in_the_temp_folder(ledger, monkeypatch):
    tmp = ledger.dir / "tmpdir"
    tmp.mkdir()
    monkeypatch.setattr("tempfile.tempdir", str(tmp))
    monkeypatch.setenv("TMPDIR", str(tmp))
    seen = []
    import zn_gate.evidence_timesketch as ts
    real_mkdtemp = ts.tempfile.mkdtemp

    def spy(*a, **kw):
        path = real_mkdtemp(*a, **kw)
        seen.append(path)
        return path

    monkeypatch.setattr(ts.tempfile, "mkdtemp", spy)
    parent = ledger.dir / "elsewhere"
    parent.mkdir()
    deep = parent / "a" / "pack"
    write_evidence_pack(ledger.log, str(deep), generator="t")
    work = str(ledger.dir / "tmp")
    assert len(seen) == 1
    assert os.path.dirname(seen[0]) == work
    assert os.path.basename(seen[0]).startswith("pack-")
    assert not os.path.commonpath([str(parent), seen[0]]) == str(parent)
    assert os.listdir(tmp) == []
    assert os.listdir(parent) == ["a"]
    assert os.listdir(work) == []
    if os.name != "nt":
        assert os.stat(work).st_mode & 0o777 == 0o700


def test_private_work_dir_removes_stale_copies_only(ledger):
    import time
    from zn_gate.evidence_timesketch import private_work_dir
    work = ledger.dir / "tmp"
    work.mkdir()
    old, fresh, other = work / "pack-old", work / "pack-fresh", work / "keep-me"
    for d in (old, fresh, other):
        d.mkdir()
        (d / "x").write_text("x", encoding="utf-8")
    two_hours_ago = time.time() - 2 * 3600
    os.utime(old, (two_hours_ago, two_hours_ago))
    os.utime(other, (two_hours_ago, two_hours_ago))
    made = private_work_dir(ledger.log)
    assert os.path.dirname(made) == str(work) and os.path.basename(made).startswith("pack-")
    assert not old.exists() and fresh.exists() and other.exists()


def test_check_without_pack_and_check_with_out_are_refused(ledger, capsys):
    assert cli.cmd_evidence(_args(pack_action="pack", out=ledger.out)) == 0
    capsys.readouterr()
    assert cli.cmd_evidence(_args(check=ledger.out)) == 2
    assert "--check DIR works only with evidence pack" in capsys.readouterr().err
    assert cli.cmd_evidence(_args(pack_action="pack", check=ledger.out, out=str(ledger.dir / "other"))) == 2
    assert "cannot be used with --out" in capsys.readouterr().err
    assert not (ledger.dir / "other").exists()
    assert cli.cmd_evidence(_args(pack_action="pack", check=ledger.out)) == 0



def test_summary_counts_with_prototype_names(tmp_path):
    log = tmp_path / "evidence.jsonl"
    _build_ledger(log, PROTO_SPECS)
    out = tmp_path / "pack"
    write_evidence_pack(str(log), str(out), generator="zn-gate test", now=FIXED_NOW)
    text = (out / "summary.json").read_text(encoding="utf-8")
    keys = sorted(PROTO_NAMES)
    expected = "{" + ",".join(json.dumps(k) + ":1" for k in keys) + "}"
    assert f'"agents":{expected},"rules":{expected}}}\n' in text or text.endswith(f'"agents":{expected},"rules":{expected}}}\n')
    assert '"verdicts":{"allow":4,"block":3}' in text


@pytest.mark.skipif(NODE is None or not NODE_EVIDENCE.is_file(), reason="Node package not available")
def test_node_and_python_write_the_same_summary_for_prototype_names(tmp_path):
    log = tmp_path / "evidence.jsonl"
    _build_ledger(log, PROTO_SPECS)
    driver = ("const ev = require(process.argv[1]);\n"
              "ev.writeEvidencePack(process.argv[3], { generator: 'zn-gate test', now: new Date('2026-11-27T10:00:00Z') }, process.argv[2]);\n")
    node_out = tmp_path / "node"
    subprocess.run([NODE, "-e", driver, str(NODE_EVIDENCE), str(log), str(node_out)], check=True, timeout=120)
    py_out = tmp_path / "py"
    write_evidence_pack(str(log), str(py_out), generator="zn-gate test", now=FIXED_NOW)
    assert sorted(os.listdir(node_out)) == sorted(os.listdir(py_out))
    for name in os.listdir(node_out):
        assert (node_out / name).read_bytes() == (py_out / name).read_bytes(), name


def test_pack_check_manifest_with_invalid_utf8_is_unreadable(ledger, capsys):
    assert cli.cmd_evidence(_args(pack_action="pack", out=ledger.out)) == 0
    capsys.readouterr()
    mp = Path(ledger.out, "manifest.json")
    good = mp.read_bytes()
    mp.write_bytes(b'{"extra":"' + bytes([0xFF]) + b'",' + good[1:])
    res = check_evidence_pack(ledger.out)
    assert not res["ok"] and res["manifest_sha256"] is None
    assert any(p.startswith("manifest.json is missing or unreadable") for p in res["problems"])
    assert cli.cmd_evidence(_args(pack_action="pack", check=ledger.out)) == 1
    assert "manifest.json is missing or unreadable" in capsys.readouterr().err


@pytest.mark.skipif(os.name == "nt", reason="POSIX modes")
def test_pack_into_an_open_folder_that_cannot_be_closed_is_refused_and_writes_nothing(ledger, monkeypatch):
    os.mkdir(ledger.out)
    os.chmod(ledger.out, 0o755)

    def boom(*a, **kw):
        raise PermissionError(1, "Operation not permitted")

    monkeypatch.setattr(os, "chmod", boom)
    with pytest.raises(OSError) as info:
        write_evidence_pack(ledger.log, ledger.out, generator="t")
    assert "is open to other users" in str(info.value)
    assert info.value.pack_started is False
    assert os.listdir(ledger.out) == []
    assert os.stat(ledger.out).st_mode & 0o777 == 0o755
    assert os.listdir(ledger.dir / "tmp") == []


def _rewrite_manifest(out, change):
    mpath = Path(out, "manifest.json")
    manifest = json.loads(mpath.read_text(encoding="utf-8"))
    change(manifest)
    mpath.write_text(json.dumps(manifest, separators=(",", ":")) + "\n", encoding="utf-8")


def test_pack_check_needs_every_standard_member_and_exactly_one_records_file(ledger):
    assert write_evidence_pack(ledger.log, ledger.out, generator="t")["valid"]
    assert check_evidence_pack(ledger.out)["ok"]
    names = ["chain.json", "summary.json", "controls.md", "README.txt"]
    for name in names:
        saved = Path(ledger.out, "manifest.json").read_bytes()
        _rewrite_manifest(ledger.out, lambda m, n=name: m["files"].pop(n))
        res = check_evidence_pack(ledger.out)
        assert not res["ok"] and f"manifest.json does not list {name}" in res["problems"], name
        Path(ledger.out, "manifest.json").write_bytes(saved)
        kept = Path(ledger.out, name).read_bytes()
        Path(ledger.out, name).unlink()
        assert not check_evidence_pack(ledger.out)["ok"], name
        Path(ledger.out, name).write_bytes(kept)
        assert check_evidence_pack(ledger.out)["ok"], name
    _rewrite_manifest(ledger.out, lambda m: [m["files"].pop(n) for n in names[1:]])
    assert not check_evidence_pack(ledger.out)["ok"]


def test_pack_check_fails_when_the_manifest_lists_two_records_files(ledger):
    assert write_evidence_pack(ledger.log, ledger.out, generator="t")["valid"]
    data = Path(ledger.out, "records.jsonl").read_bytes()
    Path(ledger.out, "records.ocsf.jsonl").write_bytes(data)
    _rewrite_manifest(ledger.out, lambda m: m["files"].update({"records.ocsf.jsonl": {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}}))
    res = check_evidence_pack(ledger.out)
    assert not res["ok"] and "manifest.json lists more than one records file" in res["problems"]


def test_pack_check_lists_problems_for_an_incomplete_fake_folder_instead_of_raising(tmp_path):
    empty = tmp_path / "empty-pack"
    empty.mkdir()
    res = check_evidence_pack(str(empty))
    assert res["ok"] is False and res["manifest_sha256"] is None
    assert res["problems"] == ["manifest.json is missing or unreadable (ENOENT): the pack is incomplete"]

    fake = tmp_path / "fake-pack"
    fake.mkdir()
    data = b'{"id":"ev_fake_0","rule":"R-FAKE-1"}\n'
    (fake / "records.jsonl").write_bytes(data)
    (fake / "notes.txt").write_text("example only", encoding="utf-8")
    manifest = {"files": {"records.jsonl": {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)},
                          "chain.json": {"sha256": "0" * 64, "bytes": 2}}}
    (fake / "manifest.json").write_text(json.dumps(manifest) + "\n", encoding="utf-8")
    res = check_evidence_pack(str(fake))
    assert res["ok"] is False
    assert isinstance(res["problems"], list)
    assert any(p.startswith("chain.json: listed in manifest.json but cannot be read") for p in res["problems"])
    assert "notes.txt is in the folder but not in manifest.json" in res["problems"]
    for member in ("summary.json", "controls.md", "README.txt"):
        assert f"manifest.json does not list {member}" in res["problems"]
    assert res["tip_record_hash"] is None and res["log_records"] is None and res["recomputed"] == 0
