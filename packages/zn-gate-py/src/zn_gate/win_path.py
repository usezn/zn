"""Windows spellings of a drive path, mapped to the drive form before a rule classifies them.

Git Bash (/c/...), Cygwin (/cygdrive/c/...), WSL (/mnt/c/...), a doubled slash (//c/...), the extended-length and
device prefixes (\\\\?\\C:\\..., \\\\.\\C:\\...), the object-manager prefix (\\??\\C:\\...) and the UNC
administrative share (\\\\localhost\\c$\\...) name the same place as C:\\... . The Node gate maps them the
same way in lib/win-path.js; keep the two in step.

The administrative share names the drive only when its host is this machine: localhost, any 127.x.y.z address, the
machine's own name (socket.gethostname() or COMPUTERNAME, in any case) and ::1 in the form Windows uses for an IPv6
address in a UNC path (":" written as "-", an optional zone written as "s" and its name, then ".ipv6-literal.net").
A share on another machine is left as written.
"""

from __future__ import annotations

import ipaddress
import os
import re
import socket
from typing import List, Mapping, Optional, Tuple

# A device path starts with two separators. One separator is read as a device before `?` (a shell that unquotes
# \\?\C:\x leaves \?\C:\x) and before `.` followed by a device name; `/./src` and `\.\x` are ordinary paths.
# The object-manager prefix \??\ is read like \\?\: \??\C:\x is C:\x and \??\UNC\... is a share.
_DEV_NAMES = r"(?:(?:PhysicalDrive|Harddisk|CdRom|Tape|COM|LPT)\d+|Volume\{|(?:GLOBALROOT|pipe|mailslot|CON|PRN|AUX|NUL)(?=[\\/]|$))"
_DEV_PREFIX = r"(?:[\\/]{1,2}\?\??|[\\/]{2}\.|[\\/]{1,2}\.(?=[\\/]" + _DEV_NAMES + r"))[\\/]"
_DEVICE_RE = re.compile("^" + _DEV_PREFIX, re.IGNORECASE)
_DEVICE_DRIVE_RE = re.compile(
    r"^(?:[\\/]{1,2}\?\??|[\\/]{2}\.)[\\/](?:UNC[\\/]([^\\/]+)[\\/]([A-Za-z])\$|([A-Za-z]:))(?=[\\/]|$)",
    re.IGNORECASE,
)
_PS_VARIABLE_RE = re.compile(r"^\$(?:env:)?[A-Za-z_][A-Za-z0-9_]*[*?]*\Z", re.IGNORECASE)
_PLAIN_DEVICE_RE = re.compile(r"^(?:[\\/]{2}[?.]|[\\/]\?\?)[\\/](?:CON|PRN|AUX|NUL)\Z", re.IGNORECASE)
_ADMIN_SHARE_RE = re.compile(r"^[\\/]{1,2}([^\\/]+)[\\/]([A-Za-z])\$(?=[\\/]|$)", re.IGNORECASE)
_LOOPBACK_V4_RE = re.compile(r"^127(?:\.\d{1,3}){3}\Z")
_IPV6_LITERAL_RE = re.compile(r"^([0-9a-f-]+)(?:s[0-9a-z]+)?\.ipv6-literal\.net\Z", re.IGNORECASE)


def _loopback_v6(address: str) -> bool:
    try:
        return ipaddress.IPv6Address(address) == ipaddress.IPv6Address("::1")
    except ValueError:
        return False


def is_this_machine(host: str, env: Optional[Mapping[str, str]] = None) -> bool:
    """Whether a share host is this machine. env holds COMPUTERNAME (os.environ when not given). Same as the Node gate."""
    h = str(host).lower()
    if h == "localhost" or _LOOPBACK_V4_RE.match(h):
        return True
    v6 = _IPV6_LITERAL_RE.match(h)
    if v6:
        return _loopback_v6(v6.group(1).replace("-", ":"))
    try:
        own = socket.gethostname()
    except OSError:
        own = ""
    names = [own, (os.environ if env is None else env).get("COMPUTERNAME")]
    return any(isinstance(n, str) and n != "" and n.lower() == h for n in names)
_DOUBLE_LETTER_RE = re.compile(r"^[\\/]{2}([A-Za-z])(?=[\\/]|$)")
_MOUNT_RE = re.compile(r"^[\\/](?:cygdrive|mnt)[\\/]([A-Za-z])(?=[\\/]|$)", re.IGNORECASE)
_MSYS_RE = re.compile(r"^[\\/]([A-Za-z])(?=[\\/]|$)")


def normalize_win32_spelling(text: str, env: Optional[Mapping[str, str]] = None) -> Tuple[str, bool]:
    """Map one spelling to `X:` plus the rest. unresolved is True for a device or volume path that names no drive
    (\\\\?\\Volume{...}\\, \\\\.\\PhysicalDrive0): what it names cannot be read from the text, so the caller refuses it."""
    if not text:
        return text, False
    if _DEVICE_RE.match(text):
        m = _DEVICE_DRIVE_RE.match(text)
        # A share on another machine names no local drive: unresolved, as any device path that names no drive.
        if not m or (m.group(1) and not is_this_machine(m.group(1), env)):
            # The console and null devices (\\.\NUL) hold no data and name no volume: not a path to refuse.
            return text, _PLAIN_DEVICE_RE.match(text) is None
        letter = (m.group(2) + ":") if m.group(2) else m.group(3)
        return letter + (text[m.end():] or "/"), False
    share = _ADMIN_SHARE_RE.match(text)
    if share and is_this_machine(share.group(1), env):
        return share.group(2) + ":" + (text[share.end():] or "/"), False
    for pattern in (_DOUBLE_LETTER_RE, _MOUNT_RE, _MSYS_RE):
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
    r"(?<![^\s\"'`=(\[@,])(?:[\\/]{1,2}\?\??|[\\/]{2}\.)[\\/](?:UNC[\\/]([^\s\"'`\\/]+)[\\/]([A-Za-z])\$|([A-Za-z]:))(?=[\\/]|$|[\s\"'])",
    re.IGNORECASE,
)
_TEXT_ADMIN_RE = re.compile(
    r"(?<![^\s\"'`=(\[@,])[\\/]{1,2}([^\s\"'`\\/]+)[\\/]([A-Za-z])\$(?=[\\/]|$|[\s\"'])",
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


def _text_device_drive(m: "re.Match[str]") -> str:
    if m.group(1):
        # A share on another machine is left as written.
        return (m.group(2) + ":") if is_this_machine(m.group(1)) else m.group(0)
    return m.group(3)


def normalize_win32_text(text: str) -> str:
    """Every spelling in a text rewritten to the drive form, for the rules that match text as written: the drive
    letters, the `.` and `name\\..` segments resolved, and the trailing dots Windows drops from a `.zn` folder name."""
    text = _TEXT_DEVICE_DRIVE_RE.sub(_text_device_drive, text)
    text = _TEXT_ADMIN_RE.sub(lambda m: (m.group(2) + ":") if is_this_machine(m.group(1)) else m.group(0), text)
    text = _TEXT_LETTER_RE.sub(lambda m: m.group(1) + ":", text)
    text = _TEXT_WORD_RE.sub(lambda m: _resolve_parent_segments(m.group(0)), text)
    text = _TEXT_DOT_SEG_RE.sub("", text)
    text = _TEXT_REPEATED_SEP_RE.sub(lambda m: m.group(0)[0], text)
    return _TEXT_TRAILING_DOT_ZN_RE.sub(".zn", text)
