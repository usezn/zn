"""
`evidence --export --output` never writes over the evidence log itself, nor over a symlink or a hard link to it.
The check runs before the export is read or the output is written; the log is left as it was and the exit code is 2.
Only temporary folders and invented values.
"""

import errno
import os
import sys

import pytest

from zn_gate import cli
from zn_gate.evidence import export_evidence_ledger, log_evidence

REFUSAL = "the output file is the evidence log itself; choose another path"
LINKS_SKIP = pytest.mark.skipif(
    sys.platform == "win32",
    reason="symlink and hard link cases are not created on Windows; the Linux run covers them",
)


def _ledger(tmp_path):
    p = tmp_path / "evidence.jsonl"
    for i in range(2):
        rec = log_evidence({"verdict": "allow", "phase": "pre", "tool_name": f"example_tool_{i}"}, str(p))
        assert rec is not None
    return p


@pytest.fixture
def run(monkeypatch, capsys):
    def _run(ledger, output, export=None):
        monkeypatch.setattr(cli, "EVIDENCE_FILE", str(ledger))
        monkeypatch.setattr(cli, "export_evidence_ledger",
                            export or (lambda format="jsonl", **kw: export_evidence_ledger(str(ledger), format, **kw)))
        args = type("A", (), {"export": True, "format": "jsonl", "output": str(output)})()
        code = cli.cmd_evidence(args)
        return code, capsys.readouterr()
    return _run


def _assert_refused(code, cap, ledger, before):
    assert code == 2
    assert REFUSAL in cap.err
    assert before, "the log had records before the export"
    assert ledger.read_bytes() == before


def test_export_onto_the_ledger_itself_is_refused(tmp_path, run):
    ledger = _ledger(tmp_path)
    before = ledger.read_bytes()
    code, cap = run(ledger, ledger)
    _assert_refused(code, cap, ledger, before)


@LINKS_SKIP
def test_export_onto_a_symlink_to_the_ledger_is_refused(tmp_path, run):
    ledger = _ledger(tmp_path)
    link = tmp_path / "alias.jsonl"
    try:
        os.symlink(ledger, link)
    except OSError as err:
        pytest.skip(f"symlinks cannot be created here ({err})")
    before = ledger.read_bytes()
    code, cap = run(ledger, link)
    _assert_refused(code, cap, ledger, before)
    assert os.path.islink(link)


@LINKS_SKIP
def test_export_onto_a_hard_link_to_the_ledger_is_refused(tmp_path, run):
    ledger = _ledger(tmp_path)
    hard = tmp_path / "copy.jsonl"
    os.link(ledger, hard)
    before = ledger.read_bytes()
    code, cap = run(ledger, hard)
    _assert_refused(code, cap, ledger, before)


@LINKS_SKIP
def test_export_onto_a_symlink_to_another_file_is_refused_and_that_file_is_kept(tmp_path, run):
    ledger = _ledger(tmp_path)
    decoy = tmp_path / "decoy.txt"
    decoy.write_text("keep me", encoding="utf-8")
    link = tmp_path / "export.jsonl"
    try:
        os.symlink(decoy, link)
    except OSError as err:
        pytest.skip(f"symlinks cannot be created here ({err})")
    before = ledger.read_bytes()
    code, cap = run(ledger, link)
    assert code == 2
    assert "is a link to another file" in cap.err
    assert decoy.read_text(encoding="utf-8") == "keep me"
    assert os.path.islink(link)
    assert ledger.read_bytes() == before


@LINKS_SKIP
def test_export_onto_a_dangling_symlink_is_refused_and_nothing_is_created(tmp_path, run):
    ledger = _ledger(tmp_path)
    target = tmp_path / "not-there.txt"
    link = tmp_path / "export.jsonl"
    try:
        os.symlink(target, link)
    except OSError as err:
        pytest.skip(f"symlinks cannot be created here ({err})")
    code, cap = run(ledger, link)
    assert code == 2
    assert "is a link to another file" in cap.err
    assert not target.exists()


def test_export_onto_an_existing_regular_file_replaces_its_content(tmp_path, run):
    ledger = _ledger(tmp_path)
    out = tmp_path / "export.out"
    out.write_text("x" * 5000, encoding="utf-8")
    code, _cap = run(ledger, out)
    assert code == 0
    lines = out.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 2
    assert out.stat().st_size < 5000


def test_export_to_a_normal_different_path_still_works(tmp_path, run):
    ledger = _ledger(tmp_path)
    before = ledger.read_bytes()
    out = tmp_path / "export.out"
    code, cap = run(ledger, out)
    assert code == 0
    assert "Exported 2 records" in cap.out
    lines = [line for line in out.read_text(encoding="utf-8").split("\n") if line]
    assert len(lines) == 2
    assert ledger.read_bytes() == before


def test_a_link_planted_after_the_checks_is_replaced_not_followed(tmp_path, run, monkeypatch):
    """Check-to-write race: the path is a regular file when checked, a symlink to another file when the export is
    written. The export goes to a temporary file and replaces the path, so the link target is never opened."""
    ledger = _ledger(tmp_path)
    decoy = tmp_path / "decoy.txt"
    decoy.write_text("keep me", encoding="utf-8")
    out = tmp_path / "export.jsonl"
    out.write_text("old", encoding="utf-8")
    real_mkstemp = cli.tempfile.mkstemp

    def swap_after_checks(*args, **kwargs):
        # Runs after every check and before the replace: the path becomes a symlink to the decoy.
        made = real_mkstemp(*args, **kwargs)
        os.unlink(out)
        try:
            os.symlink(decoy, out)
        except OSError as err:
            pytest.skip(f"symlinks cannot be created here ({err})")
        return made

    monkeypatch.setattr(cli.tempfile, "mkstemp", swap_after_checks)
    code, _cap = run(ledger, out)
    assert code == 0
    assert decoy.read_text(encoding="utf-8") == "keep me"
    assert not os.path.islink(out)
    assert len(out.read_text(encoding="utf-8").splitlines()) == 2
    assert [p.name for p in tmp_path.iterdir() if p.name.endswith(".tmp")] == []


def test_a_failed_replace_leaves_the_path_as_it_was_and_no_temp_file(tmp_path, run, monkeypatch):
    ledger = _ledger(tmp_path)
    out = tmp_path / "export.jsonl"
    out.write_text("old", encoding="utf-8")

    def boom(src, dst):
        raise OSError(errno.EACCES, "denied")

    monkeypatch.setattr(cli.os, "replace", boom)
    code, cap = run(ledger, out)
    assert code == 1
    assert "the export was not saved" in cap.err
    assert out.read_text(encoding="utf-8") == "old"
    assert [p.name for p in tmp_path.iterdir() if p.name.endswith(".tmp")] == []
