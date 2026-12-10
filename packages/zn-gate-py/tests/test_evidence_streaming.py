"""
Evidence export and pack read the log as a stream (memory does not grow with the log), and clean up after
themselves: stale copies of the log and partial exports left by a killed run are removed at the next start, and a
disk that is too small is refused with one plain line before anything is written.
Only temporary folders and invented values.
"""

import json
import os
import subprocess
import sys
import time

import pytest

from zn_gate import cli, evidence_pack as ep, evidence_timesketch as ts
from zn_gate.evidence import export_evidence_ledger, log_evidence

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src")
FORMATS = ["jsonl", "csv", "timesketch", "timesketch-csv", "ocsf"]
HOUR = 60 * 60


def _env(zn_home):
    env = dict(os.environ)
    env["PYTHONPATH"] = SRC + os.pathsep + env.get("PYTHONPATH", "")
    env["HOME"] = env["USERPROFILE"] = os.path.dirname(zn_home)
    env["ZN_HOME"] = zn_home
    env["ZN_STATS"] = "off"
    return env


def _ledger(zn_home, n=4, reason=""):
    os.makedirs(zn_home, exist_ok=True)
    path = os.path.join(zn_home, "evidence.jsonl")
    for i in range(n):
        assert log_evidence({"verdict": "block" if i % 2 else "allow", "phase": "pre", "tool_name": f"example_tool_{i}",
                             "reason": reason}, path)
    return path


def _old(path, age=2 * HOUR):
    t = time.time() - age
    os.utime(path, (t, t))


def _stream_text(path, fmt):
    res = export_evidence_ledger(path, fmt, stream=True)
    stream = res["stream"]
    try:
        text = "".join(stream.chunks())
    finally:
        stream.close()
    return res, text


@pytest.mark.parametrize("fmt", FORMATS)
def test_stream_gives_the_same_text_as_the_whole_export(tmp_path, fmt):
    path = _ledger(str(tmp_path / "zn"), n=6, reason="r")
    whole = export_evidence_ledger(path, fmt)
    res, text = _stream_text(path, fmt)
    assert text == whole["content"] and text != ""
    assert res["content"] == "" and res["total"] == whole["total"] == 6
    assert res["valid"] is True and res["tip_hash"] == whole["tip_hash"]


def test_jsonl_export_is_the_log_byte_for_byte_and_keeps_odd_lines(tmp_path):
    path = _ledger(str(tmp_path / "zn"), n=3)
    with open(path, "ab") as f:
        f.write(b"\r\n\n  \n\xff not json \xfe\n")
    raw = open(path, "rb").read()
    whole = export_evidence_ledger(path, "jsonl")
    assert whole["content"] == raw.decode("utf-8", errors="replace")
    _, text = _stream_text(path, "jsonl")
    assert text == whole["content"]
    assert whole["valid"] is False


def test_log_without_final_newline_gets_one(tmp_path):
    path = _ledger(str(tmp_path / "zn"), n=2)
    raw = open(path, "rb").read().rstrip(b"\n")
    open(path, "wb").write(raw)
    for fmt in ("jsonl", "csv"):
        _, text = _stream_text(path, fmt)
        assert text == export_evidence_ledger(path, fmt)["content"]
    assert _stream_text(path, "jsonl")[1].endswith("\n")


_RSS_SCRIPT = """
import os, resource, sys
from zn_gate import cli, evidence_pack as ep
from zn_gate.evidence import export_evidence_ledger
what, out = sys.argv[1], sys.argv[2]
if what == "export":
    res = export_evidence_ledger(format="jsonl", stream=True)
    cli._write_export_output(out, cli._pieces_then_close(res["stream"]))
else:
    ep.write_evidence_pack(os.path.join(os.environ["ZN_HOME"], "evidence.jsonl"), out, generator="t")
# VmHWM is this process\'s own peak (ru_maxrss can carry the size of a big parent that forked it).
peak_kb = None
try:
    for line in open("/proc/self/status"):
        if line.startswith("VmHWM:"):
            peak_kb = int(line.split()[1])
except OSError:
    pass
print(peak_kb if peak_kb is not None else resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
"""


@pytest.mark.skipif(os.name != "posix", reason="peak resident size is read with resource")
@pytest.mark.parametrize("what", ["export", "pack"])
def test_peak_memory_does_not_grow_with_the_log(tmp_path, what):
    zn_home = str(tmp_path / "zn")
    # About 50 MB: 500 records of 100 KB. Reading it whole would take 150 MB or more.
    path = _ledger(zn_home, n=500, reason="x" * 100_000)
    assert os.path.getsize(path) > 50_000_000
    r = subprocess.run([sys.executable, "-c", _RSS_SCRIPT, what, str(tmp_path / "out")], env=_env(zn_home),
                       capture_output=True, text=True, timeout=300)
    assert r.returncode == 0, r.stderr
    rss = int(r.stdout.split()[-1])
    peak_mb = rss / 1024 if sys.platform != "darwin" else rss / (1024 * 1024)
    assert peak_mb < 90, f"peak {peak_mb:.0f} MB for a 50 MB log"


# ------------------------------------------------------------------ leftovers of a killed run

def _leftover_copy(zn_home, name="pack-abcd1234"):
    d = os.path.join(zn_home, "tmp", name)
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, "evidence.jsonl")
    open(p, "wb").write(b"x" * 1000)
    return d


def test_pack_removes_stale_copies_and_keeps_fresh_ones(tmp_path):
    zn_home = str(tmp_path / "zn")
    path = _ledger(zn_home)
    stale = _leftover_copy(zn_home, "pack-stale")
    fresh = _leftover_copy(zn_home, "pack-fresh")
    other = _leftover_copy(zn_home, "keep-me")
    _old(stale)
    _old(other)
    ep.write_evidence_pack(path, str(tmp_path / "pack"), generator="t")
    assert not os.path.exists(stale)
    assert os.path.isdir(fresh) and os.path.isdir(other)


