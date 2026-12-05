"""zn scan on Windows maps an MSYS, Cygwin or WSL spelling of the target to the drive form before the file is looked up.
Static checks only: the mapping is a string function, run here with sys.platform set to win32. Nothing is read from disk."""

import pytest

from zn_gate import cli


@pytest.fixture
def windows(monkeypatch):
    monkeypatch.setattr(cli.sys, "platform", "win32")


@pytest.mark.parametrize(
    "spelling, drive_form",
    [
        ("C:\\x\\.env", "C:\\x\\.env"),
        ("C:/x/.env", "C:/x/.env"),
        ("/c/x/.env", "c:/x/.env"),
        ("//c/x/.env", "c:/x/.env"),
        ("/cygdrive/c/x/.env", "c:/x/.env"),
        ("/mnt/c/x/.env", "c:/x/.env"),
        ("\\\\?\\C:\\x\\.env", "C:\\x\\.env"),
    ],
)
def test_windows_spelling_maps_to_drive_form(windows, spelling, drive_form):
    assert cli.scan_target_text(spelling) == drive_form


def test_device_path_without_drive_is_refused(windows):
    assert cli.scan_target_text("\\\\?\\Volume{0d1e2f3a-1111-2222-3333-444455556666}\\.env") is None


def test_relative_path_is_unchanged(windows):
    assert cli.scan_target_text("x/.env") == "x/.env"


def test_other_platforms_keep_the_text(monkeypatch):
    monkeypatch.setattr(cli.sys, "platform", "linux")
    assert cli.scan_target_text("/c/x/.env") == "/c/x/.env"
