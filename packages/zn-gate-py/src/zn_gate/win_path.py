"""Windows spellings of a drive path, mapped to the drive form before a rule classifies them.

Git Bash (/c/...), Cygwin (/cygdrive/c/...), WSL (/mnt/c/...), a doubled slash (//c/...), the extended-length and
device prefixes (\\\\?\\C:\\..., \\\\.\\C:\\...) and the UNC administrative share (\\\\localhost\\c$\\...) name the same
place as C:\\... . The Node gate maps them the same way in lib/win-path.js; keep the two in step.
"""

from __future__ import annotations

import re
from typing import List, Tuple

# A device path starts with two separators. One separator is read as a device before `?` (a shell that unquotes
# \\?\C:\x leaves \?\C:\x) and before `.` followed by a device name; `/./src` and `\.\x` are ordinary paths.
_DEV_NAMES = r"(?:(?:PhysicalDrive|Harddisk|CdRom|Tape|COM|LPT)\d+|Volume\{|(?:GLOBALROOT|pipe|mailslot|CON|PRN|AUX|NUL)(?=[\\/]|$))"
_DEV_PREFIX = r"(?:[\\/]{1,2}\?|[\\/]{2}\.|[\\/]{1,2}\.(?=[\\/]" + _DEV_NAMES + r"))[\\/]"
_DEVICE_RE = re.compile("^" + _DEV_PREFIX, re.IGNORECASE)
_DEVICE_DRIVE_RE = re.compile(
    r"^(?:[\\/]{1,2}\?|[\\/]{2}\.)[\\/](?:UNC[\\/](?:localhost|127\.0\.0\.1)[\\/]([A-Za-z])\$|([A-Za-z]:))(?=[\\/]|$)",
    re.IGNORECASE,
)
_PS_VARIABLE_RE = re.compile(r"^\$(?:env:)?[A-Za-z_][A-Za-z0-9_]*[*?]*\Z", re.IGNORECASE)
_PLAIN_DEVICE_RE = re.compile(r"^[\\/]{2}[?.][\\/](?:CON|PRN|AUX|NUL)\Z", re.IGNORECASE)
_ADMIN_SHARE_RE = re.compile(r"^[\\/]{1,2}(?:localhost|127\.0\.0\.1)[\\/]([A-Za-z])\$(?=[\\/]|$)", re.IGNORECASE)
_DOUBLE_LETTER_RE = re.compile(r"^[\\/]{2}([A-Za-z])(?=[\\/]|$)")
_MOUNT_RE = re.compile(r"^[\\/](?:cygdrive|mnt)[\\/]([A-Za-z])(?=[\\/]|$)", re.IGNORECASE)
_MSYS_RE = re.compile(r"^[\\/]([A-Za-z])(?=[\\/]|$)")


def normalize_win32_spelling(text: str) -> Tuple[str, bool]:
    """Map one spelling to `X:` plus the rest. unresolved is True for a device or volume path that names no drive
    (\\\\?\\Volume{...}\\, \\\\.\\PhysicalDrive0): what it names cannot be read from the text, so the caller refuses it."""
    if not text:
        return text, False
    if _DEVICE_RE.match(text):
        m = _DEVICE_DRIVE_RE.match(text)
        if not m:
            # The console and null devices (\\.\NUL) hold no data and name no volume: not a path to refuse.
            return text, _PLAIN_DEVICE_RE.match(text) is None
        letter = (m.group(1) + ":") if m.group(1) else m.group(2)
        return letter + (text[m.end():] or "/"), False
    for pattern in (_ADMIN_SHARE_RE, _DOUBLE_LETTER_RE, _MOUNT_RE, _MSYS_RE):
        m = pattern.match(text)
        if m:
            # A bare drive (/c, //c, \\localhost\c$) names the drive root, not the current folder of that drive.
            return m.group(1) + ":" + (text[m.end():] or "/"), False
    return text, False


_DRIVE_RE = re.compile(r"^[A-Za-z]:")


