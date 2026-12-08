"""Guard paths of the Python package that had no test: the pack re-check refusals (link, non-regular files, tampered
manifest and chain), the owner-only access list checks that run on any system, the safe-read refusals, the `reach
--history` argument checks and the Node probe. Only temporary folders, fake homes and invented values."""
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from zn_gate import _winacl, node_tools, reach_history, win_path
from zn_gate import evidence as py_ev
from zn_gate._safe_io import NotRegularFileError, open_regular
from zn_gate.evidence_pack import check_evidence_pack, pack_target_problem, write_evidence_pack

GENESIS = "0" * 64
POSIX_ONLY = pytest.mark.skipif(sys.platform == "win32", reason="POSIX links and pipes")


def _ledger(path, count=3):
    prev = GENESIS
    lines = []
    for i in range(count):
        base = {"id": f"ev_t_{i}", "timestamp": f"2026-11-0{i + 1}T10:00:00.000Z", "agent_environment": "agent-a",
                "phase": "tool-call", "tool_name": "shell", "payload_sha256": "0" * 64, "payload_preview": f"p{i}",
                "verdict": "allow", "rule": None, "reason": None, "confidence": 1, "latency_us": 3, "engine": "e",
                "prev_hash": prev}
        h = hashlib.sha256((prev + ":" + py_ev._canonical(base)).encode("utf-8")).hexdigest()
        lines.append(py_ev._canonical({**base, "record_hash": h}))
        prev = h
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("".join(line + "\n" for line in lines))


@pytest.fixture
def pack(tmp_path):
    log = tmp_path / "ledger.jsonl"
    _ledger(log)
    out = tmp_path / "pack"
    write_evidence_pack(str(log), str(out), include_preview=True)
    return out


