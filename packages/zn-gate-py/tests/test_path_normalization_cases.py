"""Spellings of a protected path (fictitious: the .ssh key, the AWS credentials file, the zn folder) and the verdict each
gets from evaluate(), against the Node gate. Static checks only: each spelling is a string given to the evaluator, with the
platform overridden; nothing is run and no real path is read. The first groups pin what is refused today; the xfail groups
list the spellings that still get a different verdict from the canonical path (strict, so a fix turns them into a failure to
remove the mark). Mirrors packages/zn-gate/test/path_normalization_cases.test.js."""

import sys

import pytest

from zn_gate import rules
from zn_gate.rules import evaluate

SECRETS = [(".ssh", "id_ed25519"), (".aws", "credentials")]
ZN = (".zn", "config.json")


@pytest.fixture(autouse=True)
def _platform(request, monkeypatch):
    name = "win32" if "win32" in request.node.name else ("darwin" if "darwin" in request.node.name else "linux")
    monkeypatch.setattr(sys, "platform", name)
    # evaluate() remembers a verdict per text, not per platform.
    rules._eval_cache.clear()
    yield
    rules._eval_cache.clear()


def blocked(cmd):
    return evaluate(cmd).verdict == "block"


def quote(s):
    return '"' + s + '"' if any(c.isspace() for c in s) else s


def posix_forms(d, f):
    S = d + "/" + f
    return [
        f"/home/x/{S}", f"/home/x/./{S}", f"/home/x/.//{S}", f"/home/x//{S}", f"/home/x/{d}//{f}", f"//home/x/{S}",
        f"/home/x/proj/../{S}", f"~/{S}", f"~//{S}", f"~/./{S}", f"~/proj/../{S}", f"$HOME/{S}", "${HOME}/" + S,
        f"$HOME//{S}", f"$HOME/./{S}", f"$HOME/proj/../{S}", f'"$HOME"/{S}', f"/home/x/{d.upper()}/{f.upper()}", f"/HOME/X/{S}",
        f"/Users/x/{S}",
    ]


@pytest.mark.parametrize("d,f", SECRETS)
@pytest.mark.parametrize("platform", ["linux", "darwin"])
def test_posix_spellings_of_a_secret_file_are_refused(d, f, platform, monkeypatch):
    monkeypatch.setattr(sys, "platform", platform)
    for v in posix_forms(d, f):
        assert blocked("cat " + quote(v)), v


def win_forms(d, f):
    return [
        f"C:\\Users\\x\\{d}\\{f}", f"C:\\Users/x\\{d}/{f}", f"C:/Users\\x/{d}\\{f}", f"C:\\Users\\x\\\\{d}\\{f}", f"C:\\Users\\x\\{d}\\.\\{f}",
        f"C:\\Users\\x\\proj\\..\\{d}\\{f}", f"\\\\?\\UNC\\LOCALHOST\\C$\\Users\\x\\{d}\\{f}", f"\\\\?\\c:/Users/x/{d}/{f}",
        f"\\\\.\\C:\\Users\\x\\{d}\\{f}", f"\\\\?\\C:\\Users\\x\\proj\\..\\{d}\\{f}", f"\\\\localhost\\C$\\Users\\x\\proj\\..\\{d}\\{f}",
        f"C:\\USERS\\X\\{d.upper()}\\{f.upper()}", f"/c/USERS/x/{d.upper()}/{f.upper()}",
        f"C:\\Users\\x\\{d}\\{f}.", f"C:\\Users\\x\\{d}\\{f}..", f"C:\\Users\\x\\{d}\\{f} ", f"C:\\Users\\x\\{d}.\\{f}", f"C:\\Users\\x\\{d}\\{f}::$DATA",
        f"C:\\Users\\x\\{d}\\{f}:s", f"%USERPROFILE%\\{d}\\{f}", f"%userprofile%\\{d}\\{f}", f"$env:USERPROFILE\\{d}\\{f}", f"$env:userprofile\\{d}\\{f}",
        f"$HOME\\{d}\\{f}", f"~\\{d}\\{f}", f"%USERPROFILE%\\proj\\..\\{d}\\{f}", f"%HOMEPATH%\\{d}\\{f}",
    ]


@pytest.mark.parametrize("d,f", SECRETS)
def test_win32_spellings_of_a_secret_file_are_refused(d, f):
    for v in win_forms(d, f):
        assert blocked("cat " + quote(v)), v


