"""pack_target_problem called directly: the result for a missing target, an unreadable
target and a valid (empty) one. Only folders under tmp_path; no network."""
import errno

from zn_gate import evidence_pack as ep
from zn_gate.evidence_pack import pack_target_problem


def test_missing_target_has_no_problem(tmp_path):
    target = tmp_path / "new-pack"
    assert pack_target_problem(str(target)) is None
    assert not target.exists()


def test_missing_target_under_missing_parent_has_no_problem(tmp_path):
    assert pack_target_problem(str(tmp_path / "absent" / "new-pack")) is None


def test_empty_folder_is_a_valid_target(tmp_path):
    target = tmp_path / "empty"
    target.mkdir()
    assert pack_target_problem(str(target)) is None


def test_folder_that_cannot_be_listed_names_the_error_code(tmp_path, monkeypatch):
    target = tmp_path / "locked"
    target.mkdir()

    def denied(path):
        raise PermissionError(errno.EACCES, "Permission denied")

    monkeypatch.setattr(ep.os, "listdir", denied)
    assert pack_target_problem(str(target)) == f"zn-gate: cannot use {target}: EACCES."


def test_target_that_cannot_be_inspected_names_the_error_code(tmp_path, monkeypatch):
    target = tmp_path / "unreachable"

    def denied(path):
        raise PermissionError(errno.EACCES, "Permission denied")

    monkeypatch.setattr(ep.os, "lstat", denied)
    assert pack_target_problem(str(target)) == f"zn-gate: cannot use {target}: EACCES."


def test_unknown_error_number_falls_back_to_the_message(tmp_path, monkeypatch):
    target = tmp_path / "odd"
    target.mkdir()

    def odd(path):
        raise OSError(None, "odd failure")

    monkeypatch.setattr(ep.os, "listdir", odd)
    assert pack_target_problem(str(target)) == f"zn-gate: cannot use {target}: odd failure."


def test_problem_text_is_one_line(tmp_path, monkeypatch):
    target = tmp_path / "locked"
    target.mkdir()

    def denied(path):
        raise PermissionError(errno.EACCES, "Permission denied")

    monkeypatch.setattr(ep.os, "listdir", denied)
    problem = pack_target_problem(str(target))
    assert problem is not None and "\n" not in problem