def drop_streams_and_dots(text: str) -> str:
    """Every segment loses its stream suffix (`dir::$INDEX_ALLOCATION`) and the trailing dots and spaces Windows drops
    from a name, whether or not the path starts with a drive. A name made only of dots is kept. Same as the Node gate."""
    parts = re.split(r"([\\/]+)", text)
    out = []
    for i, seg in enumerate(parts):
        if i % 2 == 1 or re.fullmatch(r"[A-Za-z]:", seg):
            out.append(seg)
            continue
        if i == 0 and _DRIVE_RE.match(seg):
            s = seg[:2] + re.sub(r":.*$", "", seg[2:])
        elif i == 0 and _PS_VARIABLE_RE.match(seg):
            # A variable expression ($env:USERPROFILE), not a file name: its colon is not a stream separator.
            s = seg
        else:
            s = re.sub(r":.*$", "", seg)
        if re.fullmatch(r"\.*", s):
            out.append(s)
        else:
            out.append(re.sub(r"[. ]+$", "", s))
    return "".join(out)


# A spelling inside a text (a command, a tool argument): the same mapping at each word that starts a path.
_TEXT_DEVICE_DRIVE_RE = re.compile(
    r"(?<![^\s\"'`=(\[@,])(?:[\\/]{1,2}\?|[\\/]{2}\.)[\\/](?:UNC[\\/](?:localhost|127\.0\.0\.1)[\\/]([A-Za-z])\$|([A-Za-z]:))(?=[\\/]|$|[\s\"'])",
    re.IGNORECASE,
)
_TEXT_ADMIN_RE = re.compile(
    r"(?<![^\s\"'`=(\[@,])[\\/]{1,2}(?:localhost|127\.0\.0\.1)[\\/]([A-Za-z])\$(?=[\\/]|$|[\s\"'])",
    re.IGNORECASE,
)
_TEXT_LETTER_RE = re.compile(
    r"(?<![^\s\"'`=(\[@,])[\\/]{1,2}(?:cygdrive[\\/]|mnt[\\/])?([A-Za-z])(?=[\\/])",
    re.IGNORECASE,
)


_TEXT_DOT_SEG_RE = re.compile(r"(?<=[\\/])\.(?=[\\/])")
# One word at a time (a run with no space or quote), so each word is scanned once.
_TEXT_WORD_RE = re.compile(r"[^\s\"'`]+")
_TEXT_SEP_SPLIT_RE = re.compile(r"([\\/]+)")
_DOTDOT_MAX_SEGMENTS = 256
# What an unresolvable word becomes. ZN_STATE_TEXT_RE in rules.py matches it as a reference to the zn folder.
OVER_BOUND_SENTINEL = "%ZN_HOME%"


def _resolve_parent_segments(word: str) -> str:
    """Resolve every `name/..` pair in one word with a stack, so nested parents (`a/b/../../c`) collapse fully. A parent
    segment with nothing to pop is kept. A word with more than _DOTDOT_MAX_SEGMENTS segments cannot be resolved within the
    bound, so it is replaced by the vault-folder variable reference the zn-state rule refuses: fail closed."""
    if ".." not in word:
        return word
    parts = _TEXT_SEP_SPLIT_RE.split(word)
    if len(parts) > 2 * _DOTDOT_MAX_SEGMENTS:
        return OVER_BOUND_SENTINEL
    items: List[Tuple[str, str]] = []
    sep = ""
    for i, part in enumerate(parts):
        if i % 2 == 1:
            sep = part
            continue
        if part == ".." and items and items[-1][1] not in ("..", "") and not _DRIVE_RE.fullmatch(items[-1][1]):
            items.pop()
        else:
            items.append((sep, part))
        sep = ""
    return "".join(a + b for a, b in items)
_TEXT_REPEATED_SEP_RE = re.compile(r"[\\/]{2,}")
_TEXT_TRAILING_DOT_ZN_RE = re.compile(r"(?<=[\\/])\.zn\.+(?=[\\/]|$|[\s\"'`])", re.IGNORECASE)


