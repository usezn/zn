"""Evidence ledger file modes: a new ledger is created 0600, an existing ledger that others can read is
restricted to 0600 when it is opened, and a new ledger folder is made 0700. The mode change is skipped on
Windows. Temporary folders and fictitious values only."""

import ast
import inspect
import os
import stat
import textwrap
import types
from unittest import mock

import pytest

from zn_gate import evidence

posix_only = pytest.mark.skipif(os.name != "posix", reason="file modes are POSIX only")


def _mode(path):
    return stat.S_IMODE(os.stat(path).st_mode)


def _log(path):
    evidence.log_evidence({"agent": "mode-test", "payload": "ok", "verdict": "allow"}, file_path=str(path))


@posix_only
def test_a_new_ledger_is_0600_even_with_an_open_umask(tmp_path):
    ledger = tmp_path / "evidence.jsonl"
    old = os.umask(0)
    try:
        with evidence._open_for_append(str(ledger)):
            pass
    finally:
        os.umask(old)
    assert _mode(ledger) == 0o600


@pytest.mark.parametrize("start", [0o644, 0o640, 0o604, 0o666])
@posix_only
def test_an_existing_ledger_others_can_read_is_restricted_on_open(tmp_path, start):
    ledger = tmp_path / "evidence.jsonl"
    ledger.write_bytes(b"")
    os.chmod(ledger, start)
    with evidence._open_for_append(str(ledger)):
        assert _mode(ledger) == 0o600  # restricted before anything is written
    assert ledger.read_bytes() == b""


@posix_only
def test_an_owner_only_ledger_keeps_its_mode(tmp_path):
    ledger = tmp_path / "evidence.jsonl"
    ledger.write_bytes(b"")
    os.chmod(ledger, 0o700)  # owner only, but not 0600: a mode change would show
    with evidence._open_for_append(str(ledger)):
        pass
    assert _mode(ledger) == 0o700


@posix_only
def test_a_new_ledger_folder_is_0700_even_with_an_open_umask(tmp_path):
    ledger = tmp_path / "zn" / "evidence.jsonl"
    old = os.umask(0)
    try:
        _log(ledger)
    finally:
        os.umask(old)
    assert _mode(ledger.parent) == 0o700
    assert _mode(ledger) == 0o600


@posix_only
def test_an_existing_ledger_folder_keeps_its_mode(tmp_path):
    folder = tmp_path / "zn"
    folder.mkdir()
    os.chmod(folder, 0o750)
    _log(folder / "evidence.jsonl")
    assert _mode(folder) == 0o750


def _os_name_reads(func):
    tree = ast.parse(textwrap.dedent(inspect.getsource(func)))
    return [n for n in ast.walk(tree)
            if isinstance(n, ast.Attribute) and n.attr == "name"
            and isinstance(n.value, ast.Name) and n.value.id == "os"]


def test_the_open_reads_os_name_only_to_guard_the_mode_change():
    # The Windows test below swaps the os name for this function alone; that is only sound while the
    # mode change is the one place the function looks at it.
    assert len(_os_name_reads(evidence._open_ledger_fd)) == 1
    assert len(_os_name_reads(evidence._open_for_append)) == 0
    src = inspect.getsource(evidence._open_ledger_fd)
    assert 'if os.name == "posix" and st.st_mode & 0o077:\n            os.fchmod(fd, 0o600)' in src


@posix_only
def test_the_restriction_is_skipped_on_windows(tmp_path):
    ledger = tmp_path / "evidence.jsonl"
    ledger.write_bytes(b"")
    os.chmod(ledger, 0o644)
    # A stand-in for the os module, seen only by the evidence module: the real os module is not changed.
    fake_os = types.SimpleNamespace(**{k: getattr(os, k) for k in dir(os) if not k.startswith("__")})
    fake_os.name = "nt"
    fake_os.fchmod = mock.Mock(side_effect=AssertionError("fchmod must not run on Windows"))
    with mock.patch.object(evidence, "os", fake_os):
        with evidence._open_for_append(str(ledger)):
            pass
    assert os.name == "posix"
    fake_os.fchmod.assert_not_called()
    assert _mode(ledger) == 0o644
