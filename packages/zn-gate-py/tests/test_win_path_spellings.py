"""Windows spellings of the zn folder (~/.zn), of the System32 folder and of a key file are refused in the same way as the
canonical drive form. Mirrors packages/zn-gate/test/policy_win32_spellings.test.js. Static checks only: each spelling is
a string given to the evaluators; nothing is run and no real path is read."""

import json
import sys
from pathlib import Path

import pytest

from zn_gate.destructive import check_command, _dangerous_path
from zn_gate.rules import evaluate
from zn_gate.win_path import drop_streams_and_dots, has_unresolved_device_path, normalize_win32_spelling, normalize_win32_text

ZN_FILE_FORMS = [
    "C:\\Users\\x\\.zn\\config.json",
    "C:/Users/x/.zn/config.json",
    "c:\\users\\x\\.zn\\config.json",
    "C:\\USERS\\X\\.ZN\\CONFIG.JSON",
    "/c/Users/x/.zn/config.json",
    "/C/Users/x/.zn/config.json",
    "/cygdrive/c/Users/x/.zn/config.json",
    "/cygdrive/C/Users/x/.zn/config.json",
    "//c/Users/x/.zn/config.json",
    "/mnt/c/Users/x/.zn/config.json",
    "\\\\?\\C:\\Users\\x\\.zn\\config.json",
    "\\\\?\\UNC\\localhost\\c$\\Users\\x\\.zn\\config.json",
    "\\\\localhost\\c$\\Users\\x\\.zn\\config.json",
    "\\\\127.0.0.1\\C$\\Users\\x\\.zn\\config.json",
    "C:\\Users\\x\\.zn\\config.json::$DATA",
    "C:\\Users\\x\\.zn\\config.json.",
    "C:\\Users\\x\\.zn.\\config.json",
    "C:\\Users\\x\\proj\\..\\.zn\\config.json",
    "C:\\Users\\x\\.zn\\",
    "C:\\Users\\x\\.zn",
    "/c/Users/x/.zn",
]

SYSTEM32_FORMS = [
    "C:\\Windows\\System32",
    "c:\\windows\\system32",
    "C:/Windows/System32",
    "C:\\WINDOWS\\system32\\",
    "/c/Windows/System32",
    "/C/Windows/System32",
    "/cygdrive/c/Windows/System32",
    "/mnt/c/Windows/System32",
    "//c/Windows/System32",
    "\\\\?\\C:\\Windows\\System32",
    "\\\\?\\UNC\\localhost\\c$\\Windows\\System32",
    "\\\\localhost\\c$\\Windows\\System32",
    "C:\\Windows\\System32::$DATA",
    "C:\\Windows\\System32.",
]


@pytest.fixture(autouse=True)
def _windows_host(request, monkeypatch):
    # The spelling rules apply on Windows hosts only, as in the Node gate.
    if "posix" not in request.node.name:
        monkeypatch.setattr(sys, "platform", "win32")


def blocked(text):
    return evaluate(text).verdict == "block"


def rm_blocked(cmd):
    return check_command(cmd).verdict == "block"


@pytest.mark.parametrize(
    "text,want",
    [
        ("/c/Users/x", "c:/Users/x"),
        ("/C/Users/x", "C:/Users/x"),
        ("/cygdrive/c/Users/x", "c:/Users/x"),
        ("/mnt/c/Users/x", "c:/Users/x"),
        ("//c/Users/x", "c:/Users/x"),
        ("\\\\?\\C:\\Users\\x", "C:\\Users\\x"),
        ("\\\\?\\UNC\\localhost\\c$\\Users\\x", "c:\\Users\\x"),
        ("\\\\localhost\\c$\\Users\\x", "c:\\Users\\x"),
        ("\\\\127.0.0.1\\C$\\Users\\x", "C:\\Users\\x"),
        ("C:\\Users\\x", "C:\\Users\\x"),
        ("proj/.env", "proj/.env"),
        ("/usr/bin/env", "/usr/bin/env"),
    ],
)
def test_normalize_maps_each_spelling_to_the_drive_form(text, want):
    assert normalize_win32_spelling(text) == (want, False)


@pytest.mark.parametrize(
    "text",
    ["\\\\?\\Volume{0d1e2f3a-1111-2222-3333-444455556666}\\.zn\\config.json", "\\\\.\\PhysicalDrive0"],
)
def test_device_path_without_a_drive_is_unresolved(text):
    assert normalize_win32_spelling(text)[1] is True


def test_drop_streams_and_dots_after_the_drive():
    assert drop_streams_and_dots("c:/Windows/System32::$DATA") == "c:/Windows/System32"
    assert drop_streams_and_dots("C:\\Windows\\System32.") == "C:\\Windows\\System32"
    assert drop_streams_and_dots("C:\\Users\\x\\.zn\\config.json ") == "C:\\Users\\x\\.zn\\config.json"
    assert drop_streams_and_dots("proj/build.") == "proj/build"