_TEXT_DEVICE_START_RE = re.compile(r"(?<![^\s\"'`=(\[@,])" + _DEV_PREFIX + r"[^\s\"'`]*", re.IGNORECASE)


def has_unresolved_device_path(text: str) -> bool:
    """True when a word of the text is a device or volume path that names no drive (\\\\?\\Volume{...}\\, \\\\.\\PhysicalDrive0):
    what it names cannot be read from the text, so the caller refuses it (fail closed), as the Node gate does."""
    return any(normalize_win32_spelling(m.group(0))[1] for m in _TEXT_DEVICE_START_RE.finditer(text))


def normalize_win32_text(text: str) -> str:
    """Every spelling in a text rewritten to the drive form, for the rules that match text as written: the drive
    letters, the `.` and `name\\..` segments resolved, and the trailing dots Windows drops from a `.zn` folder name."""
    text = _TEXT_DEVICE_DRIVE_RE.sub(lambda m: (m.group(1) + ":") if m.group(1) else m.group(2), text)
    text = _TEXT_ADMIN_RE.sub(lambda m: m.group(1) + ":", text)
    text = _TEXT_LETTER_RE.sub(lambda m: m.group(1) + ":", text)
    text = _TEXT_WORD_RE.sub(lambda m: _resolve_parent_segments(m.group(0)), text)
    text = _TEXT_DOT_SEG_RE.sub("", text)
    text = _TEXT_REPEATED_SEP_RE.sub(lambda m: m.group(0)[0], text)
    return _TEXT_TRAILING_DOT_ZN_RE.sub(".zn", text)


_POSIX_QUOTED_HOME_RE = re.compile(r"(\$\{?(?:HOME|USERPROFILE)\}?)[\"']+(?=/)", re.IGNORECASE)
_POSIX_DOT_SEG_RE = re.compile(r"(?<=/)\.(?=/)")
_POSIX_REPEATED_SEP_RE = re.compile(r"/{2,}")
# A word that is a Windows spelling (C:/x, %USERPROFILE%/x, $env:USERPROFILE/x) keeps its POSIX reading: a plain relative path.
_POSIX_FOREIGN_WORD_RE = re.compile(r"^[\"']*(?:[A-Za-z]:|%|\$env:)", re.IGNORECASE)


def _posix_word(word: str) -> str:
    if _POSIX_FOREIGN_WORD_RE.match(word):
        return word
    word = _resolve_parent_segments(word)
    word = _POSIX_DOT_SEG_RE.sub("", word)
    return _POSIX_REPEATED_SEP_RE.sub("/", word)


def normalize_posix_text(text: str) -> str:
    """A text with the POSIX spellings of one path resolved, for the rules that match text as written: the quotes
    between a home variable and its slash (`"$HOME"/x`), the `name/..` and `.` segments, and repeated slashes (a leading
    `//` too). Nothing is looked up on disk; the Node gate resolves the same spellings in lib/hooks/policy.js."""
    text = _POSIX_QUOTED_HOME_RE.sub(lambda m: m.group(1), text)
    return _TEXT_WORD_RE.sub(lambda m: _posix_word(m.group(0)), text)