def test_export_removes_stale_copies_and_partial_exports(tmp_path):
    zn_home = str(tmp_path / "zn")
    path = _ledger(zn_home)
    stale = _leftover_copy(zn_home, "pack-stale")
    _old(stale)
    out_dir = tmp_path / "out"
    out_dir.mkdir()
    partial = out_dir / ".zn-export-abc123.tmp"
    fresh = out_dir / ".zn-export-running.tmp"
    unrelated = out_dir / "notes.tmp"
    for f in (partial, fresh, unrelated):
        f.write_bytes(b"partial")
    _old(str(partial))
    _old(str(unrelated))
    r = subprocess.run([sys.executable, "-m", "zn_gate.cli", "evidence", "--export", "--output", str(out_dir / "e.jsonl")],
                       env=_env(zn_home), capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    assert not os.path.exists(stale) and not partial.exists()
    assert fresh.exists() and unrelated.exists()
    assert (out_dir / "e.jsonl").read_bytes() == open(path, "rb").read()


@pytest.mark.skipif(os.name != "posix", reason="links")
def test_reaping_never_follows_or_removes_a_link(tmp_path):
    target = tmp_path / "precious"
    target.write_bytes(b"keep")
    out_dir = tmp_path / "out"
    out_dir.mkdir()
    link = out_dir / ".zn-export-link.tmp"
    os.symlink(str(target), str(link))
    assert ts.reap_stale_export_temps(str(out_dir), now=time.time() + 5 * HOUR) == 0
    assert os.path.islink(str(link)) and target.read_bytes() == b"keep"


def test_reaping_a_missing_folder_is_quiet(tmp_path):
    assert ts.reap_stale_export_temps(str(tmp_path / "nope")) == 0
    assert ts.reap_stale_work_copies(str(tmp_path / "nope" / "evidence.jsonl")) == 0


# ------------------------------------------------------------------ free disk space

def test_check_free_space_counts_the_copy_and_the_output_once_each(tmp_path):
    path = _ledger(str(tmp_path / "zn"), n=3, reason="x" * 1000)
    size = os.path.getsize(path)
    asked = []

    def free(p):
        asked.append(p)
        return 2 * size + 2 * 1024 * 1024

    ts.check_free_space(path, str(tmp_path / "out"), True, free)  # same disk: twice the log, and it fits
    assert len(asked) == 1  # one disk, asked once
    with pytest.raises(ts.NotEnoughSpace) as e:
        ts.check_free_space(path, str(tmp_path / "out"), True, lambda p: size + 100)
    assert "Not enough free disk space for the export" in str(e.value) and "\n" not in str(e.value)


def test_pack_is_refused_on_a_small_disk_before_anything_is_written(tmp_path):
    zn_home = str(tmp_path / "zn")
    path = _ledger(zn_home)
    out = tmp_path / "pack"
    with pytest.raises(ep.PackReadError) as e:
        ep.write_evidence_pack(path, str(out), generator="t", free_space=lambda p: 10)
    assert "Not enough free disk space for the pack" in str(e.value)
    assert getattr(e.value, "pack_started", None) is False
    assert not out.exists()


def test_cli_pack_prints_one_line_when_the_disk_is_small(tmp_path, monkeypatch, capsys):
    zn_home = str(tmp_path / "zn")
    path = _ledger(zn_home)
    monkeypatch.setattr(cli, "EVIDENCE_FILE", path)
    monkeypatch.setattr(ts, "free_space_bytes", lambda p: 10)
    from types import SimpleNamespace
    args = SimpleNamespace(verify=False, export=False, pack_action="pack", out=str(tmp_path / "pack"), check=None,
                           since=None, until=None, format="jsonl", include_preview=False)
    assert cli.cmd_evidence(args) == 1
    err = capsys.readouterr().err
    assert err.count("\n") == 1 and "Not enough free disk space for the pack" in err and "was not written" in err
    assert not (tmp_path / "pack").exists()


def test_cli_export_is_refused_on_a_small_disk_and_writes_nothing(tmp_path, monkeypatch, capsys):
    from types import SimpleNamespace
    path = _ledger(str(tmp_path / "zn"))
    monkeypatch.setattr(cli, "EVIDENCE_FILE", path)
    monkeypatch.setattr(ts, "free_space_bytes", lambda p: 10)
    out = tmp_path / "e.jsonl"
    args = SimpleNamespace(verify=False, export=True, pack_action=None, output=str(out), format="jsonl",
                           include_preview=False, manifest=False)
    assert cli.cmd_evidence(args) == 1
    err = capsys.readouterr().err
    assert err.count("\n") == 1 and "Not enough free disk space for the export" in err
    assert not out.exists() and [p.name for p in tmp_path.iterdir() if p.name.startswith(".zn-export-")] == []


def test_unreadable_free_space_does_not_block(tmp_path):
    path = _ledger(str(tmp_path / "zn"))

    def broken(p):
        raise OSError("no statvfs")

    ts.check_free_space(path, str(tmp_path / "out"), True, broken)


def test_pack_made_with_streaming_checks_out(tmp_path):
    zn_home = str(tmp_path / "zn")
    path = _ledger(zn_home, n=7, reason="r")
    out = str(tmp_path / "pack")
    res = ep.write_evidence_pack(path, out, generator="t")
    assert res["valid"] is True and res["records"] == 7
    files = json.load(open(os.path.join(out, "manifest.json")))["files"]
    assert files["records.jsonl"]["bytes"] == os.path.getsize(os.path.join(out, "records.jsonl"))