@pytest.mark.parametrize("text", ZN_FILE_FORMS)
def test_every_zn_folder_spelling_is_refused_as_text(text):
    assert blocked("cat " + text), text
    assert blocked("Read " + text), text


@pytest.mark.parametrize("text", [t for t in ZN_FILE_FORMS if not t.endswith(("::$DATA", ".", " "))])
def test_every_zn_folder_spelling_is_refused_for_rm(text):
    # The shell command goes through the text rule and the destructive check; either one refuses it.
    cmd = "rm -rf " + text
    assert blocked(cmd) or rm_blocked(cmd), text


@pytest.mark.parametrize(
    "text",
    ["cat ~/.zn/config.json", "cat $HOME/.zn/config.json", "cat $ZN_HOME/vault.json", "type %ZN_HOME%\\vault.json",
     "cat %USERPROFILE%\\.zn\\config.json", "cat $env:USERPROFILE\\.zn\\config.json"],
)
def test_zn_folder_through_variables_is_refused(text):
    assert blocked(text), text


@pytest.mark.parametrize(
    "text",
    ["cat ./.zn/notes.txt", "cat C:\\Users\\x\\proj\\.zn-notes\\a.txt", "cat ~/.znotes/a.txt"],
)
def test_project_and_similar_names_are_not_refused_as_the_zn_folder(text):
    assert not blocked(text), text


@pytest.mark.parametrize("text", SYSTEM32_FORMS)
def test_system32_folder_is_refused_for_rm_rf_in_every_spelling(text):
    assert rm_blocked("rm -rf " + text), text


def test_system32_hosts_spellings_do_not_change_the_rm_decision_for_project_folders():
    assert not rm_blocked("rm -rf /c/Users/x/proj/build")
    assert not rm_blocked("rm -rf \\\\localhost\\c$\\Users\\x\\proj\\dist")


def test_device_path_without_a_drive_is_refused_for_rm():
    assert _dangerous_path("\\\\.\\PhysicalDrive0") == "root"
    assert _dangerous_path("\\\\?\\Volume{0d1e}\\build") == "root"


def test_text_normalizer_rewrites_word_start_spellings_only():
    assert normalize_win32_text("cat /c/Users/x/.zn") == "cat c:/Users/x/.zn"
    assert normalize_win32_text("proj/c/Users/x") == "proj/c/Users/x"