def _remanifest(out, name):
    data = Path(out, name).read_bytes()
    mpath = Path(out, "manifest.json")
    m = json.loads(mpath.read_text(encoding="utf-8"))
    m["files"][name] = {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
    mpath.write_text(json.dumps(m), encoding="utf-8")


def _set_chain(out, **changes):
    cpath = Path(out, "chain.json")
    c = json.loads(cpath.read_text(encoding="utf-8"))
    c.update(changes)
    cpath.write_text(json.dumps(c), encoding="utf-8")
    _remanifest(out, "chain.json")


# --- check_evidence_pack refusals --------------------------------------------------------------------------------

def test_check_good_pack(pack):
    res = check_evidence_pack(str(pack))
    assert res["ok"] and res["recomputed"] == 3 and res["problems"] == []


def test_check_missing_folder_and_plain_file(tmp_path):
    res = check_evidence_pack(str(tmp_path / "nope"))
    assert not res["ok"] and "cannot read" in res["problems"][0]
    f = tmp_path / "file"
    f.write_text("x")
    res = check_evidence_pack(str(f))
    assert not res["ok"] and "is not a folder" in res["problems"][0]


@POSIX_ONLY
def test_check_refuses_a_link_to_the_pack(pack, tmp_path):
    link = tmp_path / "link"
    link.symlink_to(pack, target_is_directory=True)
    res = check_evidence_pack(str(link))
    assert not res["ok"] and "is not a folder" in res["problems"][0]


@POSIX_ONLY
def test_check_refuses_a_symlinked_member_and_a_pipe_member(pack, tmp_path):
    other = tmp_path / "other.txt"
    other.write_text("x")
    (pack / "README.txt").unlink()
    (pack / "README.txt").symlink_to(other)
    res = check_evidence_pack(str(pack))
    assert not res["ok"] and "README.txt is not a regular file" in res["problems"]
    (pack / "README.txt").unlink()
    if subprocess.run(["mkfifo", str(pack / "README.txt")]).returncode != 0:
        pytest.skip("mkfifo not available")
    res = check_evidence_pack(str(pack))  # must return, not block on the pipe
    assert not res["ok"] and "README.txt is not a regular file" in res["problems"]


@POSIX_ONLY
def test_check_symlinked_manifest_is_unreadable(pack, tmp_path):
    real = tmp_path / "m.json"
    real.write_bytes((pack / "manifest.json").read_bytes())
    (pack / "manifest.json").unlink()
    (pack / "manifest.json").symlink_to(real)
    res = check_evidence_pack(str(pack))
    assert not res["ok"] and "manifest.json is missing or unreadable" in res["problems"][0]


def test_check_manifest_shapes(pack):
    mpath = pack / "manifest.json"
    mpath.write_text("not json", encoding="utf-8")
    assert "unreadable" in check_evidence_pack(str(pack))["problems"][0]
    mpath.write_text('{"files": []}', encoding="utf-8")
    assert 'no "files" list' in check_evidence_pack(str(pack))["problems"][0]
    mpath.write_text("[]", encoding="utf-8")
    assert 'no "files" list' in check_evidence_pack(str(pack))["problems"][0]


def test_check_manifest_names_and_missing_members(pack):
    mpath = pack / "manifest.json"
    m = json.loads(mpath.read_text(encoding="utf-8"))
    m["files"]["../evil"] = {"sha256": "0" * 64, "bytes": 1}
    del m["files"]["controls.md"]
    mpath.write_text(json.dumps(m), encoding="utf-8")
    probs = check_evidence_pack(str(pack))["problems"]
    assert any("unexpected file name" in p for p in probs)
    assert "manifest.json does not list controls.md" in probs
    assert "controls.md is in the folder but not in manifest.json" in probs


def test_check_size_mismatch_and_unreadable_member(pack):
    mpath = pack / "manifest.json"
    m = json.loads(mpath.read_text(encoding="utf-8"))
    m["files"]["summary.json"]["bytes"] += 1
    mpath.write_text(json.dumps(m), encoding="utf-8")
    assert "summary.json: size does not match manifest.json" in check_evidence_pack(str(pack))["problems"]
    (pack / "summary.json").unlink()
    assert any(p.startswith("summary.json: listed in manifest.json but cannot be read")
               for p in check_evidence_pack(str(pack))["problems"])


def test_check_manifest_without_records_or_with_two(pack):
    mpath = pack / "manifest.json"
    base = json.loads(mpath.read_text(encoding="utf-8"))
    m = json.loads(json.dumps(base))
    del m["files"]["records.jsonl"]
    mpath.write_text(json.dumps(m), encoding="utf-8")
    assert "manifest.json lists no records file" in check_evidence_pack(str(pack))["problems"]
    m = json.loads(json.dumps(base))
    shutil_copy = (pack / "records.jsonl").read_bytes()
    (pack / "records.ocsf.jsonl").write_bytes(shutil_copy)
    m["files"]["records.ocsf.jsonl"] = {"sha256": hashlib.sha256(shutil_copy).hexdigest(), "bytes": len(shutil_copy)}
    mpath.write_text(json.dumps(m), encoding="utf-8")
    assert "manifest.json lists more than one records file" in check_evidence_pack(str(pack))["problems"]


def test_check_chain_json_problems(pack):
    cpath = pack / "chain.json"
    cpath.write_text("{broken", encoding="utf-8")
    _remanifest(pack, "chain.json")
    assert "chain.json is not valid JSON" in check_evidence_pack(str(pack))["problems"][0]
    cpath.write_text("[]", encoding="utf-8")
    _remanifest(pack, "chain.json")
    assert check_evidence_pack(str(pack))["problems"] == ["chain.json is not an object"]


def test_check_chain_tip_count_and_range_disagreements(pack):
    _set_chain(pack, tip_record_hash="not-a-hash")
    assert "chain.json: tip_record_hash is not a sha256" in check_evidence_pack(str(pack))["problems"]
    _set_chain(pack, tip_record_hash=GENESIS, range_records=99)
    assert any("but chain.json says 99" in p for p in check_evidence_pack(str(pack))["problems"])
    _set_chain(pack, range_records=3, range_first={"record_hash": "x"}, range_last={"record_hash": "y"})
    probs = check_evidence_pack(str(pack))["problems"]
    assert "the first record does not match range_first in chain.json" in probs
    assert "the last record does not match range_last in chain.json" in probs


def test_check_broken_chain_is_a_note_not_a_pass_of_the_hashes(pack):
    _set_chain(pack, verified=False, error="x\x00y")
    res = check_evidence_pack(str(pack))
    assert res["ok"] and any("NOT intact" in n and "x?y" in n for n in res["notes"])


def test_check_records_edit_with_matching_manifest_is_caught(pack):
    rec = pack / "records.jsonl"
    rec.write_bytes(rec.read_bytes().replace(b'"p1"', b'"q1"'))
    _remanifest(pack, "records.jsonl")
    res = check_evidence_pack(str(pack))
    assert not res["ok"] and "record ev_t_1: its hash does not match its content" in res["problems"]


def test_check_skips_unparsable_lines_and_reports_the_count(pack):
    rec = pack / "records.jsonl"
    rec.write_bytes(rec.read_bytes() + b"not json\n[1]\n")
    _remanifest(pack, "records.jsonl")
    res = check_evidence_pack(str(pack))
    assert not res["ok"] and any("has 5 records but chain.json says 3" in p for p in res["problems"])


def test_check_ocsf_pack_notes_missing_hashes(tmp_path):
    log = tmp_path / "ledger.jsonl"
    _ledger(log)
    out = tmp_path / "pack"
    write_evidence_pack(str(log), str(out), fmt="ocsf")
    res = check_evidence_pack(str(out))
    assert res["ok"] and any("OCSF records carry no record_hash" in n for n in res["notes"])


def test_pack_target_problem(tmp_path):
    assert pack_target_problem(str(tmp_path / "missing")) is None
    f = tmp_path / "f"
    f.write_text("x")
    assert "not empty" in pack_target_problem(str(tmp_path))
    assert "not a folder" in pack_target_problem(str(f))
    empty = tmp_path / "e"
    empty.mkdir()
    assert pack_target_problem(str(empty)) is None


@POSIX_ONLY
def test_pack_target_refuses_a_link(tmp_path):
    real = tmp_path / "real"
    real.mkdir()
    link = tmp_path / "ln"
    link.symlink_to(real, target_is_directory=True)
    assert "is a link" in pack_target_problem(str(link))


# --- _safe_io ----------------------------------------------------------------------------------------------------

def test_open_regular_reads_and_refuses(tmp_path):
    f = tmp_path / "a"
    f.write_bytes(b"hi")
    with open_regular(str(f)) as h:
        assert h.read() == b"hi"
    with pytest.raises(FileNotFoundError):
        open_regular(str(tmp_path / "none"))


@pytest.mark.skipif(sys.platform == "win32", reason="opening a folder fails differently on Windows")
def test_open_regular_refuses_a_folder(tmp_path):
    with pytest.raises(IsADirectoryError):
        open_regular(str(tmp_path))


@POSIX_ONLY
def test_open_regular_pipe_and_link(tmp_path):
    fifo = tmp_path / "p"
    if subprocess.run(["mkfifo", str(fifo)]).returncode != 0:
        pytest.skip("mkfifo not available")
    with pytest.raises(NotRegularFileError):
        open_regular(str(fifo))
    real = tmp_path / "r"
    real.write_bytes(b"x")
    ln = tmp_path / "l"
    ln.symlink_to(real)
    with open_regular(str(ln)) as h:
        assert h.read() == b"x"
    assert NotRegularFileError().strerror == "it is not a regular file"


# --- _winacl: the parts that run on any system -------------------------------------------------------------------

ME = "S-1-5-21-1111111111-2222222222-3333333333-1001"
OTHER = "S-1-5-21-1111111111-2222222222-3333333333-1002"


def test_problems_private_and_each_refusal():
    assert _winacl.problems(f"O:{ME}G:DUD:PAI(A;OICI;FA;;;{ME})(A;OICI;FA;;;SY)(A;;FA;;;BA)", ME) == []
    assert _winacl.problems(f"O:{ME}G:DU", ME) == ["no access list (open to everyone)"]
    assert _winacl.problems("", ME) == ["no access list (open to everyone)"]
    open_list = _winacl.problems(f"O:{OTHER}G:DUD:AI(A;OICI;FA;;;{ME})(A;OICI;FR;;;BU)(A;OICI;FR;;;WD)(A;;FA;;;)", ME)
    assert f"owner is {OTHER}" in open_list
    assert "inherits permissions from its parent" in open_list
    assert "allows BU" in open_list
    assert "allows WD" in open_list
    assert "allows unknown" in open_list


def test_problems_entry_types_and_inherited_entries():
    p = _winacl.problems(f"O:{ME}D:P(D;;FA;;;WD)(AU;;FA;;;{ME})(A;ID;FA;;;{OTHER})(A;;FA;;;{ME})", ME)
    assert p == ["entry type AU", f"inherited entry for {OTHER}"]
    assert _winacl.problems("D:P(A;;FA;;;SY)", ME) == ["owner is unknown"]


def test_problems_machine_aliases_need_the_machine_prefix():
    admin = "S-1-5-21-1111111111-2222222222-3333333333-500"
    # LA is the machine's Administrator account (RID 500): trusted only when it is the current user
    assert _winacl.problems(f"O:LAD:P(A;;FA;;;{admin})", admin) == []
    assert _winacl.problems(f"O:LAD:P(A;;FA;;;{ME})", ME) == ["owner is LA"]
    assert _winacl._norm("LA", "not a sid") == "LA"
    assert _winacl._norm("la", ME).endswith("-500")


def test_parse_sddl_drops_sacl_and_reads_flags():
    acl = _winacl._parse_sddl(f"O:{ME}G:DUD:PAI(A;OICI;FA;;;{ME})S:(AU;SA;FA;;;WD)")
    assert acl["flags"] == "PAI" and len(acl["aces"]) == 1 and acl["owner"] == ME
    assert _winacl._parse_sddl(None)["has_dacl"] is False


def test_str_env_why_and_fail():
    env = _winacl._str_env({"A": Path("/x"), "B": None, "C": 5})
    assert env == {"A": os.fspath(Path("/x")), "C": "5"}
    assert _winacl._why({"stderr": "  a   b\n c "}) == ": a b c"
    assert _winacl._why({}) == ""
    assert len(_winacl._why({"stdout": "x" * 500})) <= 162
    err = _winacl._fail("the dir", "why")
    assert isinstance(err, OSError) and "(why)" in str(err) and "will not write the pack there" in str(err)


def test_tools_default_to_system_powershell_only_without_a_runner(monkeypatch):
    monkeypatch.setattr(_winacl, "system_powershell", lambda: "SYS")
    assert _winacl.Tools().powershell == "SYS"
    assert _winacl.Tools(run=lambda *a: {}).powershell is None
    assert _winacl.Tools(powershell="X").powershell == "X"


@pytest.mark.skipif(sys.platform == "win32", reason="only non-Windows has no system PowerShell")
def test_system_powershell_is_none_off_windows():
    assert _winacl.system_powershell() is None


def test_ensure_private_fails_closed_without_powershell(tmp_path):
    tools = _winacl.Tools(run=lambda *a: {"status": 0, "stdout": "", "stderr": ""}, powershell=None)
    with pytest.raises(OSError) as e:
        _winacl.ensure_private(str(tmp_path), tools)
    assert "PowerShell was not found" in str(e.value)
    for fn, args in ((_winacl._read_sddl, (str(tmp_path), tools)), (_winacl._apply, (str(tmp_path), ME, tools))):
        with pytest.raises(OSError):
            fn(*args)


def _tools(sid_out, sddl_out="D:", status=0, apply_status=0):
    def run(file, args, env):
        script = args[-1]
        if "WindowsIdentity" in script:
            return {"status": status, "stdout": sid_out, "stderr": ""}
        if "ZN_ACL_SID" in env:
            return {"status": apply_status, "stdout": "", "stderr": "denied"}
        return {"status": status, "stdout": sddl_out, "stderr": "no"}
    return _winacl.Tools(run=run, powershell="ps")


def test_ensure_private_rejects_bad_sid_and_failed_reads(tmp_path):
    with pytest.raises(OSError):
        _winacl.ensure_private(str(tmp_path), _tools("not-a-sid"))
    with pytest.raises(OSError):
        _winacl.ensure_private(str(tmp_path), _tools(ME, status=1))
    with pytest.raises(OSError) as e:
        _winacl.ensure_private(str(tmp_path), _tools(ME, sddl_out="garbage"))
    assert "could not read its permissions" in str(e.value)


def test_ensure_private_reports_failed_apply_and_still_open_list(tmp_path):
    open_sddl = f"O:{ME}G:DUD:AI(A;OICI;FA;;;{ME})(A;OICI;FR;;;WD)"
    with pytest.raises(OSError) as e:
        _winacl.ensure_private(str(tmp_path), _tools(ME, sddl_out=open_sddl, apply_status=1))
    assert "could not set its permissions: denied" in str(e.value)
    with pytest.raises(OSError) as e:  # apply "succeeds" but the list read back is still open: fail closed
        _winacl.ensure_private(str(tmp_path), _tools(ME, sddl_out=open_sddl))
    assert "inherits permissions" in str(e.value)
    _winacl.ensure_private(str(tmp_path), _tools(ME, sddl_out=f"O:{ME}G:DUD:PAI(A;OICI;FA;;;{ME})"))


def test_default_run_maps_launch_errors_to_status_1(monkeypatch):
    def boom(*a, **k):
        raise OSError("no such program")
    monkeypatch.setattr(_winacl.subprocess, "run", boom)
    r = _winacl._default_run("C:\\x\\powershell.exe", [], {"A": 1})
    assert r["status"] == 1 and "no such program" in r["stderr"]

    class Done:
        returncode = 0
        stdout = None
        stderr = None
    seen = {}

    def ok(cmd, **k):
        seen.update(k)
        return Done()
    monkeypatch.setattr(_winacl.subprocess, "run", ok)
    r = _winacl._default_run("C:\\x\\powershell.exe", ["-a"], {"ZN_ACL_PATH": Path("/p")})
    assert r == {"status": 0, "stdout": "", "stderr": ""}
    assert seen["shell"] is False and seen["env"]["ZN_ACL_PATH"] == os.fspath(Path("/p"))
    assert seen["env"]["PSModulePath"].endswith("Modules")


# --- node_tools, win_path, reach --history arguments -------------------------------------------------------------

def test_node_available_needs_both_node_and_npx(monkeypatch):
    for found, want in (({"node", "npx"}, True), ({"node"}, False), ({"npx"}, False), (set(), False)):
        monkeypatch.setattr(node_tools.shutil, "which", lambda n, f=found: "/x/" + n if n in f else None)
        assert node_tools.node_available() is want


def test_win_path_empty_text_is_unchanged():
    assert win_path.normalize_win32_spelling("") == ("", False)


@pytest.mark.parametrize("args,needle", [
    (["--max-seconds"], "--max-seconds must be a whole number"),
    (["--history", "--max-seconds=0"], "--max-seconds must be a whole number"),
    (["--history", "--max-seconds=3601"], "--max-seconds must be a whole number"),
    (["--history", "--max-seconds=x"], "--max-seconds must be a whole number"),
    (["--history", "--json", "--json"], "was given more than once"),
    (["--history", "--json", "--sarif"], "choose one of --json and --sarif"),
    (["--history", "--fail-on=bogus"], "--fail-on must be one of"),
    (["--history", "--fail-on"], "--fail-on must be one of"),
    (["--history", "--wat"], "unknown option --wat"),
    (["--history", "a", "b"], "only one folder at a time"),
    (["--max-seconds=5"], "--max-seconds goes with --history"),
    ([], "only --history is in the Python package"),
    (["--history", "somefolder"], "--history reads your home folder"),
    (["--history", "--remember"], "--history reads your home folder"),
    (["--history", "--sarif"], "--history reads your home folder"),
    (["--history", "--fail-on=high"], "--history reads your home folder"),
])
def test_reach_run_refuses_bad_arguments_without_reading_anything(args, needle, capsys, monkeypatch):
    monkeypatch.setattr(reach_history, "history", lambda **k: pytest.fail("history must not run"))
    assert reach_history.run(args) == 2
    assert needle in capsys.readouterr().err


def test_reach_run_help_and_failure_and_json(capsys, monkeypatch):
    assert reach_history.run(["--help"]) == 0
    assert "Read only" in capsys.readouterr().out
    monkeypatch.setenv("ZN_STATS", "on")

    def boom(**k):
        raise RuntimeError("scan broke")
    monkeypatch.setattr(reach_history, "history", boom)
    assert reach_history.run(["--history"]) == 2
    assert "could not finish: scan broke" in capsys.readouterr().err
    monkeypatch.setattr(reach_history, "history", lambda **k: {"findings": [], "max_seconds": k.get("max_seconds")})
    assert reach_history.run(["--history", "--json", "--max-seconds", "7"]) == 0
    assert json.loads(capsys.readouterr().out)["max_seconds"] == 7
    assert os.environ["ZN_STATS"] == "off"
