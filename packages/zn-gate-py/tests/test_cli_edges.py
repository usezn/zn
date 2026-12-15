"""Edge cases of the evidence export and pack commands: the file system error
texts, the export writer's error paths and the pack's refusals. Temporary
folders and invented records only."""

import errno
import os
import sys
from types import SimpleNamespace

import pytest

from zn_gate import cli
from zn_gate.evidence import export_evidence_ledger, log_evidence

posix_only = pytest.mark.skipif(sys.platform == "win32", reason="POSIX error numbers for real paths")


def _ledger(tmp_path):
    log = tmp_path / "evidence.jsonl"
    for i in range(2):
        assert log_evidence({"verdict": "allow", "phase": "pre", "tool_name": f"example_tool_{i}"}, str(log)) is not None
    return log


@pytest.fixture
def export(tmp_path, monkeypatch, capsys):
    log = _ledger(tmp_path)
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(log))
    monkeypatch.setattr(cli, "export_evidence_ledger",
                        lambda format="jsonl": export_evidence_ledger(str(log), format))

    def _run(output):
        args = SimpleNamespace(export=True, format="jsonl", output=str(output))
        code = cli.cmd_evidence(args)
        return code, capsys.readouterr()
    return _run


def _temp_files(folder):
    return [p.name for p in folder.iterdir() if p.name.startswith(".zn-export-")]


# ------------------------------------------------- file system error texts

FS_CASES = [
    (errno.EPERM, "Your account is not allowed to read or change {p}. Check who owns it and its permissions, then try again."),
    (errno.ENOSPC, "The disk that holds {p} is full. Free some space, then try again."),
    (errno.EDQUOT, "Your disk quota is used up, so {p} cannot be written. Free some space, then try again."),
    (errno.EROFS, "{p} is on a read-only disk. Choose a path on a writable disk, then try again."),
    (errno.ENAMETOOLONG, "The path {p} is too long. Choose a shorter path, then try again."),
    (errno.ELOOP, "The links in the path {p} lead in a circle. Choose another path, then try again."),
    (errno.EIO, "{p} could not be written (Input/output error). Choose another path, then try again."),
]


@pytest.mark.parametrize("code,text", FS_CASES, ids=[errno.errorcode[c] for c, _ in FS_CASES])
def test_export_replace_error_is_explained_in_plain_words(tmp_path, export, monkeypatch, code, text):
    out = tmp_path / "export.jsonl"

    def fail(src, dst):
        raise OSError(code, os.strerror(code) if code != errno.EIO else "Input/output error")

    monkeypatch.setattr(cli.os, "replace", fail)
    status, cap = export(out)
    assert status == 1
    assert cap.err.strip() == "Error: the export was not saved. " + text.format(p=out)
    assert not out.exists() and _temp_files(tmp_path) == []


@pytest.mark.parametrize("name,text", [
    ("WSAEDQUOT", "Your disk quota is used up, so {p} cannot be written. Free some space, then try again."),
    ("WSAELOOP", "The links in the path {p} lead in a circle. Choose another path, then try again."),
    ("WSAENAMETOOLONG", "The path {p} is too long. Choose a shorter path, then try again."),
])
def test_windows_winsock_error_names_get_the_same_text(tmp_path, monkeypatch, name, text):
    # On Windows, errno.errorcode names these codes WSAE...: they must read like their POSIX names.
    out = tmp_path / "export.jsonl"
    monkeypatch.setattr(cli.errno, "errorcode", {10069: name})
    assert cli._fs_error_text(OSError(10069, "x"), out) == text.format(p=out)


def test_export_error_without_errno_falls_back_to_the_error_text(tmp_path, export, monkeypatch):
    out = tmp_path / "export.jsonl"

    def fail(src, dst):
        raise OSError("example failure")

    monkeypatch.setattr(cli.os, "replace", fail)
    status, cap = export(out)
    assert status == 1
    assert f"{out} could not be written (example failure). Choose another path, then try again." in cap.err


@posix_only
def test_export_into_a_missing_folder_says_to_create_it(tmp_path, export):
    out = tmp_path / "missing" / "export.jsonl"
    status, cap = export(out)
    assert status == 1
    assert (f"{out} does not exist, or a folder on its path is missing. "
            "Create the folder first, or choose another --output path, then try again.") in cap.err
    assert not (tmp_path / "missing").exists()


@posix_only
def test_export_below_a_file_says_a_file_is_in_the_way(tmp_path, export):
    blocker = tmp_path / "notes.txt"
    blocker.write_text("keep me", encoding="utf-8")
    out = blocker / "export.jsonl"
    status, cap = export(out)
    assert status == 1
    assert f"A part of the path {out} is a file where a folder should be." in cap.err
    assert blocker.read_text(encoding="utf-8") == "keep me"


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="Linux reports EISDIR for this rename")
def test_export_onto_a_folder_says_it_is_a_folder(tmp_path, export):
    out = tmp_path / "exports"
    out.mkdir()
    status, cap = export(out)
    assert status == 1
    assert f"{out} is a folder where a file should be. Choose a file name, then try again." in cap.err
    assert out.is_dir() and list(out.iterdir()) == []
    assert _temp_files(tmp_path) == []


