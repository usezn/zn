"""Edge cases of the Windows path helpers in zn_gate.win_path: empty strings, lowercase drive letters, mixed and
trailing separators, and UNC forms that do or do not name a local drive. Static checks only: each path is a string
given to the helpers; nothing is run and no real path is read."""

import pytest

from zn_gate.win_path import (
    drop_streams_and_dots,
    has_unresolved_device_path,
    normalize_win32_spelling,
    normalize_win32_text,
)


def test_empty_string_is_returned_unchanged_by_every_helper():
    assert normalize_win32_spelling("") == ("", False)
    assert drop_streams_and_dots("") == ""
    assert normalize_win32_text("") == ""
    assert has_unresolved_device_path("") is False


@pytest.mark.parametrize(
    "spelling, expected",
    [
        # Lowercase drive prefixes keep their case.
        ("/c/Users/x", "c:/Users/x"),
        ("/C/Users/x", "C:/Users/x"),
        ("/mnt/d/data", "d:/data"),
        ("/cygdrive/e/data", "e:/data"),
        ("\\\\?\\c:\\Users\\x", "c:\\Users\\x"),
        ("\\\\.\\d:\\data", "d:\\data"),
        ("\\\\localhost\\c$\\Users", "c:\\Users"),
        # Mixed slashes.
        ("\\c\\Users/x", "c:\\Users/x"),
        ("\\/c/Users\\x", "c:/Users\\x"),
        ("/cygdrive/d\\data/x", "d:\\data/x"),
        ("//?/C:/Users\\x", "C:/Users\\x"),
        ("\\\\?\\UNC/localhost\\d$/data", "d:/data"),
        ("//LOCALHOST/C$\\data", "C:\\data"),
        ("\\\\127.0.0.1/c$/data", "c:/data"),
        # Trailing separators are kept after the drive.
        ("/c/", "c:/"),
        ("//c/Users/x\\", "c:/Users/x\\"),
        ("/mnt/C/x/", "C:/x/"),
        ("\\\\?\\c:\\x/", "c:\\x/"),
        ("\\\\.\\d:\\", "d:\\"),
        ("\\\\localhost\\c$\\", "c:\\"),
        ("\\\\?\\UNC\\localhost\\d$\\x\\", "d:\\x\\"),
    ],
)
def test_spelling_maps_to_drive_form(spelling, expected):
    assert normalize_win32_spelling(spelling) == (expected, False)


@pytest.mark.parametrize(
    "spelling, expected",
    [
        ("/c", "c:/"),
        ("//c", "c:/"),
        ("\\\\?\\c:", "c:/"),
        ("\\\\localhost\\c$", "c:/"),
        ("\\\\?\\UNC\\localhost\\c$", "c:/"),
    ],
)
def test_bare_drive_names_the_drive_root(spelling, expected):
    assert normalize_win32_spelling(spelling) == (expected, False)


@pytest.mark.parametrize(
    "spelling",
    [
        "c:\\Users\\x",
        "c:/Users/x/",
        "C:",
        "relative\\path/",
        "/cc/x",
        "/usr/local/bin",
        # A UNC path to another host or a share that is not a drive is not a local drive.
        "\\\\server.example.test\\share\\x",
        "//server.example.test/share/x",
        "\\\\localhost\\cd$\\x",
        "\\\\localhost\\share\\x",
    ],
)
def test_other_paths_are_left_unchanged(spelling):
    assert normalize_win32_spelling(spelling) == (spelling, False)


@pytest.mark.parametrize(
    "spelling",
    [
        "\\\\?\\UNC\\server.example.test\\share\\x",
        "//?/UNC/server.example.test/share/",
        "\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\",
        "\\\\.\\physicaldrive0",
    ],
)
def test_device_path_without_drive_is_unresolved(spelling):
    assert normalize_win32_spelling(spelling) == (spelling, True)


@pytest.mark.parametrize("spelling", ["\\\\.\\nul", "//./NUL", "\\\\?\\con"])
def test_plain_device_is_not_unresolved(spelling):
    assert normalize_win32_spelling(spelling) == (spelling, False)


@pytest.mark.parametrize(
    "path, expected",
    [
        ("C:\\x\\", "C:\\x\\"),
        ("c:/x/", "c:/x/"),
        ("c:\\", "c:\\"),
        ("C:", "C:"),
        ("c:\\x. \\y", "c:\\x\\y"),
        ("c:/Users\\x.zn./", "c:/Users\\x.zn/"),
        ("a\\b/c:stream", "a\\b/c"),
        ("c:\\x::$DATA", "c:\\x"),
        ("..\\", "..\\"),
    ],
)
def test_drop_streams_and_dots_keeps_drive_and_separators(path, expected):
    assert drop_streams_and_dots(path) == expected


@pytest.mark.parametrize(
    "text, expected",
    [
        ("cat /c/x\\y", "cat c:/x\\y"),
        ("ls //c/Users/x/", "ls c:/Users/x/"),
        ("cat /mnt/D/x", "cat D:/x"),
        ("type \\\\?\\c:\\x\\", "type c:\\x\\"),
        ("cd \\\\localhost\\c$\\x", "cd c:\\x"),
        ("dir c:\\\\x//y", "dir c:\\x/y"),
        ("dir c:\\x\\.\\y", "dir c:\\x\\y"),
        # A bare drive with no separator after it is not rewritten inside a text.
        ("ls /c", "ls /c"),
    ],
)
def test_text_spellings_with_mixed_and_trailing_separators(text, expected):
    assert normalize_win32_text(text) == expected


def test_unresolved_device_path_in_text():
    assert has_unresolved_device_path("cat \\\\?\\c:\\x") is False
    assert has_unresolved_device_path("cat \\\\.\\PhysicalDrive0") is True
    assert has_unresolved_device_path("cat \\\\?\\UNC\\server.example.test\\share\\x") is True
    assert has_unresolved_device_path("cat \\\\server.example.test\\share\\x") is False