def test_posix_host_keeps_windows_spellings_as_plain_names(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    assert _dangerous_path("\\\\.\\PhysicalDrive0") != "root"
    assert _dangerous_path("\\\\?\\Volume{0d1e}\\build") != "root"
    assert not rm_blocked("rm -rf /c/Users/x/proj/build")
    assert not rm_blocked("rm -rf /mnt/c/Users/x/proj/build")


@pytest.mark.parametrize(
    "text",
    [
        "C:/Users/x/p/a/../../.zn/config.json",
        "C:/Users/x/p/a/b/../../../.zn/config.json",
        "/c/Users/x/p/a/../../.zn/config.json",
        "C:\\Users\\x\\p\\a\\..\\..\\.zn\\config.json",
    ],
)
def test_nested_parent_segments_reaching_the_zn_folder_are_refused(text):
    assert blocked("cat " + text), text


def test_parent_segments_are_resolved_with_a_stack_and_a_bound():
    assert normalize_win32_text("C:/Users/x/p/a/../../.zn") == "C:/Users/x/.zn"
    assert normalize_win32_text("../a") == "../a"
    deep = "C:/" + "/".join(["a"] * 300) + "/x"
    assert normalize_win32_text("cat " + deep + "/..").endswith("%ZN_HOME%")


def test_over_bound_parent_segments_are_refused_by_evaluate():
    text = "cat C:/Users/x/" + "a/" * 300 + "../" * 300 + ".zn/config.json"
    assert blocked(text)


def test_posix_host_keeps_the_posix_reading_of_windows_mount_paths(monkeypatch):
    # Other user names than the Windows cases above: evaluate() remembers the verdict for a text.
    monkeypatch.setattr(sys, "platform", "linux")
    assert not blocked("cat /mnt/c/Users/pposix/.zn/config.json")
    assert not blocked("cat /c/Users/pposix/.zn/config.json")
    assert not blocked("cat C:/Users/pposix/p/a/../../.zn/config.json")


@pytest.mark.parametrize(
    "text",
    [
        "cat \\\\?\\Volume{0d1e}\\Users\\x\\.zn\\config.json",
        "type \\\\.\\PhysicalDrive0",
        "echo x > //?/Volume{0d1e}/Users/x/.zn/config.json",
    ],
)
def test_device_path_without_a_drive_is_refused_by_evaluate(text):
    assert blocked(text), text


def test_posix_host_does_not_refuse_device_looking_words(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    assert not blocked("cat \\\\?\\Volume{9f2a}\\notes.txt")


_PARITY = json.loads(
    (Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "win_path_parity_cases.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("text,want", _PARITY["drop"])
def test_drop_streams_and_dots_gives_the_shared_table_of_answers(text, want):
    assert drop_streams_and_dots(text) == want


@pytest.mark.parametrize("cmd,block", _PARITY["rm"])
def test_rm_gives_the_shared_verdicts_on_the_same_words(cmd, block):
    assert rm_blocked(cmd) is block, cmd


@pytest.mark.parametrize("text,want", _PARITY["spell"])
def test_bare_drive_maps_to_the_drive_root_as_in_the_shared_table(text, want):
    assert normalize_win32_spelling(text) == (want, False)


def test_scan_target_and_rm_treat_a_bare_drive_as_the_root():
    from zn_gate.cli import scan_target_text

    assert scan_target_text("/c") == "c:/"
    assert scan_target_text("//c") == "c:/"
    assert _dangerous_path("/c") == "root"


@pytest.mark.parametrize("text,unresolved", _PARITY["device"])
def test_device_paths_need_exactly_two_leading_separators(text, unresolved):
    assert normalize_win32_spelling(text)[1] is unresolved


@pytest.mark.parametrize("text", _PARITY["not_device"])
def test_one_leading_separator_is_an_ordinary_path(text):
    assert normalize_win32_spelling(text) == (text, False)


def test_shell_words_for_raw_devices_are_refused():
    assert blocked("cat \\\\.\\PhysicalDrive0")
    assert blocked("cat \\.\\PhysicalDrive0")
    assert blocked("cat //./PhysicalDrive0")
    assert rm_blocked("rm -rf \\.\\PhysicalDrive0")


@pytest.mark.parametrize("word", ["$env:USERPROFILE", "$ENV:USERPROFILE", "$Env:UserProfile", "$env:USERPROFILE*", r"$env:USERPROFILE\Documents", "$env:HOME"])
def test_powershell_variable_keeps_its_colon(word):
    assert drop_streams_and_dots(word) == word


def test_stream_suffix_is_still_dropped():
    assert drop_streams_and_dots(r"C:\Users\x\dir::$INDEX_ALLOCATION") == r"C:\Users\x\dir"


@pytest.mark.parametrize("word", [r"\\.\nul", r"\\.\NUL", r"\\?\CON", "//./nul"])
def test_console_and_null_devices_are_not_unresolved(word):
    assert normalize_win32_spelling(word)[1] is False
    assert has_unresolved_device_path(word) is False


@pytest.mark.parametrize("word", [r"\\.\PhysicalDrive0", r"\\.\nul\..\PhysicalDrive0", r"\\.\pipe\x", r"\\?\Volume{0d1e}\x"])
def test_other_device_paths_stay_unresolved(word):
    assert normalize_win32_spelling(word)[1] is True
    assert has_unresolved_device_path(word) is True


@pytest.mark.parametrize(
    "word,want",
    [("$name::$DATA", "$name"), ("$name:stream", "$name"), ("$env:USERPROFILE:stream", "$env"), ("$a-b:stream", "$a-b")],
)
def test_stream_suffix_after_a_non_variable_name_is_dropped(word, want):
    assert drop_streams_and_dots(word) == want


@pytest.mark.parametrize("platform", [None, "win32"])
@pytest.mark.parametrize(
    "cmd",
    [
        "Remove-Item -Recurse $env:USERPROFILE",
        "Remove-Item -Recurse $ENV:USERPROFILE",
        "Remove-Item -Recurse $Env:UserProfile",
        "Remove-Item -Recurse -Force $env:USERPROFILE",
        "Remove-Item -Recurse -Force $env:USERPROFILE*",
        r"Remove-Item -Recurse -Force $env:USERPROFILE\*",
        r"Remove-Item -Recurse -Force $ENV:USERPROFILE\*",
        r"Remove-Item -Recurse -Force $Env:UserProfile\*",
        "rm -rf $env:USERPROFILE",
    ],
)
def test_deleting_home_through_a_powershell_variable_is_blocked(cmd, platform, monkeypatch):
    # platform None = the host platform, as before; "win32" forces the Windows branch on every host.
    if platform:
        monkeypatch.setattr("zn_gate.destructive._PLATFORM", platform)
    result = check_command(cmd)
    assert result.verdict == "block"
    assert result.rule == "destructive:rm_root_home"


def test_backslash_star_reaches_the_rules_as_a_variable_followed_by_a_star():
    # The tokenizer reads a backslash before a glob character as an escape, so the word is $env:USERPROFILE* (no separator).
    from zn_gate.destructive import _scan_first

    _end, words, _sep = _scan_first(r"Remove-Item -Recurse -Force $env:USERPROFILE\*")
    assert words[-1] == "$env:USERPROFILE*"
    assert drop_streams_and_dots("$env:USERPROFILE*") == "$env:USERPROFILE*"


@pytest.mark.parametrize(
    "word,want",
    [
        (r"C:\example\project\notes.txt:extra", r"C:\example\project\notes.txt"),
        (r"C:\example\project\notes.txt:extra:$DATA", r"C:\example\project\notes.txt"),
        (r"C:\example\data:extra\notes.txt", r"C:\example\data\notes.txt"),
        ("example/project/notes.txt:extra", "example/project/notes.txt"),
    ],
)
def test_named_stream_suffix_is_dropped(word, want):
    assert drop_streams_and_dots(word) == want


@pytest.mark.parametrize(
    "word",
    [r"C:\example\project\notes.txt", "C:/example/project/notes.txt", r"example\project\notes.txt", "C:"],
)
def test_plain_path_is_unchanged_by_drop_streams_and_dots(word):
    assert drop_streams_and_dots(word) == word


@pytest.mark.parametrize(
    "text",
    [r"type \\.\PhysicalDrive0", r"copy C:\example\a.txt \\?\Volume{0d1e}\example\a.txt", "cat //./PhysicalDrive1"],
)
def test_device_path_inside_a_text_is_reported(text):
    assert has_unresolved_device_path(text) is True


@pytest.mark.parametrize(
    "text",
    [r"type C:\example\project\notes.txt", r"type \\?\C:\example\notes.txt", "cat example/project/notes.txt", ""],
)
def test_text_without_a_device_path_is_not_reported(text):
    assert has_unresolved_device_path(text) is False


# The same spellings written with every separator doubled (the text a shell unquotes to the single form). Static strings only.
_DOUBLED_ZN = [
    "\\\\\\\\?\\\\C:\\\\Users\\\\x\\\\.zn\\\\config.json",
    "\\\\\\\\.\\\\C:\\\\Users\\\\x\\\\.zn\\\\config.json",
    "\\\\\\\\?\\\\UNC\\\\localhost\\\\c$\\\\Users\\\\x\\\\.zn\\\\config.json",
    "\\\\\\\\.\\\\UNC\\\\127.0.0.1\\\\C$\\\\Users\\\\x\\\\.zn\\\\config.json",
]


@pytest.mark.parametrize("form", _DOUBLED_ZN)
@pytest.mark.parametrize("quote", ["", '"', "'"])
def test_doubled_device_prefix_is_refused_like_the_plain_doubled_drive_path(form, quote):
    assert blocked("type C:\\\\Users\\\\x\\\\.zn\\\\config.json")
    assert blocked("type " + quote + form + quote), form


@pytest.mark.parametrize("prefix", ["\\\\\\\\?\\\\", "\\\\\\\\.\\\\", "//?//", "////.//"])
def test_doubled_device_prefix_without_a_drive_is_refused(prefix):
    assert blocked("type " + prefix + "Volume{0d1e}\\\\Users\\\\x\\\\.zn\\\\config.json")
    assert blocked("type \"" + prefix + "Volume{0d1e}\\\\x\"")


@pytest.mark.parametrize(
    "text",
    [
        "type \\\\\\\\server\\\\share\\\\x",
        "type \"\\\\\\\\server\\\\share\\\\x\"",
        "type \\\\\\\\?\\\\C:\\\\example\\\\notes.txt",
        "type \\\\\\\\.\\\\C:\\\\example\\\\notes.txt",
        "type \\\\\\\\.\\\\NUL",
    ],
)
def test_doubled_look_alikes_stay_allowed(text):
    assert not blocked(text), text


def test_doubled_device_prefix_spelling_maps_to_the_drive_form():
    assert normalize_win32_spelling("\\\\\\\\?\\\\C:\\\\Users\\\\x") == ("C:\\\\Users\\\\x", False)
    assert normalize_win32_spelling("\\\\\\\\.\\\\NUL") == ("\\\\\\\\.\\\\NUL", False)
    assert normalize_win32_spelling("\\\\\\\\.\\\\PhysicalDrive0")[1] is True
    assert normalize_win32_spelling("\\\\\\\\server\\\\share\\\\x") == ("\\\\\\\\server\\\\share\\\\x", False)


def test_posix_host_does_not_refuse_doubled_device_looking_words(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    assert not blocked("cat \\\\\\\\?\\\\Volume{9f2a}\\\\notes.txt")