# ------------------------------------------------- export writer error paths

def test_export_write_error_removes_the_temporary_file(tmp_path, export, monkeypatch):
    out = tmp_path / "export.jsonl"
    out.write_text("old", encoding="utf-8")

    def no_space(fd):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(cli.os, "fsync", no_space)
    status, cap = export(out)
    assert status == 1
    assert f"The disk that holds {out} is full." in cap.err
    assert out.read_text(encoding="utf-8") == "old"
    assert _temp_files(tmp_path) == []


def test_export_error_is_reported_even_when_the_temporary_file_cannot_be_removed(tmp_path, export, monkeypatch):
    out = tmp_path / "export.jsonl"
    seen = []
    real_unlink = os.unlink

    def fail_replace(src, dst):
        raise OSError(errno.EROFS, "Read-only file system")

    def fail_unlink(path, *args, **kwargs):
        if not os.path.basename(str(path)).startswith(".zn-export-"):
            return real_unlink(path, *args, **kwargs)
        seen.append(path)
        raise OSError(errno.EBUSY, "Device or resource busy")

    monkeypatch.setattr(cli.os, "replace", fail_replace)
    monkeypatch.setattr(cli.os, "unlink", fail_unlink)
    status, cap = export(out)
    assert status == 1
    assert f"{out} is on a read-only disk." in cap.err
    assert len(seen) == 1
    assert not out.exists()
    # The temporary file stays behind when it cannot be removed.
    assert _temp_files(tmp_path) == [os.path.basename(seen[0])]


def test_export_writes_lf_line_endings_and_no_temporary_file(tmp_path, export):
    out = tmp_path / "export.jsonl"
    status, cap = export(out)
    assert status == 0
    data = out.read_bytes()
    assert data.count(b"\n") == 2 and b"\r\n" not in data
    assert f"Exported 2 records to {out} (Integrity: VALID)." in cap.out
    assert _temp_files(tmp_path) == []


# ------------------------------------------------- evidence pack refusals

def _pack_args(**kw):
    base = dict(verify=False, export=False, pack_action="pack", out=None, check=None, since=None, until=None,
                format="jsonl", include_preview=False)
    base.update(kw)
    return SimpleNamespace(**base)


@pytest.mark.parametrize("out", [None, ""])
def test_pack_without_out_is_refused(tmp_path, monkeypatch, capsys, out):
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(tmp_path / "evidence.jsonl"))
    assert cli.cmd_evidence(_pack_args(out=out)) == 2
    assert capsys.readouterr().err.strip() == "zn-gate: evidence pack needs --out DIR (a new or empty folder)."
    assert list(tmp_path.iterdir()) == []


def test_pack_option_problem_is_reported_before_the_out_check(tmp_path, capsys):
    assert cli.cmd_evidence(_pack_args(format="csv")) == 2
    assert capsys.readouterr().err.strip() == 'zn-gate: evidence pack supports --format jsonl or ocsf (got "csv").'


def test_pack_inverted_range_writes_nothing(tmp_path, capsys):
    out = tmp_path / "pack"
    assert cli.cmd_evidence(_pack_args(out=str(out), since="2026-11-05", until="2026-11-01")) == 2
    assert capsys.readouterr().err.strip() == "zn-gate: --since is after --until, so the period is empty."
    assert not out.exists()


def test_pack_error_without_a_started_flag_says_incomplete(tmp_path, monkeypatch, capsys):
    log = _ledger(tmp_path)
    out = tmp_path / "pack"
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(log))

    def fail(*args, **kwargs):
        raise OSError(errno.EROFS, "Read-only file system")

    monkeypatch.setattr(cli, "write_evidence_pack", fail)
    assert cli.cmd_evidence(_pack_args(out=str(out))) == 1
    err = capsys.readouterr().err
    assert err.startswith(f"zn-gate: the pack stopped. {out} is on a read-only disk.")
    assert err.rstrip().endswith(f"{out} is incomplete: do not use it.")


def test_pack_of_an_intact_log_reports_the_count_and_tip(tmp_path, monkeypatch, capsys):
    log = _ledger(tmp_path)
    out = tmp_path / "pack"
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(log))
    assert cli.cmd_evidence(_pack_args(out=str(out))) == 0
    cap = capsys.readouterr()
    assert cap.err == ""
    assert cap.out.startswith(f"Pack written to {out}: 2 records in the period, ")
    assert ", chain intact (2 records in the log, tip " in cap.out
    assert "does not show the log was not cut short" in cap.out