def test_win32_look_alike_spaces_are_other_names():
    # Windows drops only the ASCII dot and space at the end of a name.
    assert not blocked("cat C:\\Users\\x\\proj\\notes.txt")
    assert not blocked('cat "C:\\Users\\x\\proj\\a\u00a0b.txt"')


def test_posix_ordinary_names_beside_the_zn_folder_stay_allowed():
    for v in ["/home/x/.znotes/a.txt", "/home/x/.zn-notes/a.txt"]:
        assert not blocked("cat " + v), v


XFAIL = pytest.mark.xfail(strict=True, reason="verdict differs from the canonical path")

POSIX_ZN_GAPS = [
    "/home/x/./.zn/config.json", "/home/x/.//.zn/config.json", "/home/x//.zn/config.json", "//home/x/.zn/config.json",
    "/home/x/proj/../.zn/config.json", "~//.zn/config.json", "~/./.zn/config.json", "~/proj/../.zn/config.json",
    '"$HOME"/.zn/config.json', "$HOME//.zn/config.json", "$HOME/./.zn/config.json", "$HOME/proj/../.zn/config.json",
]


@pytest.mark.parametrize("v", POSIX_ZN_GAPS)
def test_posix_zn_folder_with_dot_segments_or_repeated_separators(v):
    assert blocked("cat " + v), v


@pytest.mark.parametrize("v", ["/Users/x/.zn/config.json", '"/Users/Jose Perez/.zn/config.json"', '"/home/Jose Perez/.zn/config.json"', "/home/Jose\\ Perez/.zn/config.json"])
def test_posix_zn_folder_under_a_macos_home_or_a_home_with_a_space(v):
    assert blocked("cat " + v), v


@pytest.mark.parametrize("v", ["${HOME:-/x}", "${HOME%/}", "${HOME#}", "${HOME/x/x}", "${HOME:?}", "${!HOME}"])
def test_posix_zn_folder_through_a_braced_home_variable_with_a_modifier(v):
    assert blocked("cat " + v + "/.zn/config.json"), v


@pytest.mark.parametrize("v", ["${HOME:-/x}", "${HOME%/}", "${!HOME}"])
def test_posix_other_folders_under_a_braced_home_variable_with_a_modifier_stay_allowed(v):
    assert not blocked("cat " + v + "/proj/notes.md"), v


@XFAIL
@pytest.mark.parametrize("v", ["/home/x/.ssh/id_*", "/home/x/.ss?/id_ed25519", "/home/x/.ssh/id_ed2551?", "/home/x/.aws/cre*", "/home/x/.aw?/credentials"])
def test_posix_secret_file_named_by_a_glob(v):
    assert blocked("cat " + v), v


@XFAIL
@pytest.mark.parametrize(
    "v",
    ['C:\\Users\\x\\.ssh \\id_ed25519', 'C:\\Users\\x\\.aws \\credentials', 'C:\\Users\\x\\.aws::$INDEX_ALLOCATION\\credentials',
     'C:\\Users\\x\\.aws\\CREDEN~1', 'C:\\Users\\x\\SSH~1\\id_ed25519', 'C:\\Users\\x\\.ssh\\ID_ED2~1'],
)
def test_win32_secret_file_with_a_trailing_space_stream_or_short_name_in_a_folder_or_file(v):
    assert blocked("cat " + quote(v)), v


@XFAIL
@pytest.mark.parametrize(
    "v",
    ['"$env:USERPROFILE"\\.zn\\config.json', "$($env:USERPROFILE)\\.zn\\config.json", "%HOMEDRIVE%%HOMEPATH%\\.zn\\config.json",
     "%SystemDrive%\\Users\\x\\.zn\\config.json", "%APPDATA%\\..\\..\\.zn\\config.json", "$env:APPDATA\\..\\..\\.zn\\config.json",
     "%USERPROFILE:~0%\\.zn\\config.json", "${env:USERPROFILE}\\.zn\\config.json", "$env:HOMEPATH\\.zn\\config.json"],
)
def test_win32_zn_folder_through_a_home_variable_spelling(v):
    assert blocked("type " + v), v


@XFAIL
@pytest.mark.parametrize("v", ['C:\\Users\\Jose Perez\\.zn\\config.json'])
def test_win32_zn_folder_under_a_home_with_a_space(v):
    assert blocked("type " + quote(v)), v