# Windows spellings of the home folder inside a text, written as `~` so the rules that match `~/...` see them. Same forms as
# HOME_VAR_RE, SYSTEM_DRIVE_RE and APPDATA_VAR_RE in lib/hooks/policy.js: the profile variable (any `%USERPROFILE:...%` modifier
# is read as the home), PowerShell's braced `${env:NAME}`, the profile path without a drive (%HOMEPATH%, $env:HOMEPATH, with or
# without the drive variable before it), the system drive before a Users folder, and the application data folders (whose
# `..\..` parents are the home folder).
_WIN_VAR_QUOTE_RE = re.compile(r"(\$env:\w+|\$\{env:\w+\}|%[^%\s\"'\\/]+%)[\"']+(?=[\\/])", re.IGNORECASE)
_WIN_SUBSHELL_VAR_RE = re.compile(r"\$\(\s*(\$env:\w+|\$\{env:\w+\}|\$\{?\w+\}?|%[^%\s\"'\\/]+%)\s*\)(?=[\\/])", re.IGNORECASE)
_WIN_HOME_VAR_RE = re.compile(
    r"(?<![\w$%])(?:\$\{?home\}?|\$(?:env:(?:home|userprofile|homepath)|\{env:(?:home|userprofile|homepath)\})"
    r"|(?:\$env:homedrive|\$\{env:homedrive\}|%homedrive%)(?:\$env:homepath|\$\{env:homepath\}|%homepath%)"
    r"|%userprofile(?::[^%\\/]*)?%|%homepath%)(?=$|[\\/])",
    re.IGNORECASE,
)
_WIN_SYSTEM_DRIVE_RE = re.compile(r"(?<![\w$%])(?:\$env:systemdrive|\$\{env:systemdrive\}|%systemdrive%)(?=[\\/])", re.IGNORECASE)
_WIN_APPDATA_RE = re.compile(r"(?<![\w$%])(?:\$\{?appdata\}?|\$env:appdata|\$\{env:appdata\}|%appdata%)(?=$|[\\/])", re.IGNORECASE)
_WIN_LOCALAPPDATA_RE = re.compile(r"(?<![\w$%])(?:\$env:localappdata|\$\{env:localappdata\}|%localappdata%)(?=$|[\\/])", re.IGNORECASE)


def expand_windows_home_forms(text: str) -> str:
    """The Windows spellings of the home folder in a text rewritten as `~` (and the system drive as `C:`), with the
    `name\\..` parents resolved when a variable was replaced, so `%APPDATA%\\..\\..\\.zn` reads as `~\\.zn`. A text with no
    such variable comes back unchanged. The user folder is never looked up; a folder of another user stays another folder."""
    if "$" not in text and "%" not in text:
        return text
    out = _WIN_VAR_QUOTE_RE.sub(r"\1", text)
    out = _WIN_SUBSHELL_VAR_RE.sub(r"\1", out)
    out = _WIN_HOME_VAR_RE.sub("~", out)
    out = _WIN_SYSTEM_DRIVE_RE.sub("C:", out)
    out = _WIN_LOCALAPPDATA_RE.sub("~/AppData/Local", out)
    out = _WIN_APPDATA_RE.sub("~/AppData/Roaming", out)
    if out != text and ".." in out:
        out = _TEXT_WORD_RE.sub(lambda m: _resolve_parent_segments(m.group(0)), out)
    return out


# NTFS alternate data streams and the trailing dots and spaces Windows drops from a name, read inside a text. The
# `::$DATA`-style suffix is a stream everywhere; every other `name:stream` and a trailing dot or space are Windows only.
_ADS_SUFFIX_RE = re.compile(r"(?::[^\\/:*?\"<>|\s]*)?:\$(?:DATA|INDEX_ALLOCATION|BITMAP)(?=$|[\\/\s\"'`)])", re.IGNORECASE)
_STREAM_RE = re.compile(r"(?<![^\s\"'`\\/])([^\s\"'`\\/:]+):[^\s\"'`\\/]*")
_TRAILING_DOTS_RE = re.compile(r"(?<=[^\s.\\/\"'`])[. ]+(?=[\\/])")


def drop_name_quirks(text: str, win32: bool) -> str:
    """The text with the stream suffix of each name taken off and, on Windows, the trailing dots and spaces of each folder
    name too (`.ssh \\id_ed25519` names `.ssh\\id_ed25519`). Used next to the text as written, for the rules that match names."""
    out = _ADS_SUFFIX_RE.sub("", text) if ":" in text else text
    if not win32:
        return out
    if ":" in out:
        out = _STREAM_RE.sub(lambda m: m.group(0) if len(m.group(1)) == 1 else m.group(1), out)
    return _TRAILING_DOTS_RE.sub("", out)
