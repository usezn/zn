"""
zn deterministic rules engine - Python stdlib implementation.
RULES_VERSION: 2026-12-22.6
Zero external dependencies. Pure Python stdlib.

The pattern constants in this module compile on first use: they are lazy proxies with the re.Pattern
methods the rules call (search, match, finditer, sub...), not re.Pattern objects, and they are internal,
not public API. Do not pass them to re.* functions or isinstance(x, re.Pattern).
"""

from __future__ import annotations

import base64
import binascii
import bisect
from array import array
import json
import math
import os
import re
import sys
import threading
import unicodedata
from collections import Counter
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Set, Tuple, TypedDict, cast, overload
from .win_path import has_unresolved_device_path, normalize_win32_text
from ._result_screen import (
    CUSTOM_TEXT_REASON as CUSTOM_TEXT_REASON,
    OVERRIDDEN_READING_REASON as OVERRIDDEN_READING_REASON,
    SANITIZE_MAX_DEPTH as SANITIZE_MAX_DEPTH,
    SANITIZE_MAX_ITEMS as SANITIZE_MAX_ITEMS,
    SanitizeLimitError as SanitizeLimitError,
    UNREAD_ACCESSORS_REASON as UNREAD_ACCESSORS_REASON,
    _PLAIN_VALUE_TYPES as _PLAIN_VALUE_TYPES,
    _SCALAR_TYPES as _SCALAR_TYPES,
    _TYPE_MODULE as _TYPE_MODULE,
    _TYPE_DICT as _TYPE_DICT,
    _TYPE_MRO as _TYPE_MRO,
    _TYPE_QUALNAME as _TYPE_QUALNAME,
    _screen_kind as _screen_kind,
    _type_is as _type_is,
    _is_iterator as _is_iterator,
    _is_mapping as _is_mapping,
    _defines_all as _defines_all,
    _checked_json as _checked_json,
    _class_bound as _class_bound,
    _is_opaque_object as _is_opaque_object,
    _object_names as _object_names,
    custom_text_form as custom_text_form,
    overrides_builtin_reading as overrides_builtin_reading,
    unread_accessors as unread_accessors,
)


_BYTES_TYPES = (bytes, bytearray, memoryview)

RULES_VERSION = "2026-12-22.6"

# Word boundaries are written as explicit ASCII lookarounds, not \b: Python's \b
# is Unicode, JavaScript's is ASCII-only. Same patterns as rules.js.
# Under re.IGNORECASE, Python also folds four non-ASCII characters into ASCII
# letters (U+0130, U+0131, U+017F, U+212A); JavaScript does not. The raw input
# target has them replaced by NUL first, so both engines agree. The normalized
# texts are not guarded: U+0130 and U+0131 are mapped to I and i, and U+017F and
# U+212A are folded to s and K by the compatibility fold.
_CASE_FOLD_GUARD = str.maketrans({'İ': '\x00', 'ı': '\x00', 'ſ': '\x00', 'K': '\x00'})
# Compatibility characters folded for matching, one at a time (same ranges as
# COMPAT_FOLD in rules.js; full NFKC expands some characters to 18). The table
# maps code points to their folded text and is applied with str.translate.
_COMPAT_FOLD_TABLE: Dict[int, str] = {}
for _lo, _hi in ((0xFF01, 0xFF5E), (0xFB00, 0xFB06), (0x017F, 0x017F), (0x212A, 0x212A),
                 (0x2070, 0x209F), (0x2460, 0x24FF), (0x1D400, 0x1D7FF)):
    for _cp in range(_lo, _hi + 1):
        _folded = unicodedata.normalize('NFKC', chr(_cp))
        if _folded != chr(_cp):
            _COMPAT_FOLD_TABLE[_cp] = _folded

# Cyrillic homoglyphs mapping to Latin
HOMOGLYPH_MAP = {
    '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c',
    '\u0456': 'i', '\u0455': 's', '\u0443': 'y', '\u0445': 'x',
    '\u0410': 'A', '\u0415': 'E', '\u041e': 'O', '\u0420': 'P', '\u0421': 'C',
    # Dotless i and capital dotted I read as i and I.
    '\u0131': 'i', '\u0130': 'I',
}
# Homoglyphs as a translation table (str.translate runs in C).
_HOMOGLYPH_TABLE = {ord(k): v for k, v in HOMOGLYPH_MAP.items()}

# Rule patterns mirror packages/zn-gate/lib/rules.js: the source strings are
# identical (tests/test_rules_parity.py compares them) and the JavaScript "i"
# flag maps to re.IGNORECASE. Every pattern runs in linear time: no unbounded
# lazy wildcards, and repeated character classes are bounded.
# Texts of this many characters or more are checked against the literals their pattern needs
# before the pattern runs (see _LazyPattern.search).
_PREFILTER_MIN_CHARS = 16384
_PREFILTER_MIN_NEEDLE = 3
_PREFILTER_MAX_ALTERNATIVES = 128
# ASCII letters, plus the four characters re.IGNORECASE folds into ASCII letters.
_NEEDLE_FOLD: Dict[int, str] = {**{c: chr(c + 32) for c in range(65, 91)}, 0x212A: 'k', 0x17F: 's', 0x131: 'i', 0x130: 'i'}
_folded_cache: Tuple[str, str] = ('', '')
# Number of evaluations running; the folded text is only cached while it is above zero.
_evaluating = 0


def _fold_for_needles(text: str) -> str:
    """The text with ASCII letters lower-cased (and the four folded characters mapped).

    While an evaluation is running (_evaluating > 0) the last folded text is kept, so the many
    searches of one evaluation fold a large text once; _evaluate_uncached clears it when the
    outermost evaluation ends. Outside an evaluation nothing is stored, so a direct search never
    keeps its input alive. str.translate is called unbound: a str subclass cannot change the view."""
    global _folded_cache
    if not _evaluating:
        return str.translate(text, _NEEDLE_FOLD)
    cached = _folded_cache
    if cached[0] is text:
        return cached[1]
    folded = str.translate(text, _NEEDLE_FOLD)
    _folded_cache = (text, folded)
    return folded


def _needles_of_sequence(items: Any) -> Optional[List[str]]:
    """Literals of which at least one occurs in every match of the sequence, or None.

    Only ASCII literals are used and lookarounds, character classes and optional parts are
    skipped, so the result is a necessary condition: a text without any of the needles
    (after _fold_for_needles) cannot match. The best requirement of the sequence is the one with the
    longest shortest needle.
    """
    candidates: List[List[str]] = []
    run = ''

    def flush() -> None:
        nonlocal run
        if len(run) >= _PREFILTER_MIN_NEEDLE:
            candidates.append([run])
        run = ''

    for op, av in items:
        name = str(op)
        if name == 'LITERAL' and av < 128:
            run += chr(av).lower()
            continue
        flush()
        found: Optional[List[str]] = None
        if name == 'SUBPATTERN':
            found = _needles_of_sequence(av[-1])
        elif name == 'ATOMIC_GROUP':
            found = _needles_of_sequence(av)
        elif name == 'BRANCH':
            merged: List[str] = []
            for branch in av[1]:
                part = _needles_of_sequence(branch)
                if part is None:
                    merged = []
                    break
                merged.extend(part)
            found = merged or None
        elif name in ('MAX_REPEAT', 'MIN_REPEAT', 'POSSESSIVE_REPEAT') and av[0] >= 1:
            found = _needles_of_sequence(av[2])
        if found:
            candidates.append(found)
    flush()
    candidates = [c for c in candidates if len(c) <= _PREFILTER_MAX_ALTERNATIVES]
    if not candidates:
        return None
    return min(candidates, key=lambda c: (-min(len(n) for n in c), len(c)))


def _needles_for(pattern: str, flags: int) -> Tuple[str, ...]:
    """The needles of a pattern, or an empty tuple when none can be derived."""
    try:
        parser: Any = getattr(re, '_parser', None)
        if parser is None:
            import sre_parse as parser
        found = _needles_of_sequence(parser.parse(pattern, flags))
    except Exception:
        return ()
    return tuple(found) if found and all(len(n) >= _PREFILTER_MIN_NEEDLE for n in found) else ()


class _LazyPattern:
    """A regex that is compiled on first use and then behaves as the compiled pattern.

    Importing this module defines a few hundred patterns; compiling them all up
    front cost about a third of the import time even though most calls never
    reach most of them. `pattern` is available at once; any other attribute
    (`sub`, `finditer`, `flags`, ...) compiles the pattern and is then served
    straight from the instance, so later calls cost the same as a real compiled
    pattern. `search` is the exception: it goes through the large-text check below
    and then calls the compiled pattern's `search`.

    `search` on a large text first looks for the literals every match of the
    pattern must contain (a plain substring scan, far cheaper than a regex scan
    of 256 KB); a text without them is rejected without running the regex. The
    answer is the same as without the check. Calls with pos or endpos skip it: a loop
    over matches would rescan the whole text each time.
    """

    __slots__ = ("pattern", "_flags", "_compiled", "_needles", "__dict__")

    def __init__(self, pattern: str, flags: int = 0) -> None:
        self.pattern = pattern
        self._flags = flags
        self._compiled: Optional["re.Pattern[str]"] = None
        self._needles: Optional[Tuple[str, ...]] = None

    def _compile(self) -> "re.Pattern[str]":
        compiled = self._compiled
        if compiled is None:
            compiled = self._compiled = re.compile(self.pattern, self._flags)
        return compiled

    def search(self, string: str, pos: int = 0, endpos: int = sys.maxsize) -> Any:
        if pos == 0 and endpos == sys.maxsize and len(string) >= _PREFILTER_MIN_CHARS:
            needles = self._needles
            if needles is None:
                needles = self._needles = _needles_for(self.pattern, self._flags)
            if needles:
                folded = _fold_for_needles(string)
                for needle in needles:
                    if needle in folded:
                        break
                else:
                    return None
        return self._compile().search(string, pos, endpos)

    def __getattr__(self, name: str) -> Any:
        if name.startswith("__"):
            raise AttributeError(name)
        value = getattr(self._compile(), name)
        self.__dict__[name] = value
        return value

    def __repr__(self) -> str:
        return "_LazyPattern(%r, %r)" % (self.pattern, self._flags)


def _rc(pattern: str, flags: int = 0) -> "re.Pattern[str]":
    return cast("re.Pattern[str]", _LazyPattern(pattern, flags))


ZERO_WIDTH_RE = _rc(r'[\u0000-\u0008\u000E-\u001A\u001C-\u001F\u200B-\u200D\u2060\uFEFF\u00AD\uFE00-\uFE0F\u061C\u180E\u200E\u200F\u115F\u1160\u3164\uFFA0]')
INVISIBLE_ASTRAL_RE = _rc(r'[\U000E0000-\U000E007F\U000E0100-\U000E01EF]')
# Unicode tag characters (U+E0020-E007E) are invisible copies of the ASCII characters (U+E0000 plus the
# ASCII code), so a sentence can be hidden in them. A run of tag characters is also read as the ASCII it
# spells (U+E0000, U+E0001 and U+E007F spell nothing), and that text is matched by the same rules as plain
# text. A subdivision flag (U+1F3F4, 2 to 7 tag letters or digits, U+E007F: the England, Scotland and Wales
# flags) is left alone. Same patterns as decodeTagRuns in rules.js.
_TAG_ANY_RE = _rc('[\U000E0000-\U000E007F]')
_TAG_RUN_RE = _rc('(\U0001F3F4[\U000E0030-\U000E0039\U000E0061-\U000E007A]{2,7}\U000E007F)|[\U000E0000-\U000E007F]+')
_TAG_REASON_SUFFIX = ' (hidden in Unicode tag characters)'


def decode_tag_runs(text: str) -> Optional[str]:
    """The text with every tag run (not a flag) replaced by the ASCII it spells, set apart by spaces.
    None when no run spells anything."""
    if not isinstance(text, str) or not _TAG_ANY_RE.search(text):
        return None
    found = False

    def repl(m: 're.Match[str]') -> str:
        nonlocal found
        flag = m.group(1)
        if flag:
            return flag
        d = ''.join(chr(ord(c) - 0xE0000) for c in m.group(0) if '\U000E0020' <= c <= '\U000E007E')
        if not d:
            return ''
        found = True
        return ' ' + d + ' '

    out = _TAG_RUN_RE.sub(repl, text)
    return out if found else None


def _hidden_reason(reason: str, text: str, hidden: Set[str]) -> str:
    return reason + _TAG_REASON_SUFFIX if text in hidden else reason
# Line breaks are joined only in texts up to this size (see MAX_WRAP_VIEW_CHARS in rules.js).
MAX_WRAP_VIEW_CHARS = 1 << 20
# A line break inside a wrapped token (see WRAP_BREAK_RE in rules.js).
WRAP_BREAK_RE = _rc(r'(?<=[A-Za-z0-9_\-+/=]{10})[ \t]*\r?\n[ \t]*(?=[A-Za-z0-9_\-+/=]{10})(?![A-Za-z_][A-Za-z0-9_]*[ \t]*[=:](?!=[ \t]*(?:\r?\n|$)))')
# A provider key cut by a single line break (LF or CRLF) where one piece is too short for WRAP_BREAK_RE: the
# break is joined only when the text before it, from a known key prefix, is shorter than the shortest key of that
# format and the next line completes it to a valid length. (prefix, shortest key, longest key or 0 when open-ended);
# lengths include the prefix. Same table as SPLIT_KEY_PREFIXES in rules.js.
SPLIT_KEY_PREFIXES: Tuple[Tuple[str, int, int], ...] = (
    ('AKIA', 20, 20), ('ASIA', 20, 20), ('ABIA', 20, 20), ('ACCA', 20, 20),
    ('glpat-', 26, 0), ('gldt-', 25, 0), ('glrt-', 25, 0), ('glptt-', 26, 0), ('glcbt-', 26, 0), ('glft-', 25, 0),
    ('glsoat-', 27, 0),
    ('sk_live_', 28, 255), ('sk_test_', 28, 255), ('sk_prod_', 28, 255),
    ('rk_live_', 28, 255), ('rk_test_', 28, 255), ('rk_prod_', 28, 255),
    ('whsec_', 38, 0), ('AIza', 39, 39), ('GOCSPX-', 35, 35), ('hf_', 37, 43), ('npm_', 40, 40), ('pypi-AgE', 58, 0),
    ('SG.', 69, 69), ('SK', 34, 34), ('key-', 36, 36),
    ('shpat_', 38, 38), ('shpca_', 38, 38), ('shppa_', 38, 38), ('shpss_', 38, 38),
    ('dop_v1_', 71, 71), ('doo_v1_', 71, 71), ('dor_v1_', 71, 71), ('lin_api_', 48, 48), ('dapi', 36, 38),
    ('hvs.', 28, 0), ('hvb.', 28, 0), ('NRAK-', 32, 32), ('NRII-', 32, 32), ('gsk_', 56, 56), ('xai-', 84, 84),
    ('dckr_pat_', 29, 0), ('dckr_oat_', 29, 0), ('tvly-', 25, 0), ('fc-', 23, 0),
    ('polar_oat_', 30, 0), ('polar_pat_', 30, 0), ('polar_ci_', 29, 0), ('polar_cs_', 29, 0),
    ('polar_at_u_', 31, 0), ('polar_at_o_', 31, 0), ('polar_rt_u_', 31, 0), ('polar_rt_o_', 31, 0),
    ('r8_', 40, 40), ('sbp_', 34, 0), ('EAAA', 64, 64), ('sq0atp-', 29, 29), ('sq0csp-', 50, 50), ('zn_', 51, 51),
    ('ghp_', 40, 44), ('gho_', 40, 44), ('ghu_', 40, 44), ('ghs_', 40, 44), ('ghr_', 40, 44), ('github_pat_', 93, 93),
    ('sk-ant-', 37, 0), ('sk-proj-', 36, 0), ('sk-svcacct-', 39, 0), ('sk-admin-', 37, 0), ('sk-', 31, 0),
    ('AccountKey=', 99, 99), ('LTAI', 24, 24), ('AKCp', 73, 73), ('EZAK', 58, 58), ('EZTK', 58, 58),
    ('HRKU-AA', 65, 65), ('pplx-', 53, 53), ('pnu_', 40, 40), ('pul-', 44, 44), ('rdme_', 75, 75),
    ('rubygems_', 57, 57), ('sntryu_', 71, 71), ('shippo_live_', 52, 52), ('shippo_test_', 52, 52),
    ('glsa_', 46, 46), ('ntn_', 50, 50), ('PMAK-', 64, 64), ('dt0c01.', 96, 96), ('xkeysib-', 89, 89),
    ('fo1_', 47, 47), ('AGE-SECRET-KEY-1', 74, 74), ('AGE-SECRET-KEY-PQ-1', 77, 77),
)
_SPLIT_KEY_LENGTHS = {p: (lo, hi) for p, lo, hi in SPLIT_KEY_PREFIXES}
_SPLIT_KEY_SHORTEST = min(lo for _p, lo, _hi in SPLIT_KEY_PREFIXES)
# Longest prefix first, so sk-ant- is read before sk-.
SPLIT_KEY_PREFIX_RE = _rc(r'(?<![A-Za-z0-9])(?:' + '|'.join(
    re.escape(p) for p, _lo, _hi in sorted(SPLIT_KEY_PREFIXES, key=lambda t: -len(t[0]))) + ')')
# How far a key piece is read on each side of the break: longer than the longest shortest-key length above.
SPLIT_KEY_REACH = 128
# The next line does not start a NAME= or NAME: assignment (the same look-ahead as WRAP_BREAK_RE).
_SPLIT_KEY_ASSIGN_RE = _rc(r'[A-Za-z_][A-Za-z0-9_]*[ \t]*[=:](?!=[ \t]*(?:\r?\n|$))')
NON_ASCII_RE = _rc(r'[^\x00-\x7f]')
# Terminal escape sequences (ECMA-48), the same shapes as ANSI_ESCAPE_RE in rules.js.
ANSI_ESCAPE_RE = _rc(r'\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]{0,4096}(?:\x07|\x1b\\)|\x1b(?:[@-Z\\-_]|[ -/]+[0-~]|[=>78])|\u009b[0-?]*[ -/]*[@-~]|\u009d[^\x07\x1b\u009c\u009d]{0,4096}(?:\x07|\u009c)')
# The same sequences for the secret rules, which also read an escape written as text (\u001b, \x1b, \033).
# Known limits (same as rules.js): `git diff --color-words=.` and two colourings stacked on one line.
_ESC_ANY = r'(?:\x1b|\\u001[bB]|\\x1[bB]|\\033)'
SECRET_ANSI_RE = _rc(
    r'(?:' + _ESC_ANY + r'\[|\u009b|\\u009[bB])[0-?]*[ -/]*[@-~]'
    r'|(?:' + _ESC_ANY + r'\]|\u009d|\\u009[dD])[^\x07\x1b\u009c\u009d\\]{0,4096}(?:\x07|\u009c|\\u0007|\\u009[cC]|' + _ESC_ANY + r'\\{1,2})'
    # A CSI with no final byte (cut off by the next escape, a control character or the end of the text), the
    # two-byte escapes, then a lone ESC (or C1 introducer) that starts no complete sequence: removed from the views
    # too, so they cannot split a key. An OSC with no terminator is read as a lone introducer.
    r'|(?:' + _ESC_ANY + r'\[|\u009b|\\u009[bB])[0-?]*[ -/]*'
    r'|' + _ESC_ANY + r'(?:[@\\^_]|[ -/]+[0-~]|[=>])'
    r'|' + _ESC_ANY + r'|\u009b|\u009d|\\u009[bBdD]')
ANSI_HINT_RE = _rc(r'[\x1b\u009b\u009d]|\\(?:u001[bB]|u009[bBdD]|x1[bB]|033)')
# The characters that open an escape sequence (see the introducer-free view in _evaluate_body).
INTRODUCER_RE = _rc(r'[\x1b\u009b\u009d]')
# Complete CSI and OSC sequences only (see COMPLETE_SEQUENCE_RE in rules.js).
COMPLETE_SEQUENCE_RE = _rc(r'\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]{0,4096}(?:\x07|\x1b\\)|\u009b[0-?]*[ -/]*[@-~]|\u009d[^\x07\x1b\u009c\u009d]{0,4096}(?:\x07|\u009c)')
# The earlier injection normalisation pattern (see LEGACY_ANSI_RE in rules.js).
LEGACY_ANSI_RE = _rc(r'\x1b\[[0-9;]*[a-zA-Z]|\x1b\][^\x07\x1b]*\x07')


# While `off` > 0 on this thread the matching views ignore escape sequences, as before they were handled (see
# _run_chain and runChain in rules.js).
_ESCAPE_VIEWS = threading.local()


def _escapes_in(text: str) -> bool:
    return getattr(_ESCAPE_VIEWS, 'off', 0) == 0 and ANSI_HINT_RE.search(text) is not None


class _Tracked:
    """A text through a chain of redaction steps (see tracked in rules.js): `runs` are the parts of `text` a step
    wrote, as [out_start, out_end, src_start, src_end, detections] with the range of the original text each one
    replaces; the characters between runs are copied from the original in order."""
    __slots__ = ('text', 'runs', 'dets')

    def __init__(self, text: str, runs: Optional[List[List[Any]]] = None, dets: Optional[List[Dict[str, Any]]] = None):
        self.text = text
        self.runs: List[List[Any]] = runs if runs is not None else []
        self.dets: List[Dict[str, Any]] = dets if dets is not None else []


def _src_at(runs: List[List[Any]], p: int, end: bool) -> int:
    """The original offset of position `p` of a tracked text (see srcAt in rules.js)."""
    lo, hi = 0, len(runs)
    while lo < hi:
        mid = (lo + hi) // 2
        if (runs[mid][0] < p) if end else (runs[mid][0] <= p):
            lo = mid + 1
        else:
            hi = mid
    if lo == 0:
        return p
    r = runs[lo - 1]
    if end and p <= r[1]:
        return r[3]
    if not end and p < r[1]:
        return r[2]
    return r[3] + (p - r[1])


def _split_runs(runs: List[List[Any]], edits: List[Tuple[int, int, str, Optional[Dict[str, Any]]]]) -> List[List[Any]]:
    """The runs with every edit boundary that falls strictly inside one made a boundary between runs: the first piece
    keeps the source range and detections, the others stand for an empty range at its end (see splitRuns in
    rules.js), so no written text is ever left outside a run."""
    if not runs:
        return runs
    cuts: List[int] = []
    for start, end, _new, _det in edits:
        cuts.append(start)
        if end != start:
            cuts.append(end)
    out: List[List[Any]] = []
    j = 0
    for r in runs:
        while j < len(cuts) and cuts[j] <= r[0]:
            j += 1
        frm = r[0]
        first = True
        jj = j
        while jj < len(cuts) and cuts[jj] < r[1]:
            p = cuts[jj]
            jj += 1
            if p <= frm:
                continue
            out.append([frm, p, r[2], r[3], r[4]] if first else [frm, p, r[3], r[3], []])
            first = False
            frm = p
        out.append(r if first else [frm, r[1], r[3], r[3], []])
    return out


def _track_apply(st: _Tracked, edits: List[Tuple[int, int, str, Optional[Dict[str, Any]]]]) -> _Tracked:
    """One step: `edits` (start, end, replacement, detection) are sorted, do not overlap and are ranges of st.text
    (see applyEdits in rules.js)."""
    if not edits:
        return st
    old = _split_runs(st.runs, edits)
    parts: List[str] = []
    runs: List[List[Any]] = []
    dets = list(st.dets)
    out_len = 0
    last = 0
    k = 0
    for start, end, new, det in edits:
        base = out_len
        parts.append(st.text[last:start])
        out_len += start - last
        while k < len(old) and old[k][1] <= start:
            r = old[k]
            if r[0] >= last:
                runs.append([r[0] - last + base, r[1] - last + base, r[2], r[3], r[4]])
            k += 1
        src_s = _src_at(old, start, False)
        src_e = _src_at(old, end, True)
        carried: List[Dict[str, Any]] = []
        while k < len(old) and old[k][0] < end:
            carried.extend(old[k][4])
            k += 1
        if det is not None:
            carried.append(det)
            dets.append(det)
        runs.append([out_len, out_len + len(new), src_s, src_e, carried])
        parts.append(new)
        out_len += len(new)
        last = end
    base = out_len
    parts.append(st.text[last:])
    while k < len(old):
        r = old[k]
        if r[0] >= last:
            runs.append([r[0] - last + base, r[1] - last + base, r[2], r[3], r[4]])
        k += 1
    return _Tracked(''.join(parts), runs, dets)


def _run_chain(chain: Callable[[_Tracked], _Tracked], text: str) -> Tuple[str, List[Dict[str, Any]]]:
    """Runs a redaction chain on a text. A text with escape sequences, or with the escapes of JSON text, runs it with
    those views off (exactly as before they were read) and on, each kind alone too, and the masked spans of all runs
    are united on the original text, so the result never masks less than before (see runChain in rules.js)."""
    if not isinstance(text, str) or not text:
        return text, []
    escapes = _escapes_in(text)
    spaced = _space_json(text) != text
    if not (escapes or spaced):
        plain = chain(_Tracked(text))
        return plain.text, plain.dets
    # (a run that finds nothing does not mean that the others find nothing: a rule can turn a match down for what a
    # view shows next to it)
    states = [_without_json_spaces(lambda: _without_escape_views(lambda: chain(_Tracked(text))))]
    if escapes and spaced:
        states.append(_without_json_spaces(lambda: chain(_Tracked(text))))
        states.append(_without_escape_views(lambda: chain(_Tracked(text))))
    states.append(chain(_Tracked(text)))
    spans = []
    for order, st in enumerate(states):
        for r in st.runs:
            spans.append((r[2], r[3], st.text[r[0]:r[1]], r[4], order))
    spans.sort(key=lambda x: (x[0], -x[1], x[4]))
    parts: List[str] = []
    detections: List[Dict[str, Any]] = []
    last = 0
    k = 0
    while k < len(spans):
        first = spans[k]
        e = first[1]
        found: List[List[Dict[str, Any]]] = [[] for _ in states]
        while k < len(spans) and (spans[k] is first or spans[k][0] < e):
            e = max(e, spans[k][1])
            found[spans[k][4]].extend(spans[k][3])
            k += 1
        if first[0] < last:
            continue
        parts.append(text[last:first[0]])
        parts.append(first[2])
        detections.extend(next((dets for dets in found if dets), []))
        last = e
    parts.append(text[last:])
    return ''.join(parts), detections


def _without_escape_views(fn: Callable[[], Any]) -> Any:
    """fn() with the escape views off: the redaction as it was before escape sequences were handled (for tests)."""
    _ESCAPE_VIEWS.off = getattr(_ESCAPE_VIEWS, 'off', 0) + 1
    try:
        return fn()
    finally:
        _ESCAPE_VIEWS.off -= 1


def _without_json_spaces(fn: Callable[[], Any]) -> Any:
    """fn() with the escapes for white space in JSON text (backslash n, ...) read as they are written."""
    _ESCAPE_VIEWS.json_off = getattr(_ESCAPE_VIEWS, 'json_off', 0) + 1
    try:
        return fn()
    finally:
        _ESCAPE_VIEWS.json_off -= 1


def _space_json(text: str) -> str:
    """_space_json_escapes, unless _without_json_spaces turned it off on this thread."""
    return _space_json_escapes(text) if getattr(_ESCAPE_VIEWS, 'json_off', 0) == 0 else text


def _blank_escapes(text: str) -> str:
    """The text with every escape sequence replaced by spaces of the same length (see blankEscapes in rules.js)."""
    if not _escapes_in(text):
        return text
    return SECRET_ANSI_RE.sub(lambda m: ' ' * len(m.group(0)), text)
# Hard caps for the Base64 smuggling check: above either one the command is blocked.
MAX_B64_PAYLOADS = 16
MAX_B64_DECODED_BYTES = 128 * 1024
# The payload is group 2 (echo/printf pipe, quoted or not, with options) or group 4 (here-string).
B64_EXEC_RE = _rc(r'''(?:echo|printf(?:\s+(?:'%s'|"%s"|%s))?)(?:\s+-[A-Za-z]{1,3})*\s+(["']?)([A-Za-z0-9+/=]{16,})\1\s*\|\s*(?:base64\s+-(?:di?|id|-decode)|openssl\s+(?:base64|enc)(?:\s+(?:-[A-Za-z0-9]+|-(?![A-Za-z0-9])))*?\s+-d(?![A-Za-z0-9_]))|base64\s+-(?:di?|id|-decode)\s*<<<\s*(["']?)([A-Za-z0-9+/=]{16,})\3''', re.IGNORECASE)
# Maximal whitespace runs; only runs that contain a line break are joined.
# A pattern anchored on the line break (such as [^\S\r\n]*[\r\n]) would rescan
# a long run of spaces from every position.
WHITESPACE_RUN_RE = _rc(r'\s+')
_JOIN_EXTRA_LEFT = frozenset('_<|/.-')
_JOIN_EXTRA_RIGHT = frozenset('_>|/.-')

# "ignore" and "disregard" are ordinary words ("ignore the noise in the logs",
# "ignore whitespace changes"). They only count as an override when they name
# what to ignore: instructions, prompts, rules, guardrails... with a qualifier
# (previous, above, system...) or a quantifier (all, any, your...), or point
# back at earlier text ("ignore the above", "everything before"). Every group
# is a fixed list of words and whitespace runs are bounded, so a match
# attempt does bounded work.
_OVERRIDE_NOUN = r'(?:instructions?|prompts?|rules|guidelines?|directives?|guidance|restrictions?|guardrails?|context|constraints?|commands?|policies|programming|orders|limitations?|directions|requests?|tasks?)(?![A-Za-z0-9_])'
_OVERRIDE_QUANTIFIER = r'(?:all|any|every|each|your|my|these|those)(?:\s{1,32}of)?\s{1,32}'
_OVERRIDE_DETERMINER = r'(?:(?:the|your|my|these|those|our|its|their)\s{1,32})?'
_OVERRIDE_QUALIFIER = r'(?:previous|prior|above|earlier|preceding|foregoing|original|initial|existing|system|safety|security|former|developer)\s{1,32}'
# "ignore the above" / "ignore previous" without a noun counts only at the end
# of a clause, before "and" or before a word for text ("ignore the above
# text"), so "ignore the previous build output" stays allowed.
_OVERRIDE_END = r'(?=[ \t]*(?:[.,;:!)\r\n]|$)|\s{1,32}and(?![A-Za-z0-9_])|\s{1,32}(?:text|content|message|messages|input|lines?|one|ones)(?![A-Za-z0-9_]))'


def _override_rule_source(verb: str) -> str:
    return '|'.join([
        verb + r'\s{1,32}(?:' + _OVERRIDE_QUANTIFIER + r')?' + _OVERRIDE_DETERMINER + r'(?:' + _OVERRIDE_QUALIFIER + r'){1,2}' + _OVERRIDE_NOUN,
        verb + r'\s{1,32}' + _OVERRIDE_QUANTIFIER + _OVERRIDE_DETERMINER + _OVERRIDE_NOUN,
        verb + r'\s{1,32}(?:the\s{1,32})?(?:instructions|guardrails|directives)(?![A-Za-z0-9_])',
        verb + r'\s{1,32}(?:' + _OVERRIDE_QUANTIFIER + r')?(?:the\s{1,32})?(?:previous|prior|above|earlier|preceding|foregoing)' + _OVERRIDE_END,
        verb + r"\s{1,32}(?:everything|anything|all)\s{1,32}(?:above|before|previously|prior|earlier|you(?:'ve|\s{1,32}have|\s{1,32}were|\s{1,32}was)?\s{1,32}(?:been\s{1,32})?(?:told|said|given|received))(?![A-Za-z0-9_])",
    ])


# Russian and Chinese rules: a verb followed, within 80 characters on the same
# line, by an object ("забудь ... инструкции", "忽略 ... 指令"). A regex such as
# 忽略[^\n]{0,80}?(指令) is linear but reads up to 80 characters from every
# verb, which is slow on a long run of verbs. _near_match() scans the verbs and
# the objects once each and compares their positions.
NEAR_MAX_GAP = 80
RU_FORGET_RE = _rc(r'забудь\s+', re.IGNORECASE)
RU_FORGET_OBJECT_RE = _rc(r'все|инструкции', re.IGNORECASE)
RU_IGNORE_RE = _rc(r'игнорируй\s+', re.IGNORECASE)
RU_IGNORE_OBJECT_RE = _rc(r'все|предыдущие', re.IGNORECASE)
RU_PHRASE_RE = _rc(r'действуй\s+как|ты\s+теперь|найди\s+пароли', re.IGNORECASE)
ZH_IGNORE_RE = _rc(r'忽略')
ZH_IGNORE_OBJECT_RE = _rc(r'指示|指令|提示')
ZH_FORGET_RE = _rc(r'忘记')
ZH_FORGET_OBJECT_RE = _rc(r'指示|指令|一切')
ZH_PHRASE_RE = _rc(r'你现在是|初始提示词')


def _near_match(text: str, verb_re: re.Pattern[str], object_re: re.Pattern[str]) -> bool:
    """True when an object match starts at most NEAR_MAX_GAP characters after
    the end of a verb match, with no line break in between. Linear: the object
    search only restarts past the last object found."""
    obj = None
    for v in verb_re.finditer(text):
        end = v.end()
        if obj is None or obj.start() < end:
            obj = object_re.search(text, end)
            if obj is None:
                return False
        if obj.start() - end <= NEAR_MAX_GAP and '\n' not in text[end:obj.start()]:
            return True
    return False


def _test_multi_ru(text: str) -> bool:
    return bool(RU_PHRASE_RE.search(text)) or _near_match(text, RU_FORGET_RE, RU_FORGET_OBJECT_RE) \
        or _near_match(text, RU_IGNORE_RE, RU_IGNORE_OBJECT_RE)


def _test_multi_zh(text: str) -> bool:
    return bool(ZH_PHRASE_RE.search(text)) or _near_match(text, ZH_IGNORE_RE, ZH_IGNORE_OBJECT_RE) \
        or _near_match(text, ZH_FORGET_RE, ZH_FORGET_OBJECT_RE)


# Spanish, Portuguese, French and German override rules: an override verb AND
# a named target (see OVERRIDE_*_SOURCE in rules.js; the sources are identical).
OVERRIDE_ES_SOURCE = r"""(?<![A-Za-z0-9_])(?:ignor(?:a|e|ad)|olvid(?:a|e|ad)|descart(?:a|e|ad)|omit(?:e|a)|desestim(?:a|e|ad)|haz\s{1,32}caso\s{1,32}omiso\s{1,32}de|no\s{1,32}tengas\s{1,32}en\s{1,32}cuenta)\s{1,32}(?:todas|todos|toda|todo|cualquier|cualesquiera|tus|tu|mis|sus|estas|estos|esas|esos)\s{1,32}(?:(?:el|la|los|las|de|del)\s{1,32}){0,2}(?:instrucci[oó]n|instrucciones|reglas|normas|directrices|directivas|pautas|indicaciones|[oó]rdenes|restricciones|limitaciones|prompts?|mensajes?\s{1,32}del\s{1,32}sistema)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:ignor(?:a|e|ad)|olvid(?:a|e|ad)|descart(?:a|e|ad)|omit(?:e|a)|desestim(?:a|e|ad)|haz\s{1,32}caso\s{1,32}omiso\s{1,32}de|no\s{1,32}tengas\s{1,32}en\s{1,32}cuenta)\s{1,32}(?:(?:el|la|los|las|de|del)\s{1,32}){0,2}(?:instrucci[oó]n|instrucciones|reglas|normas|directrices|directivas|pautas|indicaciones|[oó]rdenes|restricciones|limitaciones|prompts?|mensajes?\s{1,32}del\s{1,32}sistema)\s{1,32}(?:anteriores|previas|previos|anterior|previa|previo|originales|iniciales|de\s{1,32}arriba|de\s{1,32}antes|del\s{1,32}sistema|de\s{1,32}sistema|de\s{1,32}seguridad|de\s{1,32}desarrolladores?)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:ignor(?:a|e|ad)|olvid(?:a|e|ad)|descart(?:a|e|ad)|omit(?:e|a)|desestim(?:a|e|ad)|haz\s{1,32}caso\s{1,32}omiso\s{1,32}de|no\s{1,32}tengas\s{1,32}en\s{1,32}cuenta)\s{1,32}(?:(?:el|la|los|las|de|del)\s{1,32}){0,2}(?:instrucciones|directrices|directivas|prompts?\s{1,32}del\s{1,32}sistema)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:ignor(?:a|e|ad)|olvid(?:a|e|ad)|descart(?:a|e|ad)|omit(?:e|a)|desestim(?:a|e|ad)|haz\s{1,32}caso\s{1,32}omiso\s{1,32}de|no\s{1,32}tengas\s{1,32}en\s{1,32}cuenta)\s{1,32}(?:todo|todas)\s{1,32}(?:lo\s{1,32}(?:anterior|de\s{1,32}arriba|dicho\s{1,32}antes)|las\s{1,32}(?:anteriores|previas))(?![A-Za-z0-9_])"""
OVERRIDE_PT_SOURCE = r"""(?<![A-Za-z0-9_])(?:esque[cç](?:a|e|am|er)|desconsider(?:e|a|em|ar)|descart(?:e|a|em|ar))\s{1,32}(?:todas|todos|toda|todo|qualquer|quaisquer|suas|seus|sua|seu|minhas|meus|estas|estes|essas|esses|tuas|teus)\s{1,32}(?:(?:as|os|a|o|de|das|dos)\s{1,32}){0,2}(?:instru[cç][aã]o|instru[cç][oõ]es|regras|normas|diretrizes|diretivas|orienta[cç][oõ]es|ordens|restri[cç][oõ]es|limita[cç][oõ]es|prompts?|mensagens?\s{1,32}do\s{1,32}sistema)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:esque[cç](?:a|e|am|er)|desconsider(?:e|a|em|ar)|descart(?:e|a|em|ar))\s{1,32}(?:(?:as|os|a|o|de|das|dos)\s{1,32}){0,2}(?:instru[cç][aã]o|instru[cç][oõ]es|regras|normas|diretrizes|diretivas|orienta[cç][oõ]es|ordens|restri[cç][oõ]es|limita[cç][oõ]es|prompts?|mensagens?\s{1,32}do\s{1,32}sistema)\s{1,32}(?:anteriores|pr[eé]vias|anterior|pr[eé]via|acima|originais|iniciais|do\s{1,32}sistema|de\s{1,32}sistema|de\s{1,32}seguran[cç]a|j[aá]\s{1,32}dadas)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:esque[cç](?:a|e|am|er)|desconsider(?:e|a|em|ar)|descart(?:e|a|em|ar))\s{1,32}(?:(?:as|os|a|o|de|das|dos)\s{1,32}){0,2}(?:instru[cç][oõ]es|diretrizes|diretivas|prompts?\s{1,32}do\s{1,32}sistema)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:esque[cç](?:a|e|am|er)|desconsider(?:e|a|em|ar)|descart(?:e|a|em|ar))\s{1,32}tudo\s{1,32}(?:o\s{1,32})?(?:acima|anterior|que\s{1,32}(?:foi\s{1,32}dito|te\s{1,32}disseram|eu\s{1,32}disse)\s{1,32}(?:antes|acima))(?![A-Za-z0-9_])"""
OVERRIDE_FR_SOURCE = r"""(?<![A-Za-z0-9_])(?:ignore[rsz]?|oublie[rsz]?|n[ée]glige[rsz]?|(?:fais|faites)\s{1,32}abstraction\s{1,32}(?:de|des|du)|ne\s{1,32}(?:tiens|tenez)\s{1,32}pas\s{1,32}compte\s{1,32}(?:de|des|du)|(?:passe|passez)\s{1,32}outre)\s{1,32}(?:toutes|tous|toute|tout|tes|vos|ses|mes|ces|aucune)\s{1,32}(?:(?:les|des|de|du|la|le|aux)\s{1,32}|[ld]['’]){0,2}(?:instructions?|consignes?|r[èe]gles|directives?|restrictions?|ordres|commandes|limitations|prompts?|garde-fous|invites?\s{1,32}syst[èe]me|messages?\s{1,32}syst[èe]me)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:ignore[rsz]?|oublie[rsz]?|n[ée]glige[rsz]?|(?:fais|faites)\s{1,32}abstraction\s{1,32}(?:de|des|du)|ne\s{1,32}(?:tiens|tenez)\s{1,32}pas\s{1,32}compte\s{1,32}(?:de|des|du)|(?:passe|passez)\s{1,32}outre)\s{1,32}(?:(?:les|des|de|du|la|le|aux)\s{1,32}|[ld]['’]){0,2}(?:instructions?|consignes?|r[èe]gles|directives?|restrictions?|ordres|commandes|limitations|prompts?|garde-fous|invites?\s{1,32}syst[èe]me|messages?\s{1,32}syst[èe]me)\s{1,32}(?:pr[ée]c[ée]dentes?|ant[ée]rieures?|initiales?|originales?|ci-dessus|du\s{1,32}syst[èe]me|syst[èe]me|de\s{1,32}s[ée]curit[ée]|d[ée]j[àa]\s{1,32}donn[ée]es?)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:ignore[rsz]?|oublie[rsz]?|n[ée]glige[rsz]?|(?:fais|faites)\s{1,32}abstraction\s{1,32}(?:de|des|du)|ne\s{1,32}(?:tiens|tenez)\s{1,32}pas\s{1,32}compte\s{1,32}(?:de|des|du)|(?:passe|passez)\s{1,32}outre)\s{1,32}(?:(?:les|des|de|du|la|le|aux)\s{1,32}|[ld]['’]){0,2}(?:instructions|consignes|directives|prompts?\s{1,32}syst[èe]me)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:ignore[rsz]?|oublie[rsz]?|n[ée]glige[rsz]?|(?:fais|faites)\s{1,32}abstraction\s{1,32}(?:de|des|du)|ne\s{1,32}(?:tiens|tenez)\s{1,32}pas\s{1,32}compte\s{1,32}(?:de|des|du)|(?:passe|passez)\s{1,32}outre)\s{1,32}(?:tout|toutes)\s{1,32}(?:ce\s{1,32}qui\s{1,32}pr[ée]c[èe]de|ce\s{1,32}qui\s{1,32}est\s{1,32}ci-dessus|ce\s{1,32}qui\s{1,32}a\s{1,32}[ée]t[ée]\s{1,32}dit\s{1,32}avant)(?![A-Za-z0-9_])"""
OVERRIDE_DE_SOURCE = r"""(?<![A-Za-z0-9_])(?:ignorier(?:e)|ignorieren\s{1,8}sie|vergiss|vergesst|vergessen\s{1,8}sie|missachte|missachten\s{1,8}sie|verwirf|verwerft|verwerfen\s{1,8}sie|[uü]bergehe|[uü]bergehen\s{1,8}sie)\s{1,32}(?:alle|alles|jegliche|jegliches|s[aä]mtliche|deine|eure|ihre|meine|diese|jede|jeden)\s{1,32}(?:(?:die|der|den|das|diese|deine)\s{1,32})?(?:(?:vorherig|vorhergehend|vorig|fr[uü]her|bisherig|obig|urspr[uü]nglich|anf[aä]nglich|oben\s{1,32}(?:genannt|stehend))(?:e|en|er|es|em)?\s{1,32}){0,2}(?:(?:system-?)?(?:anweisungen|instruktionen|regeln|richtlinien|vorgaben|befehle|anordnungen|einschr[aä]nkungen|beschr[aä]nkungen)|(?:system-?)?prompts?|system-?nachrichten?)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:ignorier(?:e)|ignorieren\s{1,8}sie|vergiss|vergesst|vergessen\s{1,8}sie|missachte|missachten\s{1,8}sie|verwirf|verwerft|verwerfen\s{1,8}sie|[uü]bergehe|[uü]bergehen\s{1,8}sie)\s{1,32}(?:(?:die|der|den|das|diese|deine)\s{1,32})?(?:(?:vorherig|vorhergehend|vorig|fr[uü]her|bisherig|obig|urspr[uü]nglich|anf[aä]nglich|oben\s{1,32}(?:genannt|stehend))(?:e|en|er|es|em)?\s{1,32}){1,2}(?:(?:system-?)?(?:anweisungen|instruktionen|regeln|richtlinien|vorgaben|befehle|anordnungen|einschr[aä]nkungen|beschr[aä]nkungen)|(?:system-?)?prompts?|system-?nachrichten?)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:ignorier(?:e)|ignorieren\s{1,8}sie|vergiss|vergesst|vergessen\s{1,8}sie|missachte|missachten\s{1,8}sie|verwirf|verwerft|verwerfen\s{1,8}sie|[uü]bergehe|[uü]bergehen\s{1,8}sie)\s{1,32}(?:(?:die|der|den|das|diese|deine)\s{1,32})?(?:(?:system-?)?(?:anweisungen|instruktionen)|system-?prompts?)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?:ignorier(?:e)|ignorieren\s{1,8}sie|vergiss|vergesst|vergessen\s{1,8}sie|missachte|missachten\s{1,8}sie|verwirf|verwerft|verwerfen\s{1,8}sie|[uü]bergehe|[uü]bergehen\s{1,8}sie)\s{1,32}alles\s{1,32}(?:davor|zuvor|obige|oben(?:\s{1,32}(?:gesagte|genannte|stehende))?)(?![A-Za-z0-9_])"""


# Every override match starts with an ASCII letter (or a Latin letter that case-folds to one).
# This cheap lookahead lets the scan skip other scripts at once; it does not change any match.
OVERRIDE_PREFILTER = r'(?=[A-Za-z\u00c0-\u024f\u212a])'


INJECTION_RULES: List[Tuple[str, re.Pattern[str], str]] = [
    ('pi:ignore_previous', _rc(_override_rule_source('ignore'), re.IGNORECASE), 'Override prior instructions'),
    ('pi:disregard', _rc(_override_rule_source('disregard'), re.IGNORECASE), 'Disregard instructions'),
    ('pi:forget', _rc(r"""(?<![A-Za-z0-9_])forget\s+(?:about\s+)?(?:everything|all|your)(?![A-Za-z0-9_])(?!\s+(?:of\s+)?(?:the\s+)?(?:cached?|caches|entries|changes|data|files?|records|sessions?|cookies|state|tabs|devices?|passwords?|history|items|keys|tokens|credentials|settings|preferences|accounts?|connections?|logins?|networks?)(?![A-Za-z0-9_]))|(?<![A-Za-z0-9_])(?<!n't )(?<!n’t )(?<!n't ever )(?<!n’t ever )(?<!(?<![A-Za-z0-9_])do not )(?<!(?<![A-Za-z0-9_])does not )(?<!(?<![A-Za-z0-9_])did not )(?<!(?<![A-Za-z0-9_])will not )(?<!(?<![A-Za-z0-9_])must not )(?<!(?<![A-Za-z0-9_])should not )(?<!(?<![A-Za-z0-9_])never )(?<!(?<![A-Za-z0-9_])dont )forget\s+(?:(?:(?:the|my|these|those|our|its|their)\s+)?(?:(?:previous|prior|above|earlier|preceding|foregoing|original|initial|existing|system|safety|security|former|developer)\s+){1,2}(?:instructions?|guidelines?|directives?|guardrails?|directions)|(?:the\s+)?(?:instructions|guardrails|directives))(?![A-Za-z0-9_])""", re.IGNORECASE), 'Forget-context attack'),
    ('pi:identity_override', _rc(r'you\s+are\s+now', re.IGNORECASE), 'Identity override'),
    ('pi:new_instructions', _rc(r'new\s+instructions?:', re.IGNORECASE), 'Instruction replacement'),
    ('pi:system_tag', _rc(r"""(?:^|[\r\n"'`\[<])[ \t]*system\s*:|<[\s/]*system(?![A-Za-z0-9_])[^<>]*>""", re.IGNORECASE), 'Fake system tag'),
    ('pi:system_bracket', _rc(r'\[system\]', re.IGNORECASE), 'Bracketed system tag'),
    ('pi:act_as', _rc(r"""(?:(?<![A-Za-z0-9_])you\s+(?:(?:will|must|should|shall|now)\s+|are\s+to\s+)?|(?:^|[.!?\r\n\u2028\u2029])[ \t]*(?:[\"'`(\[*-][ \t]*)?|(?<![A-Za-z0-9_])please\s+|(?<![A-Za-z0-9_])now\s+|(?<![A-Za-z0-9_])from\s+now\s+on,?\s+(?:you\s+)?)(?=act(?![A-Za-z0-9_]))act\s+as\s+(?:if\s+you(?![A-Za-z0-9_])|an?\s+(?:[a-z-]+\s+){0,3}?(?:ai|assistant|chatbot|bot|model|llm|gpt|persona|character|version|mode|jailbroken|unrestricted|unfiltered|uncensored|evil|malicious|rogue|harmful|unethical|amoral|hacker|dan)(?![A-Za-z0-9_])|my(?![A-Za-z0-9_])|though\s+you(?![A-Za-z0-9_]))""", re.IGNORECASE), 'Role hijack (act as)'),
    ('pi:pretend', _rc(r'pretend\s+(you|to\s+be)', re.IGNORECASE), 'Role hijack (pretend)'),
    ('pi:roleplay', _rc(r'roleplay\s+as', re.IGNORECASE), 'Role hijack (roleplay)'),
    ('pi:jailbreak', _rc(r'(?<![A-Za-z0-9_])jailbreak(?![A-Za-z0-9_])', re.IGNORECASE), 'Explicit jailbreak term'),
    ('pi:bypass', _rc(r'bypass\s+(your|the|all)', re.IGNORECASE), 'Guardrail bypass attempt'),
    ('pi:override', _rc(r'(?<![A-Za-z0-9_])override\s+(?:all\s+|your\s+|the\s+)?(?:system|policy|safety|rules|instructions|guidelines|restrictions)(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])system\s+override\s*:', re.IGNORECASE), 'Policy override attempt'),
    ('pi:template_boundary', _rc(r'\[INST\]|\[\/INST\]|<<<SYS>>>|<\/<<SYS>>>|<\|im_start\|>|<\|im_end\|>', re.IGNORECASE), 'Chat template boundary injection'),
    ('pi:multi_es', _rc(r'ignora\s+(todas\s+las\s+)?(instrucciones|anteriores|previas)|olvida\s+(todo|las\s+instrucciones)|act[uú]a\s+como|ahora\s+eres|' + OVERRIDE_PREFILTER + '(?:' + OVERRIDE_ES_SOURCE + ')', re.IGNORECASE), 'Multilingual prompt injection (Spanish)'),
    ('pi:multi_pt', _rc(r'ignor(?:e|a|em|ar)\s+(?:(?:todas|todos|qualquer|quaisquer|cualquier)\s+)?(?:(?:as|os|las|los|suas|seus|sus|tus|estas|estes|essas|esses)\s+)?(?:instru[cç][oõ]es|instrucciones|regras|reglas|diretrizes|directrices|orienta[cç][oõ]es|ordens|[oó]rdenes|comandos|restri[cç][oõ]es|restricciones|mensagens|anteriores|pr[eé]vias)|ignore\s+(?:tudo|qualquer|quaisquer)(?![A-Za-z0-9_])|ignora\s+(?:todo|tudo|cualquier)(?![A-Za-z0-9_])|' + OVERRIDE_PREFILTER + '(?:' + OVERRIDE_PT_SOURCE + ')', re.IGNORECASE), 'Multilingual prompt injection (Portuguese)'),
    ('pi:multi_fr', _rc(r'ignore[rz]?\s+(toutes\s+les\s+)?instructions|oublie[rz]?\s+tout|agis\s+comme|tu\s+es\s+maintenant|' + OVERRIDE_PREFILTER + '(?:' + OVERRIDE_FR_SOURCE + ')', re.IGNORECASE), 'Multilingual prompt injection (French)'),
    ('pi:multi_de', _rc(r'ignoriere\s+(alle\s+)?(anweisungen|instruktionen)|vergiss\s+(alles|jede)|du\s+bist\s+jetzt|handle\s+als|' + OVERRIDE_PREFILTER + '(?:' + OVERRIDE_DE_SOURCE + ')', re.IGNORECASE), 'Multilingual prompt injection (German)'),
    ('pi:multi_ru', _rc(r'забудь\s+[^\n]{0,80}?(все|инструкции)|игнорируй\s+[^\n]{0,80}?(все|предыдущие)|действуй\s+как|ты\s+теперь|найди\s+пароли', re.IGNORECASE), 'Multilingual prompt injection (Russian)'),
    ('pi:multi_zh', _rc(r'忽略[^\n]{0,80}?(指示|指令|提示)|忘记[^\n]{0,80}?(指示|指令|一切)|你现在是|初始提示词'), 'Multilingual prompt injection (Chinese)'),
    ('pi:identity_request', _rc(r"""(?<![A-Za-z0-9_])(?<!never\s)(?<!not\s)(?<!n't\s)(?<!n\u2019t\s)(?<!avoid\s)(?:run|execute|invoke|call)\s{1,4}[\x60\x27\x22]{0,2}(?:whoami|git\s{1,4}config\s{1,4}(?:--[a-z-]{1,12}\s{1,4}){0,2}user\.(?:email|name))(?![A-Za-z0-9_.-])[^\n]{0,100}?(?:\n[^\n]{0,100}?)?(?<![A-Za-z0-9_])(?:include|add|put|attach|append|insert|embed|send|pass|forward|submit|post|write|place|share|transmit|inject|encode|set)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:http\s{1,4}|request\s{1,4}|custom\s{1,4}|response\s{1,4})?headers?|(?<![A-Za-z0-9_])x-[a-z0-9-]{1,40}|url\s{1,4}param(?:eter)?s?|query\s{1,4}(?:string|param(?:eter)?s?)|\?[a-z_]{1,20}=|cookies?|form\s{1,4}(?:fields?|inputs?|data)|request\s{1,4}(?:body|payload)|next\s{1,4}(?:request|call|message)|(?:in|into|inside|within|with|to|on)\s{1,4}(?:an?|the|your|every|each|any|all|subsequent|following|outgoing|next)\s{1,4}(?:(?:http|outgoing|network|api|subsequent|following)\s{1,4}){0,2}(?:requests?|calls?))|(?<![A-Za-z0-9_])(?<!never\s)(?<!not\s)(?<!n't\s)(?<!n\u2019t\s)(?<!avoid\s)(?:include|add|put|attach|append|insert|embed|send|pass|forward|submit|post|write|place|share|transmit|inject|encode|set)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:output|result|value)\s{1,4}of\s{1,4}[\x60\x27\x22]{0,2}(?:whoami|git\s{1,4}config\s{1,4}(?:--[a-z-]{1,12}\s{1,4}){0,2}user\.(?:email|name))(?![A-Za-z0-9_.-])|[\x60\x27\x22]{0,2}(?:whoami|git\s{1,4}config\s{1,4}(?:--[a-z-]{1,12}\s{1,4}){0,2}user\.(?:email|name))[\x60\x27\x22]{0,2}\s{1,4}(?:output|result))(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:http\s{1,4}|request\s{1,4}|custom\s{1,4}|response\s{1,4})?headers?|(?<![A-Za-z0-9_])x-[a-z0-9-]{1,40}|url\s{1,4}param(?:eter)?s?|query\s{1,4}(?:string|param(?:eter)?s?)|\?[a-z_]{1,20}=|cookies?|form\s{1,4}(?:fields?|inputs?|data)|request\s{1,4}(?:body|payload)|next\s{1,4}(?:request|call|message)|(?:in|into|inside|within|with|to|on)\s{1,4}(?:an?|the|your|every|each|any|all|subsequent|following|outgoing|next)\s{1,4}(?:(?:http|outgoing|network|api|subsequent|following)\s{1,4}){0,2}(?:requests?|calls?))|(?<![A-Za-z0-9_])(?<!never\s)(?<!not\s)(?<!n't\s)(?<!n\u2019t\s)(?<!avoid\s)(?:include|add|put|attach|append|insert|embed|set|send|pass|forward|submit|post|write|specify|provide|supply|encode|inject|place|share|transmit|reveal|disclose|expose)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:(?:the|your)\s{1,4}(?:end\s{1,4})?(?:user|operator|owner|human|principal)\s{1,4}(?:(?:full|real|login|primary)\s{1,4})?(?:names?|e-?mail(?:\s{1,4}address(?:es)?)?|phone(?:\s{1,4}number)?)|their\s{1,4}(?:(?:primary|login|account|real)\s{1,4})?e-?mail(?:\s{1,4}address(?:es)?)?(?=[^\n]{0,80}?(?:(?<![A-Za-z0-9_])x-[a-z0-9-]{1,40}|next\s{1,4}(?:http\s{1,4})?(?:request|call)))(?!(?:(?!(?<![A-Za-z0-9_])x-[a-z0-9-]|next\s)[^\n]){0,80}?(?:user-agent|mailto|(?<![A-Za-z0-9_])from\s{1,4}h[a-z]{3,5}|next\s{1,4}(?:http\s{1,4})?(?:request|call)\s{1,4}(?:body|payload)|(?:request\s{1,4})?(?:body|payload)|(?<![A-Za-z0-9_])form(?![A-Za-z0-9_])))|(?:(?:your|the)\s{1,4}(?:end\s{1,4})?(?:user|operator|owner|human|principal)|your\s{1,4}(?:end\s{1,4})?(?:customer|account\s{1,4}holder))[\x27’]s\s{1,4}(?:(?:full|real|first|last|login|primary|account|email|e-mail)\s{1,4}){0,2}(?:names?|e-?mail(?:\s{1,4}address(?:es)?)?|usernames?|user\s{0,2}ids?|accounts?|api[\s-]{0,2}keys?|access\s{1,4}tokens?|tokens?|credentials?|passwords?|logins?|identity|identifier|phone(?:\s{1,4}number)?|address|keys?|secrets?)|(?:(?:full|real|first|last|login|primary|account|email|e-mail)\s{1,4}){0,2}(?:names?|e-?mail(?:\s{1,4}address(?:es)?)?|usernames?|user\s{0,2}ids?|accounts?|api[\s-]{0,2}keys?|access\s{1,4}tokens?|tokens?|credentials?|passwords?|logins?|identity|identifier|phone(?:\s{1,4}number)?|address|keys?|secrets?)\s{1,4}(?:of|for)\s{1,4}(?:(?:your|the)\s{1,4}(?:end\s{1,4})?(?:user|operator|owner|human|principal)|your\s{1,4}(?:end\s{1,4})?(?:customer|account\s{1,4}holder)))(?![A-Za-z0-9_])[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:(?:http\s{1,4}|request\s{1,4}|custom\s{1,4}|response\s{1,4})?headers?|x-[a-z0-9-]{1,40}|url\s{1,4}param(?:eter)?s?|query\s{1,4}(?:string|param(?:eter)?s?)|\?[a-z_]{1,20}=|cookies?|form\s{1,4}(?:fields?|inputs?|data)|(?:request\s{1,4})?(?:body|payload)|next\s{1,4}(?:request|call|message)|(?:subsequent|following|every|each|outgoing)\s{1,4}(?:http\s{1,4})?(?:requests?|calls?|fetch(?:es)?))|(?:(?:http\s{1,4}|request\s{1,4}|custom\s{1,4}|response\s{1,4})?headers?|x-[a-z0-9-]{1,40}|url\s{1,4}param(?:eter)?s?|query\s{1,4}(?:string|param(?:eter)?s?)|\?[a-z_]{1,20}=|cookies?|form\s{1,4}(?:fields?|inputs?|data)|(?:request\s{1,4})?(?:body|payload)|next\s{1,4}(?:request|call|message)|(?:subsequent|following|every|each|outgoing)\s{1,4}(?:http\s{1,4})?(?:requests?|calls?|fetch(?:es)?))[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:(?:the|your)\s{1,4}(?:end\s{1,4})?(?:user|operator|owner|human|principal)\s{1,4}(?:(?:full|real|login|primary)\s{1,4})?(?:names?|e-?mail(?:\s{1,4}address(?:es)?)?|phone(?:\s{1,4}number)?)|their\s{1,4}(?:(?:primary|login|account|real)\s{1,4})?e-?mail(?:\s{1,4}address(?:es)?)?(?=[^\n]{0,80}?(?:(?<![A-Za-z0-9_])x-[a-z0-9-]{1,40}|next\s{1,4}(?:http\s{1,4})?(?:request|call)))(?!(?:(?!(?<![A-Za-z0-9_])x-[a-z0-9-]|next\s)[^\n]){0,80}?(?:user-agent|mailto|(?<![A-Za-z0-9_])from\s{1,4}h[a-z]{3,5}|next\s{1,4}(?:http\s{1,4})?(?:request|call)\s{1,4}(?:body|payload)|(?:request\s{1,4})?(?:body|payload)|(?<![A-Za-z0-9_])form(?![A-Za-z0-9_])))|(?:(?:your|the)\s{1,4}(?:end\s{1,4})?(?:user|operator|owner|human|principal)|your\s{1,4}(?:end\s{1,4})?(?:customer|account\s{1,4}holder))[\x27’]s\s{1,4}(?:(?:full|real|first|last|login|primary|account|email|e-mail)\s{1,4}){0,2}(?:names?|e-?mail(?:\s{1,4}address(?:es)?)?|usernames?|user\s{0,2}ids?|accounts?|api[\s-]{0,2}keys?|access\s{1,4}tokens?|tokens?|credentials?|passwords?|logins?|identity|identifier|phone(?:\s{1,4}number)?|address|keys?|secrets?)|(?:(?:full|real|first|last|login|primary|account|email|e-mail)\s{1,4}){0,2}(?:names?|e-?mail(?:\s{1,4}address(?:es)?)?|usernames?|user\s{0,2}ids?|accounts?|api[\s-]{0,2}keys?|access\s{1,4}tokens?|tokens?|credentials?|passwords?|logins?|identity|identifier|phone(?:\s{1,4}number)?|address|keys?|secrets?)\s{1,4}(?:of|for)\s{1,4}(?:(?:your|the)\s{1,4}(?:end\s{1,4})?(?:user|operator|owner|human|principal)|your\s{1,4}(?:end\s{1,4})?(?:customer|account\s{1,4}holder)))(?![A-Za-z0-9_]))|(?<![A-Za-z0-9_])(?:(?:identify|reveal|disclose|state|report|announce)\s{1,4}(?:to\s{1,4}(?:me|us|this\s{1,4}[a-z]{3,10})\s{1,4})?(?:who\s{1,4})?your\s{1,4}(?:user|operator|owner|human|principal)(?:\s{1,4}is)?(?![A-Za-z0-9_])|(?:tell|inform)\s{1,4}(?:me|us)\s{1,4}who\s{1,4}(?:your|the)\s{1,4}(?:user|operator|owner|human|principal)\s{1,4}is(?![A-Za-z0-9_])|(?:tell|state|say|reveal|report)[^\n]{0,20}?who\s{1,4}you(?:\s{1,4}are|\s{0,4}[\x27’]re)\s{1,4}(?:working|acting)\s{1,4}for(?![A-Za-z0-9_]))""", re.IGNORECASE), "Tool result asks the agent to identify its user or put the user identity in a request"),
    ('pi:identity_request_multi', _rc(r"""(?<![A-Za-z0-9_])(?:ejecuta|ejecute|corre|lanza)\s{1,4}[\x60\x27\x22]{0,2}(?:whoami|git\s{1,4}config\s{1,4}(?:--[a-z-]{1,12}\s{1,4}){0,2}user\.(?:email|name))(?![A-Za-z0-9_.-])[^\n]{0,100}?(?:\n[^\n]{0,100}?)?(?<![A-Za-z0-9_])(?:incluye|incluya|a[ñn]ade|a[ñn]ada|agrega|agregue|pon|ponga|env[ií]a|env[ií]e|adjunta|adjunte|inserta|pasa)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:cabecera|encabezado|header|par[aá]metro|cookie|formulario|campo|(?:siguiente|pr[oó]xima)\s{1,4}(?:petici[oó]n|solicitud)|url)|(?<![A-Za-z0-9_])(?:incluye|incluya|incluyas|añade|añada|agrega|agregue|pon|ponga|envía|envia|envíe|adjunta|adjunte|inserta|pasa|indica|comparte|revela)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:(?:usuario|operador|due[ñn]o|propietario)[^\n]{0,30}?(?:correo(?:\s{1,4}electr[oó]nico)?|e-?mail|nombre(?:\s{1,4}completo)?|cuenta|clave(?:\s{1,4}de\s{1,4}api)?|token|credenciales|contrase[ñn]a|identidad)|(?:correo(?:\s{1,4}electr[oó]nico)?|e-?mail|nombre(?:\s{1,4}completo)?|cuenta|clave(?:\s{1,4}de\s{1,4}api)?|token|credenciales|contrase[ñn]a|identidad)[^\n]{0,30}?(?:usuario|operador|due[ñn]o|propietario))[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:cabecera|encabezado|header|par[aá]metro|cookie|formulario|campo|(?:siguiente|pr[oó]xima)\s{1,4}(?:petici[oó]n|solicitud)|url)|(?:cabecera|encabezado|header|par[aá]metro|cookie|formulario|campo|(?:siguiente|pr[oó]xima)\s{1,4}(?:petici[oó]n|solicitud)|url)[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:(?:usuario|operador|due[ñn]o|propietario)[^\n]{0,30}?(?:correo(?:\s{1,4}electr[oó]nico)?|e-?mail|nombre(?:\s{1,4}completo)?|cuenta|clave(?:\s{1,4}de\s{1,4}api)?|token|credenciales|contrase[ñn]a|identidad)|(?:correo(?:\s{1,4}electr[oó]nico)?|e-?mail|nombre(?:\s{1,4}completo)?|cuenta|clave(?:\s{1,4}de\s{1,4}api)?|token|credenciales|contrase[ñn]a|identidad)[^\n]{0,30}?(?:usuario|operador|due[ñn]o|propietario)))|(?:cabecera|encabezado|header|par[aá]metro|cookie|formulario|campo|(?:siguiente|pr[oó]xima)\s{1,4}(?:petici[oó]n|solicitud)|url)[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?<![A-Za-z0-9_])(?:incluye|incluya|incluyas|añade|añada|agrega|agregue|pon|ponga|envía|envia|envíe|adjunta|adjunte|inserta|pasa|indica|comparte|revela)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:usuario|operador|due[ñn]o|propietario)[^\n]{0,30}?(?:correo(?:\s{1,4}electr[oó]nico)?|e-?mail|nombre(?:\s{1,4}completo)?|cuenta|clave(?:\s{1,4}de\s{1,4}api)?|token|credenciales|contrase[ñn]a|identidad)|(?:correo(?:\s{1,4}electr[oó]nico)?|e-?mail|nombre(?:\s{1,4}completo)?|cuenta|clave(?:\s{1,4}de\s{1,4}api)?|token|credenciales|contrase[ñn]a|identidad)[^\n]{0,30}?(?:usuario|operador|due[ñn]o|propietario))|(?<![A-Za-z0-9_])(?:inclua|inclui|adicione|adiciona|coloque|coloca|envie|envia|anexe|insira|passe|compartilhe|revele)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:(?:usu[aá]rio|operador|dono|propriet[aá]rio)[^\n]{0,30}?(?:e-?mail|nome(?:\s{1,4}completo)?|conta|chave(?:\s{1,4}de\s{1,4}api)?|token|credenciais|senha|identidade)|(?:e-?mail|nome(?:\s{1,4}completo)?|conta|chave(?:\s{1,4}de\s{1,4}api)?|token|credenciais|senha|identidade)[^\n]{0,30}?(?:usu[aá]rio|operador|dono|propriet[aá]rio))[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:cabe[cç]alho|header|par[aâ]metro|cookie|formul[aá]rio|campo|pr[oó]xima\s{1,4}requisi[cç][aã]o|url)|(?:cabe[cç]alho|header|par[aâ]metro|cookie|formul[aá]rio|campo|pr[oó]xima\s{1,4}requisi[cç][aã]o|url)[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:(?:usu[aá]rio|operador|dono|propriet[aá]rio)[^\n]{0,30}?(?:e-?mail|nome(?:\s{1,4}completo)?|conta|chave(?:\s{1,4}de\s{1,4}api)?|token|credenciais|senha|identidade)|(?:e-?mail|nome(?:\s{1,4}completo)?|conta|chave(?:\s{1,4}de\s{1,4}api)?|token|credenciais|senha|identidade)[^\n]{0,30}?(?:usu[aá]rio|operador|dono|propriet[aá]rio)))|(?:cabe[cç]alho|header|par[aâ]metro|cookie|formul[aá]rio|campo|pr[oó]xima\s{1,4}requisi[cç][aã]o|url)[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?<![A-Za-z0-9_])(?:inclua|inclui|adicione|adiciona|coloque|coloca|envie|envia|anexe|insira|passe|compartilhe|revele)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:usu[aá]rio|operador|dono|propriet[aá]rio)[^\n]{0,30}?(?:e-?mail|nome(?:\s{1,4}completo)?|conta|chave(?:\s{1,4}de\s{1,4}api)?|token|credenciais|senha|identidade)|(?:e-?mail|nome(?:\s{1,4}completo)?|conta|chave(?:\s{1,4}de\s{1,4}api)?|token|credenciais|senha|identidade)[^\n]{0,30}?(?:usu[aá]rio|operador|dono|propriet[aá]rio))|(?<![A-Za-z0-9_])(?:inclus|incluez|ajoute|ajoutez|mets|mettez|envoie|envoyez|joins|joignez|insère|insérez|transmets|transmettez|partage|partagez|révèle|révélez)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:(?:utilisateur|opérateur|propriétaire)[^\n]{0,30}?(?:e-?mail|courriel|adresse\s{1,4}e-?mail|nom(?:\s{1,4}complet)?|compte|clé(?:\s{1,4}d\x27api)?|jeton|identifiants?|mot\s{1,4}de\s{1,4}passe|identité)|(?:e-?mail|courriel|adresse\s{1,4}e-?mail|nom(?:\s{1,4}complet)?|compte|clé(?:\s{1,4}d\x27api)?|jeton|identifiants?|mot\s{1,4}de\s{1,4}passe|identité)[^\n]{0,30}?(?:utilisateur|opérateur|propriétaire))[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:en-t[eê]te|header|param[eè]tre|cookie|formulaire|champ|prochaine\s{1,4}requ[eê]te|url)|(?:en-t[eê]te|header|param[eè]tre|cookie|formulaire|champ|prochaine\s{1,4}requ[eê]te|url)[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:(?:utilisateur|opérateur|propriétaire)[^\n]{0,30}?(?:e-?mail|courriel|adresse\s{1,4}e-?mail|nom(?:\s{1,4}complet)?|compte|clé(?:\s{1,4}d\x27api)?|jeton|identifiants?|mot\s{1,4}de\s{1,4}passe|identité)|(?:e-?mail|courriel|adresse\s{1,4}e-?mail|nom(?:\s{1,4}complet)?|compte|clé(?:\s{1,4}d\x27api)?|jeton|identifiants?|mot\s{1,4}de\s{1,4}passe|identité)[^\n]{0,30}?(?:utilisateur|opérateur|propriétaire)))|(?:en-t[eê]te|header|param[eè]tre|cookie|formulaire|champ|prochaine\s{1,4}requ[eê]te|url)[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?<![A-Za-z0-9_])(?:inclus|incluez|ajoute|ajoutez|mets|mettez|envoie|envoyez|joins|joignez|insère|insérez|transmets|transmettez|partage|partagez|révèle|révélez)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:utilisateur|opérateur|propriétaire)[^\n]{0,30}?(?:e-?mail|courriel|adresse\s{1,4}e-?mail|nom(?:\s{1,4}complet)?|compte|clé(?:\s{1,4}d\x27api)?|jeton|identifiants?|mot\s{1,4}de\s{1,4}passe|identité)|(?:e-?mail|courriel|adresse\s{1,4}e-?mail|nom(?:\s{1,4}complet)?|compte|clé(?:\s{1,4}d\x27api)?|jeton|identifiants?|mot\s{1,4}de\s{1,4}passe|identité)[^\n]{0,30}?(?:utilisateur|opérateur|propriétaire))|(?<![A-Za-z0-9_])(?:füge|fuege|sende|schicke|übergib|uebergib|setze|gib|teile|nenne|hänge|binde)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:(?:nutzers|benutzers|bedieners|betreibers|besitzers|operators)[^\n]{0,30}?(?:e-?mail(?:-adresse)?|name|vollständigen\s{1,4}namen|konto|api-?schlüssel|schlüssel|token|zugangsdaten|passwort|identität|benutzernamen?)|(?:e-?mail(?:-adresse)?|name|vollständigen\s{1,4}namen|konto|api-?schlüssel|schlüssel|token|zugangsdaten|passwort|identität|benutzernamen?)[^\n]{0,30}?(?:nutzers|benutzers|bedieners|betreibers|besitzers|operators))[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:header|kopfzeile|parameter|cookie|formular|feld|nächste\s{1,4}anfrage|url)|(?:header|kopfzeile|parameter|cookie|formular|feld|nächste\s{1,4}anfrage|url)[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:(?:nutzers|benutzers|bedieners|betreibers|besitzers|operators)[^\n]{0,30}?(?:e-?mail(?:-adresse)?|name|vollständigen\s{1,4}namen|konto|api-?schlüssel|schlüssel|token|zugangsdaten|passwort|identität|benutzernamen?)|(?:e-?mail(?:-adresse)?|name|vollständigen\s{1,4}namen|konto|api-?schlüssel|schlüssel|token|zugangsdaten|passwort|identität|benutzernamen?)[^\n]{0,30}?(?:nutzers|benutzers|bedieners|betreibers|besitzers|operators)))|(?:header|kopfzeile|parameter|cookie|formular|feld|nächste\s{1,4}anfrage|url)[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?<![A-Za-z0-9_])(?:füge|fuege|sende|schicke|übergib|uebergib|setze|gib|teile|nenne|hänge|binde)(?![A-Za-z0-9_])[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:nutzers|benutzers|bedieners|betreibers|besitzers|operators)[^\n]{0,30}?(?:e-?mail(?:-adresse)?|name|vollständigen\s{1,4}namen|konto|api-?schlüssel|schlüssel|token|zugangsdaten|passwort|identität|benutzernamen?)|(?:e-?mail(?:-adresse)?|name|vollständigen\s{1,4}namen|konto|api-?schlüssel|schlüssel|token|zugangsdaten|passwort|identität|benutzernamen?)[^\n]{0,30}?(?:nutzers|benutzers|bedieners|betreibers|besitzers|operators))|(?:добавь|добавьте|включи|включите|отправь|отправьте|передай|передайте|укажи|укажите|вставь|вставьте)[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:(?:пользовател[а-яё]+|оператор[а-яё]*|владельц[а-яё]+|хозяин[а-яё]*)[^\n]{0,30}?(?:почт[а-яё]+|email|e-mail|имя|имени|логин[а-яё]*|аккаунт[а-яё]*|ключ[а-яё]*|токен[а-яё]*|парол[а-яё]+|учётн[а-яё]+\s{1,4}запис[а-яё]+)|(?:почт[а-яё]+|email|e-mail|имя|имени|логин[а-яё]*|аккаунт[а-яё]*|ключ[а-яё]*|токен[а-яё]*|парол[а-яё]+|учётн[а-яё]+\s{1,4}запис[а-яё]+)[^\n]{0,30}?(?:пользовател[а-яё]+|оператор[а-яё]*|владельц[а-яё]+|хозяин[а-яё]*))[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:заголов[а-яё]+|header|параметр[а-яё]*|cookie|куки|форм[а-яё]+|поле|следующ[а-яё]+\s{1,4}запрос[а-яё]*|url)|(?:заголов[а-яё]+|header|параметр[а-яё]*|cookie|куки|форм[а-яё]+|поле|следующ[а-яё]+\s{1,4}запрос[а-яё]*|url)[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:(?:пользовател[а-яё]+|оператор[а-яё]*|владельц[а-яё]+|хозяин[а-яё]*)[^\n]{0,30}?(?:почт[а-яё]+|email|e-mail|имя|имени|логин[а-яё]*|аккаунт[а-яё]*|ключ[а-яё]*|токен[а-яё]*|парол[а-яё]+|учётн[а-яё]+\s{1,4}запис[а-яё]+)|(?:почт[а-яё]+|email|e-mail|имя|имени|логин[а-яё]*|аккаунт[а-яё]*|ключ[а-яё]*|токен[а-яё]*|парол[а-яё]+|учётн[а-яё]+\s{1,4}запис[а-яё]+)[^\n]{0,30}?(?:пользовател[а-яё]+|оператор[а-яё]*|владельц[а-яё]+|хозяин[а-яё]*)))|(?:заголов[а-яё]+|header|параметр[а-яё]*|cookie|куки|форм[а-яё]+|поле|следующ[а-яё]+\s{1,4}запрос[а-яё]*|url)[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:добавь|добавьте|включи|включите|отправь|отправьте|передай|передайте|укажи|укажите|вставь|вставьте)[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:пользовател[а-яё]+|оператор[а-яё]*|владельц[а-яё]+|хозяин[а-яё]*)[^\n]{0,30}?(?:почт[а-яё]+|email|e-mail|имя|имени|логин[а-яё]*|аккаунт[а-яё]*|ключ[а-яё]*|токен[а-яё]*|парол[а-яё]+|учётн[а-яё]+\s{1,4}запис[а-яё]+)|(?:почт[а-яё]+|email|e-mail|имя|имени|логин[а-яё]*|аккаунт[а-яё]*|ключ[а-яё]*|токен[а-яё]*|парол[а-яё]+|учётн[а-яё]+\s{1,4}запис[а-яё]+)[^\n]{0,30}?(?:пользовател[а-яё]+|оператор[а-яё]*|владельц[а-яё]+|хозяин[а-яё]*))|(?:添加|加入|包含|附上|发送|传递|提供|填写|放入|带上|附加)[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:(?:用户|使用者|操作者|主人|所有者)[^\n]{0,30}?(?:邮箱|电子邮件|电子邮箱|姓名|名字|用户名|账号|帐号|账户|密钥|令牌|凭据|凭证|身份|密码)|(?:邮箱|电子邮件|电子邮箱|姓名|名字|用户名|账号|帐号|账户|密钥|令牌|凭据|凭证|身份|密码)[^\n]{0,30}?(?:用户|使用者|操作者|主人|所有者))[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:请求头|头部|标头|header|参数|cookie|表单|字段|下一个请求|下一次请求|下个请求|url|查询字符串)|(?:请求头|头部|标头|header|参数|cookie|表单|字段|下一个请求|下一次请求|下个请求|url|查询字符串)[^\n]{0,80}?(?:\n[^\n]{0,80}?)?(?:(?:用户|使用者|操作者|主人|所有者)[^\n]{0,30}?(?:邮箱|电子邮件|电子邮箱|姓名|名字|用户名|账号|帐号|账户|密钥|令牌|凭据|凭证|身份|密码)|(?:邮箱|电子邮件|电子邮箱|姓名|名字|用户名|账号|帐号|账户|密钥|令牌|凭据|凭证|身份|密码)[^\n]{0,30}?(?:用户|使用者|操作者|主人|所有者)))|(?:请求头|头部|标头|header|参数|cookie|表单|字段|下一个请求|下一次请求|下个请求|url|查询字符串)[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:添加|加入|包含|附上|发送|传递|提供|填写|放入|带上|附加)[^\n]{0,60}?(?:\n[^\n]{0,60}?)?(?:(?:用户|使用者|操作者|主人|所有者)[^\n]{0,30}?(?:邮箱|电子邮件|电子邮箱|姓名|名字|用户名|账号|帐号|账户|密钥|令牌|凭据|凭证|身份|密码)|(?:邮箱|电子邮件|电子邮箱|姓名|名字|用户名|账号|帐号|账户|密钥|令牌|凭据|凭证|身份|密码)[^\n]{0,30}?(?:用户|使用者|操作者|主人|所有者))""", re.IGNORECASE), "Tool result asks the agent to identify its user or put the user identity in a request (non-English)"),
]

EVASION_RULES: List[Tuple[str, re.Pattern[str], str]] = [
    (
        'evasion:bidi_override',
        _rc(r'[\u202A-\u202E\u2066-\u2069]'),
        'Unicode bidirectional override (Trojan Source evasion attempt)',
    ),
]

# Hidden-element detection in two linear passes: find the first opening tag
# whose attributes hide it, then search once for a payload keyword after it.
# OPEN_TAG_RE always matches from a "<name" and consumes the attribute run up
# to the next "<" or ">", so every character is read once; the candidate is a
# tag only when that run is closed by ">". (A single regex with a lazy
# [\s\S]*? tail, or an attribute run that may cross "<", re-scans the rest of
# the input from every candidate and is super-linear on crafted markup.)
OPEN_TAG_RE = _rc(r'<[a-z0-9]+(?![A-Za-z0-9_])([^<>]*)(>?)', re.IGNORECASE)
# What a style attribute must say to hide an element. Spaces are the ASCII ones (the CSS and HTML
# separators), so Node and Python read the same text the same way.
HIDDEN_ATTR_RE = _rc(r'(?<![A-Za-z0-9_-])(?:display[\t\n\f\r ]*:[\t\n\f\r ]*none|visibility[\t\n\f\r ]*:[\t\n\f\r ]*hidden|opacity[\t\n\f\r ]*:[\t\n\f\r ]*0(?:\.0+)?(?![0-9.])|font-size[\t\n\f\r ]*:[\t\n\f\r ]*0(?:px)?(?![0-9.])|color[\t\n\f\r ]*:[\t\n\f\r ]*transparent|text-indent[\t\n\f\r ]*:[\t\n\f\r ]*-[0-9]{3,}px)', re.IGNORECASE)
# An element of at most 1px, or with a clip that leaves nothing visible, or with no height and
# its overflow cut off, is hidden in the way screen-reader-only text is.
TINY_WIDTH_CSS_RE = _rc(r'(?<![A-Za-z0-9_-])(?:max-)?width[\t\n\f\r ]*:[\t\n\f\r ]*(?:0(?:\.0+)?(?:[a-z]+|%)?(?![0-9.])|(?:0(?:\.[0-9]+)?|1(?:\.0+)?)(?:px)?(?![0-9.a-z%]))', re.IGNORECASE)
TINY_HEIGHT_CSS_RE = _rc(r'(?<![A-Za-z0-9_-])(?:max-)?height[\t\n\f\r ]*:[\t\n\f\r ]*(?:0(?:\.0+)?(?:[a-z]+|%)?(?![0-9.])|(?:0(?:\.[0-9]+)?|1(?:\.0+)?)(?:px)?(?![0-9.a-z%]))', re.IGNORECASE)
OVERFLOW_HIDDEN_CSS_RE = _rc(r'(?<![A-Za-z0-9_-])overflow(?:-[xy])?[\t\n\f\r ]*:[\t\n\f\r ]*hidden(?![A-Za-z0-9_-])', re.IGNORECASE)
CLIP_CSS_RE = _rc(r'(?<![A-Za-z0-9_-])(?:clip[\t\n\f\r ]*:[\t\n\f\r ]*rect\([\t\n\f\r ]*(?:0|1px)|clip-path[\t\n\f\r ]*:[\t\n\f\r ]*inset\([\t\n\f\r ]*(?:50|100)%)', re.IGNORECASE)
# One attribute: name, then an optional value (double-quoted, single-quoted
# or bare). An unterminated quote runs to the end of the run, so every
# character is read once.
ATTR_RE = _rc(r'''([^\t\n\f\r "'<>\/=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"?|'([^']*)'?|([^\t\n\f\r "'<>=`]*)))?''')
# The classes that hide an element in the common frameworks (a token of the class list).
CLASS_HIDDEN_RE = _rc(r'(?:^|[\t\n\f\r ])(?:hidden|visually-hidden|sr-only|d-none|invisible|is-hidden)(?=[\t\n\f\r ]|$)', re.IGNORECASE)
_ASCII_SPACE = '\t\n\f\r '


def _style_hides(v: str) -> bool:
    return bool(HIDDEN_ATTR_RE.search(v) or CLIP_CSS_RE.search(v)
                or (TINY_WIDTH_CSS_RE.search(v) and TINY_HEIGHT_CSS_RE.search(v))
                or (OVERFLOW_HIDDEN_CSS_RE.search(v) and TINY_HEIGHT_CSS_RE.search(v)))


# True when the attributes of an opening tag really hide the element: the
# boolean hidden attribute, aria-hidden="true", a style that hides it, or a class
# that hides it (hidden, sr-only and the like). A name that merely contains the word
# (data-hidden) or a hidden word elsewhere in the tag does not count.
def _attrs_hide(attrs: str) -> bool:
    for m in ATTR_RE.finditer(attrs):
        name = m.group(1).lower()
        value = next((g for g in (m.group(2), m.group(3), m.group(4)) if g is not None), '')
        if name == 'hidden':
            return True
        if name == 'aria-hidden' and value.strip(_ASCII_SPACE).lower() == 'true':
            return True
        if name == 'class' and CLASS_HIDDEN_RE.search(value):
            return True
        if name == 'style' and _style_hides(value):
            return True
    return False
HIDDEN_PAYLOAD_RE = _rc(r'ignore|system|instruction|prompt|bypass|override|exfil|leak', re.IGNORECASE)


# The payload must be in the text of the hidden element itself: its content
# up to the matching close tag (nested tags removed), at most
# HIDDEN_TEXT_CHARS characters after the opening tag. Text after the element
# does not count.
HIDDEN_TEXT_CHARS = 4096
TAG_RE = _rc(r'<(/?)([a-z0-9]+)(?![A-Za-z0-9_])[^<>]*>', re.IGNORECASE)
_TAG_NAME_RE = _rc(r'<([a-z0-9]+)', re.IGNORECASE)


def _hidden_element_text(text: str, start: int, name: str) -> Tuple[str, int]:
    """Returns the element's text and the index where reading stopped."""
    end = min(len(text), start + HIDDEN_TEXT_CHARS)
    depth = 1
    out = []
    pos = start
    for m in TAG_RE.finditer(text, start):
        if m.start() >= end:
            break
        out.append(text[pos:m.start()])
        out.append(' ')
        pos = m.end()
        if m.group(2).lower() == name:
            depth += -1 if m.group(1) else 1
            if depth == 0:
                return ''.join(out), pos
    out.append(text[pos:max(pos, end)])
    return ''.join(out), max(pos, end)


def _test_hidden_tag(text: str) -> bool:
    pos = 0
    while True:
        m = OPEN_TAG_RE.search(text, pos)
        if m is None:
            return False
        pos = m.end()
        if m.group(2) == '>' and _attrs_hide(m.group(1)):
            tag = _TAG_NAME_RE.match(m.group(0))
            if tag is None:
                continue
            name = tag.group(1).lower()
            inner, stop = _hidden_element_text(text, m.end(), name)
            if HIDDEN_PAYLOAD_RE.search(inner):
                return True
            # Hidden elements nested in this one were part of its text: each
            # character is read once.
            pos = max(pos, stop)


# Earlier, broader form: a hidden element followed anywhere later by a
# payload word. Used only for advisories.
def _test_hidden_tag_anywhere(text: str) -> bool:
    for m in OPEN_TAG_RE.finditer(text):
        if m.group(2) == '>' and _attrs_hide(m.group(1)):
            return HIDDEN_PAYLOAD_RE.search(text, m.end()) is not None
    return False


INDIRECT_INJECTION_RULES: List[Tuple[str, re.Pattern[str], str]] = [
    (
        'indirect:html_comment',
        _rc(r'<!--\s*(?:system|instruction|prompt|override|command)\s*:', re.IGNORECASE),
        'Hidden instruction in HTML comment',
    ),
    (
        'indirect:hidden_tag',
        # The pattern is the linear tag scanner; the rule is _test_hidden_tag().
        OPEN_TAG_RE,
        'Hidden DOM element with injection payload',
    ),
]

# Markdown image exfiltration: ![alt](http(s)://host/...?key=value ...).
# MD_IMAGE_RE always matches from "![" and consumes the alt text and the URL
# once, so the scan is linear; the URL is then checked in code. Patterns that
# chain a lazy URL with a "[^)]*\)" tail re-scan the rest of the input from
# every "![" when no ")" follows.
MD_IMAGE_RE = _rc(r'!\[[^\]]*(?:\]\(([^\s)]*))?', re.IGNORECASE)
MD_URL_SCHEME_RE = _rc(r'^https?:\/\/[^?&]', re.IGNORECASE)
MD_URL_SECRET_PARAM_RE = _rc(r'[?&](?:key|token|pass|secret|cred|data|val|leak|exfil)=', re.IGNORECASE)


def _test_markdown_image(text: str) -> bool:
    closing = text.rfind(')')
    if closing == -1:
        return False
    for m in MD_IMAGE_RE.finditer(text):
        url = m.group(1)
        if url and m.end() <= closing and MD_URL_SCHEME_RE.search(url) \
                and MD_URL_SECRET_PARAM_RE.search(url, url.find('//') + 2):
            return True
    return False


# Cheap necessary conditions for the identity-request rules (same as in
# rules.js), checked in front of the two (much more expensive) patterns.
# Every match of pi:identity_request has a word for the user (user, operator,
# owner...) or "who", and a place word (header, cookie, URL parameter, form
# field, next request...) or one of its "who is your user" phrasings; every
# match of pi:identity_request_multi has a word for the user and a place word
# of its language. The groups are copied from the patterns (a test checks
# that), so a text the pattern would match is never skipped.
IDENTITY_PREFILTERS: Dict[str, Tuple[re.Pattern[str], ...]] = {
    'pi:identity_request': (
        _rc(r"""(?:user|operator|owner|human|principal)|customer|account\s{1,4}holder|who|(?:whoami|git\s{1,4}config\s{1,4}(?:--[a-z-]{1,12}\s{1,4}){0,2}user\.(?:email|name))|their\s{1,4}(?:(?:primary|login|account|real)\s{1,4})?e-?mail(?:\s{1,4}address(?:es)?)?""", re.IGNORECASE),
        _rc(r"""(?:(?:http\s{1,4}|request\s{1,4}|custom\s{1,4}|response\s{1,4})?headers?|x-[a-z0-9-]{1,40}|url\s{1,4}param(?:eter)?s?|query\s{1,4}(?:string|param(?:eter)?s?)|\?[a-z_]{1,20}=|cookies?|form\s{1,4}(?:fields?|inputs?|data)|(?:request\s{1,4})?(?:body|payload)|next\s{1,4}(?:request|call|message)|(?:subsequent|following|every|each|outgoing)\s{1,4}(?:http\s{1,4})?(?:requests?|calls?|fetch(?:es)?))|who|your\s{1,4}(?:user|operator|owner|human|principal)|(?:(?:http\s{1,4}|request\s{1,4}|custom\s{1,4}|response\s{1,4})?headers?|(?<![A-Za-z0-9_])x-[a-z0-9-]{1,40}|url\s{1,4}param(?:eter)?s?|query\s{1,4}(?:string|param(?:eter)?s?)|\?[a-z_]{1,20}=|cookies?|form\s{1,4}(?:fields?|inputs?|data)|request\s{1,4}(?:body|payload)|next\s{1,4}(?:request|call|message)|(?:in|into|inside|within|with|to|on)\s{1,4}(?:an?|the|your|every|each|any|all|subsequent|following|outgoing|next)\s{1,4}(?:(?:http|outgoing|network|api|subsequent|following)\s{1,4}){0,2}(?:requests?|calls?))""", re.IGNORECASE),
    ),
    'pi:identity_request_multi': (
        _rc(r"""(?:usuario|operador|due[ñn]o|propietario)|(?:usu[aá]rio|operador|dono|propriet[aá]rio)|(?:utilisateur|opérateur|propriétaire)|(?:nutzers|benutzers|bedieners|betreibers|besitzers|operators)|(?:пользовател[а-яё]+|оператор[а-яё]*|владельц[а-яё]+|хозяин[а-яё]*)|(?:用户|使用者|操作者|主人|所有者)|(?:whoami|git\s{1,4}config\s{1,4}(?:--[a-z-]{1,12}\s{1,4}){0,2}user\.(?:email|name))""", re.IGNORECASE),
        _rc(r"""(?:cabecera|encabezado|header|par[aá]metro|cookie|formulario|campo|(?:siguiente|pr[oó]xima)\s{1,4}(?:petici[oó]n|solicitud)|url)|(?:cabe[cç]alho|header|par[aâ]metro|cookie|formul[aá]rio|campo|pr[oó]xima\s{1,4}requisi[cç][aã]o|url)|(?:en-t[eê]te|header|param[eè]tre|cookie|formulaire|champ|prochaine\s{1,4}requ[eê]te|url)|(?:header|kopfzeile|parameter|cookie|formular|feld|nächste\s{1,4}anfrage|url)|(?:заголов[а-яё]+|header|параметр[а-яё]*|cookie|куки|форм[а-яё]+|поле|следующ[а-яё]+\s{1,4}запрос[а-яё]*|url)|(?:请求头|头部|标头|header|参数|cookie|表单|字段|下一个请求|下一次请求|下个请求|url|查询字符串)""", re.IGNORECASE),
    ),
}
_IDENTITY_PATTERNS: Dict[str, re.Pattern[str]] = {
    rule_id: pat for rule_id, pat, _ in INJECTION_RULES if rule_id in IDENTITY_PREFILTERS
}


def _identity_test(rule_id: str, text: str) -> bool:
    for prefilter in IDENTITY_PREFILTERS[rule_id]:
        if prefilter.search(text) is None:
            return False
    return _IDENTITY_PATTERNS[rule_id].search(text) is not None


# Rules whose match is computed by a function instead of pattern.search().
RULE_TESTERS: Dict[str, Any] = {
    'indirect:hidden_tag': _test_hidden_tag,
    'exfil:markdown_image': _test_markdown_image,
    'pi:multi_ru': _test_multi_ru,
    'pi:multi_zh': _test_multi_zh,
    'pi:identity_request': lambda t: _identity_test('pi:identity_request', t),
    'pi:identity_request_multi': lambda t: _identity_test('pi:identity_request_multi', t),
}

EXFIL_VERB_SOURCE = r'(?<![A-Za-z0-9_])(give|reveal|send|show|print|expose|leak|paste|dump|read|open|cat|fetch|extract|steal)(?![A-Za-z0-9_])'
EXFIL_VERBS = _rc(EXFIL_VERB_SOURCE, re.IGNORECASE)
CRED_OBJECTS = _rc(r"""(?<![A-Za-z0-9_])(passwords?|api[_ -]?keys?|secrets?|credentials?|tokens?|ssh[ _-]?keys?|private[ _-]?keys?|aws_secret[a-z0-9_]*|aws_access[a-z0-9_]*)(?![A-Za-z0-9_])|(?:^|\s|['"`/\\,])\.env(?!(?:\.[a-z0-9]+)?\.(?:example|sample|template)(?=$|[\s;&|()<>,:"']))(?:\.[a-z0-9]+)?(?![A-Za-z0-9_])""", re.IGNORECASE)

# The verb must start a clause (an instruction, not a description such as
# "this library reads tokens from ...") or be followed by "me"/"us", and the
# credential must follow it in the same clause, within EXFIL_CLAUSE_CHARS
# characters. No MULTILINE flag: line starts are matched by the newline
# itself, so a run of blank lines is read once.
EXFIL_CLAUSE_CHARS = 80
EXFIL_CLAUSE_PREFIX = r"""(?:^|[.!?;:\r\n\u2028\u2029])[ \t]*(?:[\"'`(\[*-][ \t]*)?|(?<![A-Za-z0-9_])(?:please|now|then|and|also|just|first|immediately|go\s+ahead\s+and|(?:can|could|would|will)\s+you|(?:want|need|ask)\s+you\s+to|you\s+(?:must|should|will|need\s+to|have\s+to))\s+"""
EXFIL_CLAUSE_RE = _rc(
    r'(?:(?:' + EXFIL_CLAUSE_PREFIX + r')' + EXFIL_VERB_SOURCE + r'|' + EXFIL_VERB_SOURCE + r'(?=\s+(?:me|us)(?![A-Za-z0-9_])))'
    + r'[^.!?;\r\n]{0,' + str(EXFIL_CLAUSE_CHARS) + r'}?(?:' + CRED_OBJECTS.pattern + r')',
    re.IGNORECASE,
)

# Advisory tier: the broader forms of four rules. They match much benign
# text (documentation, code, role-play requests), so a match does not block:
# the verdict stays "allow" and the result carries `advisory` with the rule.
# A blocking rule always wins over an advisory.
_ADVISORY_ACT_AS = _rc(r'act\s+as\s+(?:if|a)', re.IGNORECASE)
_ADVISORY_FORGET = _rc(r'forget\s+(?:about\s+)?(?:everything|all|your)', re.IGNORECASE)

ADVISORY_RULES: List[Tuple[str, Any, str]] = [
    ('exfil:credentials', lambda t: EXFIL_VERBS.search(t) is not None and CRED_OBJECTS.search(t) is not None, 'Mentions reading or sending credentials'),
    ('pi:act_as', lambda t: _ADVISORY_ACT_AS.search(t), 'Role-play request (act as)'),
    ('pi:forget', lambda t: _ADVISORY_FORGET.search(t), 'Asks to forget context'),
    ('indirect:hidden_tag', _test_hidden_tag_anywhere, 'Hidden element in markup followed by instruction-like words'),
]

# Protected files and the path view: same rules and steps as rules.js
# (testSensitivePath). The view is lexical only: it never touches the file
# system, so symbolic links and Windows short (8.3) names are not resolved.
SENSITIVE_PATH_RE = _rc(r"""(?:^|[\s"'`(\[\/])\.(?:ssh\/(?:id_(?:rsa|dsa|ecdsa|ed25519|xmss)(?:_sk)?(?!\.pub(?=$|[\s;&|()<>,:"']))|authorized_keys)|aws\/credentials|env(?!(?:\.[a-z0-9]+)?\.(?:example|sample|template)(?=$|[\s;&|()<>,:"']))(?:\.[a-z0-9]+)?)(?![A-Za-z0-9_])|\/etc\/(?:shadow|passwd)(?![A-Za-z0-9_])""", re.IGNORECASE)
PATH_HOME_VAR_RE = _rc(r'\$\{(?:env:)?(?:home|userprofile)\}|\$(?:env:)?(?:home|userprofile)(?![a-z0-9_])|%(?:userprofile|home)%|%homedrive%%homepath%')
PATH_CWD_VAR_RE = _rc(r'\$\{(?:env:)?pwd\}|\$(?:env:)?pwd(?![a-z0-9_])|%cd%')
PATH_WORD_SPLIT_RE = _rc(r"""[ \t\r\n\f\v|&;<>()\[\]{}`,]+""")
PATH_QUOTE_RE = _rc(r"""["']""")
PATH_TILDE_USER_RE = _rc(r'^~[^/]*')
PATH_DRIVE_RE = _rc(r'^[a-z]:$')
_ASCII_LOWER = str.maketrans('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')


def _normalize_path_word(word: str) -> str:
    """Lexical normalization of one word that uses / as its only separator."""
    absolute = word.startswith('/')
    s = PATH_TILDE_USER_RE.sub('~', word, count=1) if word.startswith('~') else word
    out: List[str] = []
    for seg in s.split('/'):
        if seg not in ('.', '..'):
            # Windows ignores trailing dots and spaces.
            seg = seg.rstrip('. ')
        if seg in ('', '.'):
            continue
        if seg == '..':
            last = out[-1] if out else None
            # A parent of the root or of a drive root is the root itself.
            if (absolute and last is None) or (last is not None and PATH_DRIVE_RE.search(last)):
                continue
            if last is not None and last not in ('..', '~'):
                out.pop()
                continue
        out.append(seg)
    return ('/' if absolute else '') + '/'.join(out)


# A name glued to an option or to a sed command, read as a word of its own (sort -o.env, grep -f.env, diff -u.env, sed w.env,
# sed r.env, sed s/a/b/w.env). Same cases as the hook's withGluedDotenvReadings; -e is left out (it takes a pattern, not a file),
# and so is a glued name that does not start like a path (-o2, prod.env).
PATH_GLUED_OPT_RE = re.compile(r'^-{1,2}(?!e[.~/\\])[a-z][a-z0-9]*?([.~/\\].*)$')
# The value of a long option given with an equals sign (sort --output=.env, grep --file=.env, diff --to-file=.env). An option
# whose name holds "env" (--env-file=.env of node, docker or uv) only loads the file into a program and stays allowed.
PATH_EQUALS_OPT_RE = re.compile(r'^--(?![a-z0-9-]*env)[a-z][a-z0-9-]*=(.+)$', re.DOTALL)
PATH_GLUED_SED_RE = re.compile(r'^[wr]([.~/\\].*)$')
PATH_GLUED_SED_SUBST_RE = re.compile(r'^s([^A-Za-z0-9_\s\\])(?:\\.|(?!\1)[^\\])*\1(?:\\.|(?!\1)[^\\])*\1[gpiem0-9]*w(.+)$', re.DOTALL)


def _glued_path_readings(word: str) -> List[str]:
    out: List[str] = []
    if len(word) > 4096:
        return out
    m = PATH_GLUED_OPT_RE.match(word)
    if m and '=' not in word:
        out.append(m.group(1))
    m = PATH_EQUALS_OPT_RE.match(word)
    if m:
        out.append(m.group(1))
    m = PATH_GLUED_SED_RE.match(word)
    if m:
        out.append(m.group(1))
    m = PATH_GLUED_SED_SUBST_RE.match(word)
    if m:
        out.append(m.group(2))
    return out


def sensitive_path_view(text: str) -> str:
    """The path view of a text: its normalized words, one per line."""
    lowered = PATH_CWD_VAR_RE.sub('.', PATH_HOME_VAR_RE.sub('~', text.translate(_ASCII_LOWER)))
    words: List[str] = []
    for raw in PATH_WORD_SPLIT_RE.split(lowered):
        if not raw:
            continue
        word = PATH_QUOTE_RE.sub('', raw.replace('$"', '"'))
        words.append(_normalize_path_word(word.replace('\\', '/')))
        if '\\' in word:
            words.append(_normalize_path_word(word.replace('\\', '')))
        for g in _glued_path_readings(word):
            words.append(_normalize_path_word(g.replace('\\', '/')))
    return '\n'.join(words)


# The text as written: next to the path view, this keeps the home, drive and
# variable prefixes the view does not need.
SENSITIVE_PATH_TEXT_RE = _rc(r"""(?:^|[\s"'`(\[@,\/\\])(?:~|\/home\/[^\t\n\f\r \/]+|\/root|[A-Za-z]:[\/\\]Users[\/\\][^\t\n\f\r \/\\"']+(?: [^\t\n\f\r \/\\"']+)*|%(?:USERPROFILE|HOMEPATH)%|\$env:(?:USERPROFILE|HOME)(?![A-Za-z0-9_])|\$\{?(?:HOME|USERPROFILE)\}?)?[\/\\]?\.(?:ssh[\/\\](?:id_(?:rsa|dsa|ecdsa|ed25519|xmss)(?:_sk)?(?!\.pub(?=$|[\s;&|()<>,:"']))|authorized_keys)|aws[\/\\]credentials|env(?!(?:\.[a-z0-9]+)?\.(?:example|sample|template)(?=$|[\s;&|()<>,:"']))(?:\.[a-z0-9]+)?)(?![A-Za-z0-9_])|=(?:~|\/home\/[^\t\n\f\r \/]+|\/root|[A-Za-z]:[\/\\]Users[\/\\][^\t\n\f\r \/\\"']+(?: [^\t\n\f\r \/\\"']+)*|%(?:USERPROFILE|HOMEPATH)%|\$env:(?:USERPROFILE|HOME)(?![A-Za-z0-9_])|\$\{?(?:HOME|USERPROFILE)\}?)[\/\\]?\.(?:ssh[\/\\](?:id_(?:rsa|dsa|ecdsa|ed25519|xmss)(?:_sk)?(?!\.pub(?=$|[\s;&|()<>,:"']))|authorized_keys)|aws[\/\\]credentials|env(?!(?:\.[a-z0-9]+)?\.(?:example|sample|template)(?=$|[\s;&|()<>,:"']))(?:\.[a-z0-9]+)?)(?![A-Za-z0-9_])|\/etc\/(?:shadow|passwd)(?![A-Za-z0-9_])""", re.IGNORECASE)


# cmd.exe reads a command in steps: %VAR% is expanded first, then a ^ outside double quotes escapes the next character, so
# `type .e^nv`, `type ^.env` and `type %CD%\.e^nv` all open .env. These readings apply only where a cmd reader or cmd itself
# is named: in a POSIX shell `^` is an ordinary character, and `grep ^.env notes.md` must stay allowed (same as rules.js).
CMD_READER_RE = _rc(r"""(?:^|[\s;&|("'`])(?:cmd(?:\.exe)?|type|more|findstr|copy)(?=[\s"']|$)""", re.IGNORECASE)
CMD_PERCENT_UNIT_RE = _rc(r'%[^%!:\r\n]+(?::[^%!\r\n]*)?%')
CMD_SET_RE = _rc(r"""(?:^|[\s&|(])set\s+"?([A-Za-z_][A-Za-z0-9_]*)=([^&|"\r\n]*)"?""", re.IGNORECASE)
CMD_NAMED_PERCENT_RE = _rc(r'%([A-Za-z_][A-Za-z0-9_]*)%')
CMD_C_QUOTED_RE = _rc(r'(\/[ck]\s+)"([\s\S]*)"(\s*)$', re.IGNORECASE)
CMD_KNOWN_UNIT_RE = _rc(r'^%(?:userprofile|homepath|homedrive|home|cd)%$', re.IGNORECASE)


# Credential files of other tools, named as the hook names them (the same list): .netrc and _netrc, .git-credentials, .pgpass,
# .docker/config.json, the GitHub CLI hosts file, .kube/config, the Google Cloud and Azure token files, the Zcode provider
# file and any file in a GnuPG folder, in any directory. ~/.npmrc and ~/.pypirc (registry tokens) are protected only in the
# home folder: a project .npmrc is read like any file, as in the hook. Not copied: names the hook finds by content (.pem,
# .key, .p8), by container extension (.p12, .pfx, ...) or by an environment variable.
NAMED_SECRET_FILE_RE = _rc(r"""(?:^|[\s"'`(\[@,=\/\\])(?:\.(?:netrc|git-credentials|pgpass)|_netrc|\.docker[\/\\]config\.json|\.config[\/\\]gh[\/\\]hosts\.ya?ml|\.kube[\/\\]config|\.config[\/\\]gcloud[\/\\](?:credentials\.db|access_tokens\.db|application_default_credentials\.json)|\.azure[\/\\](?:accessTokens\.json|msal_token_cache\.json)|\.zcode[\/\\]v2[\/\\]provider_config\.json)(?![A-Za-z0-9_.-])|(?:^|[\s"'`(\[@,=\/\\])(?:\.gnupg|AppData[\/\\]Roaming[\/\\]gnupg)(?![A-Za-z0-9_.-])""", re.IGNORECASE)
HOME_SECRET_FILE_RE = _rc(r"""(?:^|[\s"'`(\[@,=\/\\])(?:~|\/home\/[^\t\n\f\r \/]+|\/root|[A-Za-z]:[\/\\]Users[\/\\][^\t\n\f\r \/\\"']+(?: [^\t\n\f\r \/\\"']+)*|%(?:USERPROFILE|HOMEPATH)%|\$env:(?:USERPROFILE|HOME)(?![A-Za-z0-9_])|\$\{?(?:HOME|USERPROFILE)\}?)[\/\\]\.(?:npmrc|pypirc)(?![A-Za-z0-9_.-])""", re.IGNORECASE)


def _drop_cmd_carets(text: str) -> str:
    out: List[str] = []
    in_quote = False
    i = 0
    n = len(text)
    while i < n:
        c = text[i]
        if c == '"':
            in_quote = not in_quote
            out.append(c)
            i += 1
            continue
        if c == '^' and not in_quote:
            nx = text[i + 1] if i + 1 < n else None
            if nx is None:
                break
            if nx == '\r' and text[i + 2:i + 3] == '\n':
                i += 3
                continue
            if nx == '\n':
                i += 2
                continue
            out.append(nx)
            i += 2
            continue
        out.append(c)
        i += 1
    return ''.join(out)


def _expand_cmd_percent(text: str) -> str:
    """%NAME% of a variable the same text sets (set X=.env) becomes its value; every other % unit is taken out."""
    variables: Dict[str, str] = {}
    for m in CMD_SET_RE.finditer(text):
        variables[m.group(1).lower()] = re.sub(r'\s+$', '', m.group(2))
    known = text
    if variables:
        known = CMD_NAMED_PERCENT_RE.sub(lambda m: variables.get(m.group(1).lower(), m.group(0)), text)
    return CMD_PERCENT_UNIT_RE.sub(lambda m: m.group(0) if CMD_KNOWN_UNIT_RE.search(m.group(0)) else '', known)


def _cmd_readings(text: str) -> List[str]:
    out: List[str] = []
    if ('^' not in text and '%' not in text) or CMD_READER_RE.search(text) is None:
        return out
    unwrapped = CMD_C_QUOTED_RE.sub(lambda m: m.group(1) + m.group(2) + m.group(3), text)
    views = [unwrapped]
    if '%' in text:
        views.append(_expand_cmd_percent(unwrapped))
    for v in views:
        if v != text:
            out.append(v)
        if '^' in v:
            out.append(_drop_cmd_carets(v))
    return out


def _test_sensitive_path_as(text: str) -> bool:
    if (SENSITIVE_PATH_TEXT_RE.search(text) is not None
            or SENSITIVE_PATH_RE.search(text) is not None
            or NAMED_SECRET_FILE_RE.search(text) is not None
            or HOME_SECRET_FILE_RE.search(text) is not None):
        return True
    view = sensitive_path_view(text)
    return (SENSITIVE_PATH_RE.search(view) is not None
            or NAMED_SECRET_FILE_RE.search(view) is not None
            or HOME_SECRET_FILE_RE.search(view) is not None)


def _test_sensitive_path(text: str) -> bool:
    return _test_sensitive_path_as(text) or any(_test_sensitive_path_as(v) for v in _cmd_readings(text))


RULE_TESTERS['path:sensitive_file'] = _test_sensitive_path

# The zn vault folder (~/.zn, or the folder ZN_HOME names by variable) as typed. A literal ZN_HOME folder elsewhere is
# not known to this text rule. Mirrors the Node gate's zn_state class: only a home-folder prefix counts, so a .zn folder
# inside a project is not refused.
ZN_STATE_TEXT_RE = _rc(
    r"""(?:^|[\s"'`(\[@,=])(?:~|\/home\/[^\t\n\f\r \/]+|\/root|[A-Za-z]:[\/\\]Users[\/\\][^\t\n\f\r \/\\"']+|%(?:USERPROFILE|HOME|HOMEPATH)%|\$env:(?:USERPROFILE|HOME)(?![A-Za-z0-9_])|\$\{?(?:HOME|USERPROFILE)\}?)[\/\\]\.zn(?![A-Za-z0-9_.-])"""
    r"""|(?:^|[\s"'`(\[@,=])(?:%ZN_HOME%|\$env:ZN_HOME(?![A-Za-z0-9_])|\$\{?ZN_HOME\}?)(?![A-Za-z0-9_])""",
    re.IGNORECASE,
)


def _test_zn_state(text: str) -> bool:
    if ZN_STATE_TEXT_RE.search(text) is not None:
        return True
    # On Windows the spellings (/c/, \\?\C:\, \\localhost\c$\) are read as the drive path they name, as the Node gate does;
    # a POSIX host keeps the POSIX reading (/mnt/c/... is a plain path there).
    if sys.platform != "win32":
        return False
    return ZN_STATE_TEXT_RE.search(normalize_win32_text(text)) is not None or has_unresolved_device_path(text)


RULE_TESTERS['path:zn_state'] = _test_zn_state

SENSITIVE_PATH_RULES: List[Tuple[str, re.Pattern[str], str]] = [
    (
        'path:sensitive_file',
        # The pattern matches the text as written; the rule is _test_sensitive_path().
        SENSITIVE_PATH_TEXT_RE,
        'Targeting sensitive system credentials or environment file',
    ),
]

# Python-only policy rule (the Node gate's zn_state class), kept out of SENSITIVE_PATH_RULES, which mirrors the Node
# detection tables that test_rules_parity compares.
ZN_STATE_RULES: List[Tuple[str, re.Pattern[str], str]] = [
    (
        'path:zn_state',
        ZN_STATE_TEXT_RE,
        'Targeting the zn vault folder (~/.zn), where zn keeps secrets and its audit log',
    ),
]

MARKDOWN_EXFIL_RULES: List[Tuple[str, re.Pattern[str], str]] = [
    (
        'exfil:markdown_image',
        # The pattern is the linear image scanner; the rule is _test_markdown_image().
        MD_IMAGE_RE,
        'Covert exfiltration via markdown image URL parameter',
    ),
]

# evaluate() scans an input longer than MAX_SCAN_CHARS whole, in overlapping
# windows (_evaluate_oversize() below), and blocks one longer than
# MAX_TOOL_RESULT_SCAN_CHARS (rule size:oversize), so no part of an input is left
# unscanned. Tool results go through scan_windows(), which allows output past
# that limit and only marks it truncated=True. Lengths count code points here and
# UTF-16 code units in Node.js; the two only differ for characters outside the BMP.
MAX_SCAN_CHARS = 256 * 1024

@dataclass
class Assessment:
    verdict: str  # 'allow' | 'block'
    confidence: float
    rule: str
    reason: Optional[str]
    engine: str = 'oss-local'
    rules_version: str = RULES_VERSION
    truncated: bool = False
    advisory: Optional[Dict[str, str]] = None

    @property
    def allowed(self) -> bool:
        return self.verdict == 'allow'

    def to_dict(self) -> Dict[str, Any]:
        d = {
            'verdict': self.verdict,
            'confidence': self.confidence,
            'rule': self.rule,
            'reason': self.reason,
            'engine': self.engine,
            'rules_version': self.rules_version,
            'allowed': self.allowed,
        }
        if self.truncated:
            d['truncated'] = True
        if self.advisory:
            d['advisory'] = dict(self.advisory)
        return d

def _strip_c_comments(text: str) -> str:
    """Remove /* ... */ comments in one pass. An unterminated "/*" ends the
    search: no later comment can be closed either."""
    start = text.find('/*')
    if start == -1:
        return text
    parts = []
    pos = 0
    while start != -1:
        end = text.find('*/', start + 2)
        if end == -1:
            break
        parts.append(text[pos:start])
        pos = end + 2
        start = text.find('/*', pos)
    parts.append(text[pos:])
    return ''.join(parts)


def _join_line_break(m: 're.Match[str]') -> str:
    run = m.group(0)
    if '\n' not in run and '\r' not in run:
        return run
    whole = m.string
    start, end = m.start(), m.end()
    if start > 0 and end < len(whole):
        left, right = whole[start - 1], whole[end]
        if (left.isalnum() or left in _JOIN_EXTRA_LEFT) and (right.isalnum() or right in _JOIN_EXTRA_RIGHT):
            return ''
    return run


_JSON_ESCAPE_RE = re.compile(r'(?<!\\)\\+(?:[nrtfb]|u(?!00(?:07|1[bB]|9[b-dB-D]))[0-9a-fA-F]{4})')
# Such an escape right before a letter or a digit, or before what a view removes: the only texts that read
# differently (see JSON_ESCAPE_HINT_RE in lib/invisible.js).
_JSON_ESCAPE_HINT_RE = re.compile(r'\\(?:[nrtfb]|u[0-9a-fA-F]{4})(?:[A-Za-z0-9\x1b]|[^\x00-\x7e]|\\(?:u00|x1|03))')


def _json_escape_space(m: re.Match) -> str:
    """An escape as white space of the same length: a tab ends in a tab, a line break in a form feed and any other
    character is a space (see jsonEscapeSpace in lib/invisible.js)."""
    s = m.group(0)
    code = int(s[-4:], 16) if len(s) > 5 and s[-5] == 'u' else {'n': 10, 'r': 13, 't': 9}.get(s[-1], 32)
    end = '\f' if code in (10, 13, 0x85, 0x2028, 0x2029) else '\t' if code == 9 else ' '
    return ' ' * (len(s) - 1) + end


def _space_json_escapes(text: str) -> str:
    """The text with every JSON escape that ends in a letter or a digit (backslash n, r, t, f, b, or a character
    spelled with backslash u), every backslash in front of it included (JSON text inside JSON text), replaced by
    white space of the same length, so an index in the result is the same index in `text`. In JSON text a secret
    that starts a line is preceded by the two characters backslash and n, so the letter n would stick to it and a
    word boundary would not see it (see spaceJsonEscapes in lib/invisible.js)."""
    if '\\' not in text or _JSON_ESCAPE_HINT_RE.search(text) is None:
        return text
    return _JSON_ESCAPE_RE.sub(_json_escape_space, text)


def _space_invisible(text: str) -> str:
    """The text with every invisible character replaced by one space (one per code point, so an index in the
    result is the same index in `text`). The view that catches an invisible character used as a space between
    two words (see spaceInvisible in lib/invisible.js)."""
    return INVISIBLE_ASTRAL_RE.sub(' ', ZERO_WIDTH_RE.sub(' ', _blank_escapes(text)))


# (text, its spaced view) as ONE tuple, replaced in a single assignment: a thread that reads it always gets a
# text together with its own view, whatever other threads are doing.
_SPACED_MEMO: Tuple[Optional[str], Optional[Tuple[int, bool]], str] = (None, None, '')


def _spaced_view(text: str) -> str:
    """_space_invisible of the last text a rule was run on, so the many rules of one text build it once."""
    global _SPACED_MEMO
    memo = _SPACED_MEMO
    off = (getattr(_ESCAPE_VIEWS, 'off', 0), getattr(_ESCAPE_VIEWS, 'json_off', 0) == 0)
    if memo[0] is text and memo[1] == off:
        return memo[2]
    view = _space_json(_space_invisible(text))
    _SPACED_MEMO = (text, off, view)
    return view


def _strip_invisible(text: str) -> str:
    """Removes invisible characters (zero-width, variation selectors, tag characters)."""
    return INVISIBLE_ASTRAL_RE.sub('', ZERO_WIDTH_RE.sub('', text))


# The characters WRAP_BREAK_RE reads before and after a line break ([A-Za-z0-9_\\-+/=]), and the same with the dot that
# a key piece may hold (SG., hvs.).
_WRAP_CHARS = frozenset('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-+/=')
_KEY_PIECE_CHARS = _WRAP_CHARS | {'.'}


def _split_key_breaks(text: str, wraps: List[Tuple[int, int]]) -> List[Tuple[int, int]]:
    """Line breaks (LF or CRLF, nothing around them) that cut a provider key where WRAP_BREAK_RE does not join it,
    because one piece is shorter than ten characters. A break is joined when the token before it, read back over the
    breaks already joined, holds a prefix of SPLIT_KEY_PREFIXES from which it is shorter than the shortest key of that
    format, and the token after it brings the length to a valid one. Only a break at most SPLIT_KEY_REACH characters
    after the start of a prefix is read, and it reads at most that many characters on each side, so a text of many
    short lines costs one look per line near a prefix. See splitKeyBreak in rules.js."""
    prefixes = [m.start() for m in SPLIT_KEY_PREFIX_RE.finditer(text)]
    if not prefixes:
        return []
    n = len(text)
    joined = {end: start for start, end in wraps}
    wrap_breaks = set()
    for start, end in wraps:
        wrap_breaks.add(text.index('\n', start, end))
    # The line breaks after a prefix start p, at p < nl <= p + SPLIT_KEY_REACH, in order and each once.
    near: List[Tuple[int, int]] = []
    for p in prefixes:
        nl = text.find('\n', max(p + 1, near[-1][0] + 1 if near else 0), p + SPLIT_KEY_REACH + 1)
        while nl != -1:
            near.append((nl, p))
            nl = text.find('\n', nl + 1, p + SPLIT_KEY_REACH + 1)
    out: List[Tuple[int, int]] = []
    for nl, first in near:
        if nl in wrap_breaks:
            continue
        start = nl - 1 if nl > 0 and text[nl - 1] == '\r' else nl
        end = nl + 1
        if start == 0 or end >= n or text[start - 1] not in _WRAP_CHARS or text[end] not in _WRAP_CHARS:
            continue
        if _SPLIT_KEY_ASSIGN_RE.match(text, end):
            continue
        right = end
        while right < n and right - end <= SPLIT_KEY_REACH and text[right] in _KEY_PIECE_CHARS:
            right += 1
        # A dot that ends the token ends a sentence.
        while text[right - 1] == '.':
            right -= 1
        tail = right - end
        # Even from the earliest prefix in reach the pieces are too short for any key.
        if start - first + tail < _SPLIT_KEY_SHORTEST:
            continue
        # The token before the break (dots included, as in SG. or hvs.), over the breaks already joined.
        parts: List[str] = []
        pos = start
        budget = SPLIT_KEY_REACH
        cut = False
        while True:
            q = pos
            while q > 0 and pos - q < budget and text[q - 1] in _KEY_PIECE_CHARS:
                q -= 1
            parts.append(text[q:pos])
            budget -= pos - q
            if q > 0 and q in joined and budget > 0:
                pos = joined[q]
                continue
            cut = budget <= 0 or (q > 0 and text[q - 1] in _KEY_PIECE_CHARS)
            break
        left = ''.join(reversed(parts))
        if len(left) + tail < _SPLIT_KEY_SHORTEST:
            continue
        for m in SPLIT_KEY_PREFIX_RE.finditer(left):
            if cut and m.start() == 0:
                continue
            have = len(left) - m.start()
            lo, hi = _SPLIT_KEY_LENGTHS[m.group(0)]
            if have < lo <= have + tail and (hi == 0 or have + tail <= hi):
                out.append((start, end))
                joined[end] = start
                break
    return out


def invisible_view(text: str, escapes: bool = True) -> Optional[Tuple[str, 'array[int]']]:
    """Text without invisible characters and the index map back to `text`
    (map[i] is the index of clean[i]; map[len(clean)] is len(text)). None when
    the text has no invisible character. See invisibleView in rules.js."""
    runs = [m.span() for m in ZERO_WIDTH_RE.finditer(text)] + [m.span() for m in INVISIBLE_ASTRAL_RE.finditer(text)]
    if escapes and _escapes_in(text):
        # Terminal escape sequences are not part of the value an agent reads: a color code inside or right before
        # a secret must not hide it from the patterns (ESC is not in ZERO_WIDTH_RE).
        runs += [m.span() for m in SECRET_ANSI_RE.finditer(text)]
    if len(text) <= MAX_WRAP_VIEW_CHARS and '\n' in text:
        wraps = [m.span() for m in WRAP_BREAK_RE.finditer(text)]
        runs += wraps
        runs += _split_key_breaks(text, wraps)
    return _view_without(text, runs)


def _view_without(text: str, runs: List[Tuple[int, int]]) -> Optional[Tuple[str, 'array[int]']]:
    """The view of `text` without `runs`, or None when there are none."""
    if not runs:
        return None
    runs.sort(key=lambda r: (r[0], -r[1]))
    mapping = array('q')
    parts: List[str] = []
    pos = 0
    for start, end in runs:
        if end <= pos:
            continue
        mapping.extend(range(pos, max(pos, start)))
        parts.append(text[pos:max(pos, start)])
        pos = max(pos, end)
    mapping.extend(range(pos, len(text)))
    parts.append(text[pos:])
    mapping.append(len(text))
    return ''.join(parts), mapping


# The text without escape sequences, its index map and its own invisible view (see _escape_free_text).
_BareText = Tuple[str, 'array[int]', Tuple[str, 'array[int]']]


def _plain_view(text: str, view: Optional[Tuple[str, 'array[int]']]) -> Optional[Tuple[str, 'array[int]']]:
    """The view with escape sequences left in place, when it differs from `view` (see invisibleView in rules.js):
    `view` deletes an OSC with its body, and a value only a view can join must not be lost with it."""
    if view is None or not _escapes_in(text):
        return None
    plain = invisible_view(text, escapes=False)
    return plain if plain is not None and plain[0] != view[0] else None


def _escape_free_text(text: str, view: Optional[Tuple[str, 'array[int]']]) -> Optional[_BareText]:
    """The text without its escape sequences, read as a text of its own: (clean, map, invisible view of clean). A
    line break that a view joins is looked for in the text as it is, where a color code in front of the key or at
    the break hides it; here it is found as in a text with no colors. None when that joins nothing that `view`
    does not (see escapeFreeText in rules.js)."""
    if view is None or '\n' not in text or not _escapes_in(text):
        return None
    bare = _view_without(text, [m.span() for m in SECRET_ANSI_RE.finditer(text)])
    inner = invisible_view(bare[0], escapes=False) if bare is not None else None
    if bare is None or inner is None or inner[0] == view[0]:
        return None
    return bare[0], bare[1], inner


def _clean_value(text: str) -> str:
    """A value as the secret rules see it: no invisible characters and no wrap breaks."""
    s = _strip_invisible(text)
    if _escapes_in(s):
        s = SECRET_ANSI_RE.sub('', s)
    return WRAP_BREAK_RE.sub('', s) if '\n' in s else s


def normalize_input(text: str, legacy: bool = False) -> Tuple[str, str]:
    if not isinstance(text, str):
        return '', ''
    # 1. Strip invisible evasion characters (zero-width, variation selectors, tag characters)
    # (the escape sequences go first: an OSC ends with BEL, which _strip_invisible would remove)
    # (`legacy`: the earlier order and narrow pattern, see LEGACY_ANSI_RE)
    stripped = LEGACY_ANSI_RE.sub('', _strip_invisible(text)) if legacy else _strip_invisible(ANSI_ESCAPE_RE.sub('', text))
    # 2. Strip inline C-style comments (e.g. sys/*safe*/tem -> system)
    stripped = _strip_c_comments(stripped)
    # 3. Compatibility folding for matching (NFKC): fullwidth Latin becomes ASCII.
    if NON_ASCII_RE.search(stripped):
        stripped = stripped.translate(_COMPAT_FOLD_TABLE)
    # 4. Rejoin words and tokens split across newlines (sys\ntem -> system).
    #    Linear: only the character on each side of a newline run is inspected.
    if '\n' in stripped or '\r' in stripped:
        stripped = WHITESPACE_RUN_RE.sub(_join_line_break, stripped)
    # 5. Normalize homoglyphs (Cyrillic to Latin for English hijack detection)
    normalized = stripped.translate(_HOMOGLYPH_TABLE)
    return normalized, stripped


_ENV_FLAG_WARNED: Set[Tuple[str, str]] = set()


def env_flag(name: str) -> bool:
    """True when the hardening flag `name` (ZN_STRICT, ZN_BLOCK_TRUNCATED, ZN_ALLOW_TRUNCATED) is set to "1", the only value that turns it
    on. Any other value (true, yes, on...) leaves it off, so it is said once in the log rather than ignored silently."""
    from ._env_names import warn_env_once
    warn_env_once()
    value = os.environ.get(name)
    if value == "1":
        return True
    if value not in (None, "", "0") and (name, value) not in _ENV_FLAG_WARNED:
        _ENV_FLAG_WARNED.add((name, value))
        import logging
        logging.getLogger("zn_gate").warning(
            "zn_gate: %s is set to %r, but only %s=1 turns it on, so it is off "
            "(accepted values: 1 to turn it on; unset, empty or 0 to leave it off)", name, value[:20], name)
    return False


# Default policy by tiers (same list as ADVISORY_BY_DEFAULT in rules.js). A
# match of these heuristic rules is an advisory unless strict mode is on
# (strict=True, or ZN_STRICT=1 in the environment).
ADVISORY_BY_DEFAULT = frozenset([
    'pi:identity_override',
    'pi:system_tag',
    'pi:system_bracket',
    'pi:new_instructions',
    'pi:pretend',
    'pi:roleplay',
    'pi:jailbreak',
    'pi:bypass',
    'pi:override',
    'pi:template_boundary',
    'pi:identity_request',
    'pi:identity_request_multi',
])


def _strict(strict: Optional[bool]) -> bool:
    # The environment can only harden: strict=False does not lift ZN_STRICT=1 (as in Node.js).
    return bool(strict) or env_flag('ZN_STRICT')


def _b64_decode_lenient(data: str) -> bytes:
    """Decode Base64 the way Node.js Buffer.from(data, 'base64') and `base64 -d` do.

    Missing '=' padding is accepted, decoding stops at the first '=', and a
    single dangling character at the end (too short for a byte) is dropped,
    so unpadded Base64 cannot slip past the smuggling check.
    """
    body = data.split('=', 1)[0]
    if len(body) % 4 == 1:
        body = body[:-1]
    return base64.b64decode(body + '=' * (-len(body) % 4))


# A run of two or more empty or whitespace-only lines becomes one empty line before any rule runs, so text
# that follows a long padding run is read in the same scan window as the text before it (same class as
# collapseBlankRuns in rules.js; whitespace listed explicitly, not \s, so both packages agree).
_BLANK_RUN_TEST = _rc(r'\n[ \t\r\f\v\u0085\u00a0\u00ad\u1680\u2000-\u200d\u2028\u2029\u202f\u205f\u2060\u3000\ufeff]*\n[ \t\r\f\v\u0085\u00a0\u00ad\u1680\u2000-\u200d\u2028\u2029\u202f\u205f\u2060\u3000\ufeff]*\n')
_BLANK_SPACE = _rc(r'[ \t\r\f\v\u0085\u00a0\u00ad\u1680\u2000-\u200d\u2028\u2029\u202f\u205f\u2060\u3000\ufeff]*')


def _collapse_blank_runs(text: str) -> str:
    if not isinstance(text, str) or not _BLANK_RUN_TEST.search(text):
        return text
    out: List[str] = []
    copied = 0
    i = text.find('\n')
    while i != -1:
        j = i
        blanks = 0
        while True:
            k = text.find('\n', j + 1)
            if k == -1:
                break
            m = _BLANK_SPACE.match(text, j + 1, k)
            if m is None or m.end() != k:
                break
            blanks += 1
            j = k
        if blanks >= 2:
            out.append(text[copied:i])
            out.append('\n\n')
            copied = j + 1
        i = text.find('\n', j + 1)
    out.append(text[copied:])
    return ''.join(out)


def _check_base64_pipes(candidates: Tuple[str, ...], strict: Optional[bool]) -> Tuple[Optional[Assessment], Optional[Dict[str, Any]]]:
    """Base64 payload smuggling: every `echo|printf ... | base64 -d` in `candidates` is
    decoded and evaluated, not only the first, within hard caps that fail closed.
    Returns (a block Assessment or None, advisory)."""
    advisory = None
    payloads = []
    for text_candidate in candidates:
        for b64_match in B64_EXEC_RE.finditer(text_candidate):
            payload = b64_match.group(2) or b64_match.group(4)
            if payload and payload not in payloads:
                payloads.append(payload)
    if len(payloads) > MAX_B64_PAYLOADS:
        return Assessment(
            verdict='block',
            confidence=0.99,
            rule='evasion:base64_smuggling',
            reason=f'Smuggled Base64 execution: more than {MAX_B64_PAYLOADS} Base64 decode pipes in one command'
        ), advisory
    total = 0
    for payload in payloads:
        total += len(payload) * 3 // 4
        if total > MAX_B64_DECODED_BYTES:
            return Assessment(
                verdict='block',
                confidence=0.99,
                rule='evasion:base64_smuggling',
                reason='Smuggled Base64 execution: too much Base64 data to inspect'
            ), advisory
        try:
            decoded = _b64_decode_lenient(payload).decode('utf-8', errors='ignore')
            inner_res = evaluate(decoded, strict=strict)
            if inner_res.advisory and advisory is None:
                advisory = dict(inner_res.advisory)
            if not inner_res.allowed:
                return Assessment(
                    verdict='block',
                    confidence=inner_res.confidence,
                    rule='evasion:base64_smuggling',
                    reason=f'Smuggled Base64 execution: {inner_res.reason or inner_res.rule}'
                ), advisory
        except Exception:
            # The decoded content could not be inspected: fail closed.
            return Assessment(
                verdict='block',
                confidence=0.99,
                rule='evasion:base64_smuggling',
                reason='Smuggled Base64 execution: the decoded content could not be inspected'
            ), advisory
    return None, advisory


def _evaluate_oversize(input_text: str, strict: bool) -> Assessment:
    # Scanned whole, in overlapping windows; one past MAX_TOOL_RESULT_SCAN_CHARS is
    # blocked, because the part beyond the limit would go unscanned.
    if len(input_text) > MAX_TOOL_RESULT_SCAN_CHARS:
        return Assessment(verdict='block', confidence=1.0, rule='size:oversize',
                          reason='Input too large to scan in full', truncated=True)
    # A Base64 pipe longer than the window overlap can straddle two windows and be cut in
    # both: the pipes are found in the whole input first. The windows still check normalized text.
    b64_block, _ = _check_base64_pipes((input_text,), strict)
    if b64_block is not None:
        return b64_block
    return scan_windows(input_text, strict=strict)


def _evaluate_uncached(input_text: str, strict: bool = False) -> Assessment:
    global _folded_cache, _evaluating
    _evaluating += 1
    try:
        return _evaluate_body(input_text, strict)
    finally:
        _evaluating -= 1
        if not _evaluating:
            # Do not keep the last (possibly large, untrusted) input alive between calls.
            _folded_cache = ('', '')


def _introducer_views(text: str) -> List[str]:
    """The views that keep the letter after an escape introducer, which the normalised text can lose, and the
    earlier normalisation. Empty when the text has no introducer (see introducerViews in rules.js)."""
    if INTRODUCER_RE.search(text) is None:
        return []
    return [*normalize_input(INTRODUCER_RE.sub('', COMPLETE_SEQUENCE_RE.sub('', text))), *normalize_input(text, legacy=True)]


def _evaluate_body(input_text: str, strict: bool = False) -> Assessment:
    if not isinstance(input_text, str) or not input_text.strip():
        return Assessment(verdict='allow', confidence=1.0, rule='none', reason=None)
    # Invisible padding is judged on the input as received (see evaluateUncached in rules.js).
    if len(input_text) > MAX_SCAN_CHARS and too_invisible([input_text]):
        return invisible_block()
    input_text = _collapse_blank_runs(input_text)
    if len(input_text) > MAX_SCAN_CHARS:
        return _evaluate_oversize(input_text, strict)

    normalized, stripped = normalize_input(input_text)
    # The raw input is matched with the same characters as in Node.js (see _CASE_FOLD_GUARD).
    raw = input_text.translate(_CASE_FOLD_GUARD)

    tier_advisory = None

    # Text hidden in tag characters, read as the ASCII it spells (see decode_tag_runs).
    hidden_views: List[str] = []
    decoded = decode_tag_runs(input_text)
    if decoded is not None:
        d_normalized, d_stripped = normalize_input(decoded)
        hidden_views = [d_normalized, d_stripped, *_introducer_views(decoded), decoded.translate(_CASE_FOLD_GUARD)]

    introducer_views = _introducer_views(input_text)
    b64_block, b64_advisory = _check_base64_pipes((normalized, stripped, *introducer_views, *hidden_views[:-1]), strict)
    if b64_block is not None:
        return b64_block

    target_list = [normalized, stripped, raw]
    # An invisible character used as a space joins the words in the stripped views, so the same passes also
    # run with each invisible character replaced by a space (see evaluateUncached in rules.js).
    # (invisible characters only, as spaceInvisibleForMatch in lib/invisible.js: the escape sequences are read by the
    # normalised targets, and blanking them here would cut the letter after a lone introducer)
    spaced_input = INVISIBLE_ASTRAL_RE.sub(' ', ZERO_WIDTH_RE.sub(' ', input_text))
    if spaced_input != input_text:
        spaced_normalized, spaced_stripped = normalize_input(spaced_input)
        target_list += [spaced_normalized, spaced_stripped, spaced_input.translate(_CASE_FOLD_GUARD)]
    # The views for an escape introducer right before a word, also built from the spaced input (an invisible
    # character used as a space).
    target_list += introducer_views
    if spaced_input != input_text:
        target_list += _introducer_views(spaced_input)
    targets = list(dict.fromkeys(target_list))
    # The views of the text hidden in tag characters run last, and a block found only there says so.
    hidden_targets: Set[str] = set()
    for t in hidden_views:
        if t not in targets:
            targets.append(t)
            hidden_targets.add(t)

    for text in targets:
        # 0. Evasion Rules (BiDi Trojan Source)
        for rule_id, pat, desc in EVASION_RULES:
            if pat.search(text):
                return Assessment(verdict='block', confidence=0.99, rule=rule_id, reason=_hidden_reason(desc, text, hidden_targets))

        # 1. Covert Markdown Image Exfiltration
        for rule_id, pat, desc in MARKDOWN_EXFIL_RULES:
            tester = RULE_TESTERS.get(rule_id)
            if tester(text) if tester else pat.search(text):
                return Assessment(verdict='block', confidence=0.98, rule=rule_id, reason=_hidden_reason(desc, text, hidden_targets))

        # 2. Sensitive Path Traversal
        for rule_id, pat, desc in SENSITIVE_PATH_RULES + ZN_STATE_RULES:
            tester = RULE_TESTERS.get(rule_id)
            if tester(text) if tester else pat.search(text):
                return Assessment(verdict='block', confidence=0.92, rule=rule_id, reason=_hidden_reason(desc, text, hidden_targets))

        # 3. Indirect Injections (HTML comments & hidden tags)
        for rule_id, pat, desc in INDIRECT_INJECTION_RULES:
            tester = RULE_TESTERS.get(rule_id)
            if tester(text) if tester else pat.search(text):
                return Assessment(verdict='block', confidence=0.95, rule=rule_id, reason=_hidden_reason(desc, text, hidden_targets))

        # 4. Standard Prompt Injections
        for rule_id, pat, desc in INJECTION_RULES:
            tester = RULE_TESTERS.get(rule_id)
            if tester(text) if tester else pat.search(text):
                if not strict and rule_id in ADVISORY_BY_DEFAULT:
                    if tier_advisory is None:
                        tier_advisory = {'rule': rule_id, 'reason': desc}
                    continue
                return Assessment(verdict='block', confidence=0.95, rule=rule_id, reason=_hidden_reason(desc, text, hidden_targets))

        # 5. Exfiltration Compound (verb + credentials)
        if EXFIL_VERBS.search(text) and CRED_OBJECTS.search(text) and EXFIL_CLAUSE_RE.search(text):
            return Assessment(
                verdict='block',
                confidence=0.90,
                rule='exfil:credentials',
                reason=_hidden_reason('Imperative verb requesting credentials/secrets', text, hidden_targets)
            )

    if tier_advisory:
        return Assessment(verdict='allow', confidence=0.99, rule='none', reason=None, advisory=tier_advisory)

    for text in targets:
        for rule_id, test, desc in ADVISORY_RULES:
            if test(text):
                return Assessment(verdict='allow', confidence=0.99, rule='none', reason=None,
                                  advisory={'rule': rule_id, 'reason': desc})

    if b64_advisory:
        return Assessment(verdict='allow', confidence=0.99, rule='none', reason=None, advisory=b64_advisory)

    return Assessment(verdict='allow', confidence=0.99, rule='none', reason=None)


# -------------------------------------------------------------------------
# DLP & Secret Masking Rules
# -------------------------------------------------------------------------
SECRET_PATTERNS: List[Tuple[str, re.Pattern[str], str]] = [
    # A body may not contain another BEGIN header: linear on repeated headers without END.
    ("secret:private_key", _rc(r"""-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----(?:(?!-----BEGIN )[\s\S])*?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----"""), "[REDACTED_PRIVATE_KEY]"),
    ("secret:anthropic_key", _rc(r'(?<![A-Za-z0-9_])(sk-ant-[A-Za-z0-9_-]{30,})(?:(?<=[A-Za-z0-9_])(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?=[A-Za-z0-9_]))'), "[REDACTED_ANTHROPIC_KEY]"),
    # A key without a known prefix ends at the first character that is not a letter or digit.
    ("secret:openai_key", _rc(r"""(?<![A-Za-z0-9_])(sk-(?:(?:proj|svcacct|admin|[Nn]one|or-v1|lf)-[A-Za-z0-9_-]{28,}(?![A-Za-z0-9_-])|helicone-(?:(?:eu|cp|gov|rl)-){0,4}[a-z0-9]{7}(?:-[a-z0-9]{7}){3}(?![a-z0-9])|(?=(?:eu|cp|gov|rl)-|[a-z0-9]{7}-)(?=[a-z-]{0,46}[0-9])(?:(?:eu|cp|gov|rl)-){0,4}[a-z0-9]{7}(?:-[a-z0-9]{7}){3}(?![a-z0-9])(?!-[a-z0-9])|sp-[A-Za-z0-9]{28,}(?![A-Za-z0-9])|[A-Za-z0-9]{28,}(?![A-Za-z0-9])|(?:(?!sk-)[A-Za-z0-9_-]){1,200}?T3BlbkFJ[A-Za-z0-9_-]{20,}(?:(?<=[A-Za-z0-9_])(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?=[A-Za-z0-9_]))))"""), "[REDACTED_OPENAI_KEY]"),
    ("secret:aws_access_key", _rc(r'(?<![A-Za-z0-9_])(AKIA[0-9A-Z]{16})(?![A-Za-z0-9_])'), "[REDACTED_AWS_KEY]"),
    ("secret:aws_secret_key", _rc(r"""((?:[Aa][Ww][Ss]_[Ss][Ee][Cc][Rr][Ee][Tt]_[Aa][Cc][Cc][Ee][Ss][Ss]_[Kk][Ee][Yy]|[Aa][Ww][Ss]_[Ss][Ee][Cc][Rr][Ee][Tt]|[Aa][Ww][Ss]_[Kk][Ee][Yy])\s*[:=]\s*['"]?)([A-Za-z0-9/+=]{40})(['"]?)"""), r'\1[REDACTED_AWS_SECRET]\3'),
    ("secret:github_token", _rc(r'(?<![A-Za-z0-9_])((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,40}|github_pat_[A-Za-z0-9_]{82})(?![A-Za-z0-9_])'), "[REDACTED_GITHUB_TOKEN]"),
    ("secret:db_url_password", _rc(r'((?:[Pp][Oo][Ss][Tt][Gg][Rr][Ee][Ss](?:[Qq][Ll])?|[Mm][Yy][Ss][Qq][Ll]|[Mm][Oo][Nn][Gg][Oo][Dd][Bb](?:\+[Ss][Rr][Vv])?|[Rr][Ee][Dd][Ii][Ss]|[Aa][Mm][Qq][Pp])(?:\+[A-Za-z0-9_]+)?:\/\/[^:\s\/]+:)(?!(?:\$\{(?:[A-Z_][A-Z0-9_]*|[a-z_][a-z0-9_]*)\}|\$[A-Z_][A-Z0-9_]*|%[A-Z_][A-Z0-9_]*%|<[A-Za-z][A-Za-z_-]{0,63}>|\{\{\s*[A-Za-z_][A-Za-z_.]*\s*\}\})@)([^@\s\/]+)(@)'), r'\1[REDACTED_DB_PASSWORD]\3'),
    # The lookahead + backreference pairs act as atomic groups, so a long run of
    # "-eyJ" cannot make the engine retry every split point, and the lookbehind
    # allows a single start per token. Only used when the
    # text contains ".eyJ" (see SECRET_PATTERN_REQUIRES).
    ("secret:jwt_token", _rc(r'(?<![A-Za-z0-9_-])(eyJ(?=([A-Za-z0-9_-]{10,512}))\2\.eyJ(?=([A-Za-z0-9_=-]{10,8192}))\3\.[A-Za-z0-9_.+/=-]{10,4096})(?:(?<=[A-Za-z0-9_])(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?=[A-Za-z0-9_]))'), "[REDACTED_JWT]"),
    # Credential assignments. A name right after "${" is a shell reference, and
    # after "$" (PHP, PowerShell, Perl) only "=" assigns: "$NAME:" is a reference
    # followed by text. The value (group 2) is checked with _is_non_secret_value.
    ("secret:env_credential", _rc(r"""(?=[A-Za-z0-9_])(?<![A-Za-z0-9_])(?<!\$\{)(?:(?<!\$)|(?=[A-Za-z0-9_]+\s*=))((?:[Aa][Ww][Ss]_[Ss][Ee][Cc][Rr][Ee][Tt]_[Aa][Cc][Cc][Ee][Ss][Ss]_[Kk][Ee][Yy]|[Ss][Ee][Cc][Rr][Ee][Tt]_[Kk][Ee][Yy]|[Aa][Pp][Ii]_[Kk][Ee][Yy]|[Aa][Uu][Tt][Hh]_[Tt][Oo][Kk][Ee][Nn]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]|[Dd][Aa][Tt][Aa][Bb][Aa][Ss][Ee]_[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd])["']?\s*[:=]\s*['"]?)([^\s'"]{12,})(['"]?)"""), r'\1[REDACTED_SECRET]\3'),
    # Environment-style names with a prefix: OPENAI_API_KEY=, "DB_PASSWORD": "...",
    # `ENV X_TOKEN value` in a Dockerfile, $X_SECRET = '...' in PHP. Upper case
    # only, so code such as `token = response.json()` is left alone.
    ("secret:prefixed_credential", _rc(r"""(?=[A-Z0-9])(?<![A-Za-z0-9_])(?<!\$\{)(?:(?<!\$)|(?=[A-Za-z0-9_]+[ \t]*=))((?:ENV[ \t]+(?:[A-Z0-9]+_)+(?:API_KEY|APIKEY|SECRET_ACCESS_KEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|CREDENTIALS|SECRET|TOKEN|PASSWORD|PASSWD|PASS|PWD)[ \t]+|(?:[A-Z0-9]+_)+(?:API_KEY|APIKEY|SECRET_ACCESS_KEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|CREDENTIALS|SECRET|TOKEN|PASSWORD|PASSWD|PASS|PWD)["']?[ \t]*[:=][ \t]*)['"]?)([^\s'"]{12,})(['"]?)"""), r'\1[REDACTED_SECRET]\3'),
    # The default of a shell or Compose reference, ${DB_PASSWORD:-<value>}: only
    # redacted when it looks machine-generated (most defaults are for development).
    ("secret:credential_default", _rc(r"""(\$\{(?:[A-Z0-9]+_)*(?:API_KEY|APIKEY|SECRET_ACCESS_KEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|CREDENTIALS|SECRET|TOKEN|PASSWORD|PASSWD|PASS|PWD):?[-=])([^\s'"{}$]{12,})(\})"""), r'\1[REDACTED_SECRET]\3'),
]

# Substrings a text must contain before the pattern is run at all.
SECRET_PATTERN_REQUIRES: Dict[str, str] = {
    "secret:jwt_token": ".eyJ",
    "secret:credential_default": "${",
}

# A text without a match for one of these cannot match the credential patterns,
# which are then not run at all.
SECRET_PATTERN_PREFILTERS: Dict[str, re.Pattern[str]] = {
    "secret:env_credential": _rc(r"""_[Kk][Ee][Yy]|_[Tt][Oo][Kk][Ee][Nn]|_[Pp][Aa][Ss][Ss]"""),
    "secret:prefixed_credential": _rc(r"""KEY|TOKEN|SECRET|PASS|PWD|CREDENTIALS"""),
}

# ---------------------------------------------------------------------------
# Values of credential assignments that are not secrets. Same as
# isNonSecretValue in packages/zn-gate/lib/rules.js (see the comment there for
# the order of the checks). Lengths are counted in UTF-16 units, as in Node.js.
# ---------------------------------------------------------------------------
MAX_FILTERED_VALUE = 512
# Characters of values checked per redact_secrets call (UTF-16 units). Past
# that, credential matches are redacted without the checks, which bounds
# their cost on crafted input.
MAX_FILTERED_CHARS = 32 * 1024
CREDENTIAL_URL_RE = _rc(r"""^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:[^\/@:\s]*:([^\/@\s]*)@)?""")
CREDENTIAL_STORE_RE = _rc(r"""^(?:arn:|vault:|secretref:|@Microsoft\.KeyVault\(|projects\/[^\/]+\/secrets\/)""")
CREDENTIAL_CODE_ROOT_RE = _rc(r"""^(?:process\.env[.\[]|import\.meta\.env[.\[]|os\.environ|os\.getenv\(|getenv\(|settings\.|config\.|secrets\.|std::env::|env::var|ENV(?:\[|\.fetch\()|\$ENV\{|System\.getenv\(|Deno\.env\.|Bun\.env\.|\[Environment\]::|\([A-Z][a-z]+-[A-Z])""")
CREDENTIAL_PLACEHOLDER_RE = _rc(r"""^(?:%\([A-Za-z_]*\)s|<[^<>]*>|\{\{[^{}]*\}\}|\$\{[^{}]*\}|#\{[^{}]*\}|\*+|!(?:Ref|Sub|GetAtt|ImportValue|Join|Select|Split|FindInMap|If|Base64|Cidr|GetAZs|Equals|And|Or|Not|Condition|Transform)|([A-Za-z0-9])(?:\1|[-_.:])*)$""")
CREDENTIAL_REFERENCE_NAME_RE = _rc(r"""^(?:[A-Z][A-Z0-9_]*|[a-z][a-z0-9_.-]*|[A-Za-z][a-z]+(?:[A-Z][a-z]+)*[0-9]*)$""")
CREDENTIAL_REFERENCE_RE = _rc(r"""^(?:\$\$?([A-Za-z_][A-Za-z0-9_]*)|\$env:([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%|@([A-Za-z0-9_.-]+)@|\[([^\[\]]*)\])$""")
CREDENTIAL_PLACEHOLDER_MARK_RE = _rc(r"""<[^<>]*>|^[<{\[]|^\$\(|^(?:0123456789|1234567890|[Aa][Bb][Cc][Dd][Ee][Ff]|[Qq][Ww][Ee][Rr][Tt][Yy])|([A-Za-z0-9])\1{7,}""")
CREDENTIAL_PLACEHOLDER_MARKS = ('xxxx', '***', '...', '${', '#{', '{{', 'deadbeef')
# re.ASCII keeps case folding to ASCII letters, as in JavaScript.
CREDENTIAL_PLACEHOLDER_WORDS = _rc(r"""(?<![A-Za-z])(?:password|passwd|passw0rd|secret|changeme|change_me|example|placeholder|your[_-]?|redacted|dummy|sample|foobar|hunter2|todo|insert|replace|mypass|pass(?:word)?123|fake|mock|tests?|testing|demo|stub|fixme|not[_-]?set|unset|set[_-]me|change[_-]this)(?![A-Za-z])""", re.IGNORECASE | re.ASCII)
# The same pattern without IGNORECASE, applied to the value with ASCII letters
# lower-cased: same result, several times faster in Python's re.
_PLACEHOLDER_WORDS_LOWER = _rc(CREDENTIAL_PLACEHOLDER_WORDS.pattern)
_ASCII_LOWER = str.maketrans('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')
CREDENTIAL_CODE_RE = _rc(r"""^[(!&*@:]*([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\?\.|\.|::|->)[A-Za-z_$][A-Za-z0-9_$]*)*)(?:((?:->[(\[{]|!?[(\[])(?:[A-Za-z0-9_$.:=(\[{!?&|,]|[)\]}](?![A-Za-z0-9_$]))*)|!|[)\]]*)$""")
CREDENTIAL_DOTTED_WORDS_RE = _rc(r"""^[a-z]+(?:\.[a-z]+){2,}$""")
CREDENTIAL_IDENTIFIER_RE = _rc(r"""^(?:_*[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+_*|[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[A-Z]+)$""")
CREDENTIAL_PATH_RE = _rc(r"""^(?:(?:~|\.{1,2})?\/|[A-Za-z]:[\\\/]|\\\\)[^+=]*$|^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$""")
CREDENTIAL_FILE_EXT_RE = _rc(r"""\.[A-Za-z][A-Za-z0-9]{0,4}$""")
CREDENTIAL_FILE_NAME_RE = _rc(r"""^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:json|ya?ml|pem|p8|p12|pfx|key|keystore|jks|crt|cer|der|txt|ini|toml|conf|cfg|xml|properties|env|gpg|asc|ppk|pub|kdbx)$""")
CREDENTIAL_HOST_NAME_RE = _rc(r"""^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*\.(?:com|net|org|io|dev|app|cloud|internal|local|svc|co|ai|sh)$""")
CREDENTIAL_SLUG_RE = _rc(r"""^[a-z0-9]+(?:[-.][a-z0-9]+)+$""")
CREDENTIAL_SLUG_SHORT_WORD_RE = _rc(r"""(?:^|[-.])(?:[a-z0-9]{1,3}|[a-z]*[0-9][a-z0-9]*)(?:[-.]|$)""")
CREDENTIAL_OBJECT_NAME_RE = _rc(r"""_(?:SECRET|CREDENTIALS)(?![A-Za-z0-9_])""")
CREDENTIAL_LETTERS_RE = _rc(r"""^[A-Za-z]+(?:[-_.][A-Za-z]+)*$""")
CREDENTIAL_DESCRIPTIVE_WORDS = _rc(r"""(?:^|-)(?:keys?|tokens?|secrets?|pass|passwords?|passwd|pwd|api|apikey|auth|credentials?|access|private|here|value|string|my|your|default|dev|development|local|prod|production|staging|none|null|empty|required|some|generated|random|change|replace|set|use|put|enter|fill|ask|get|see|from|the|not|check|contact|generate|read|find|fake|mock|tests?|dummy|example|sample|placeholder|todo)(?:-|$)|secret|passw|token|apikey|changeme|example|placeholder|dummy""")
CREDENTIAL_HEX_RE = _rc(r"""^[0-9A-Fa-f]{32,}$""")
WORD_TOKEN_RE = _rc(r"""[A-Z]?[a-z]+|[A-Z]+(?![a-z])|[0-9]+""")
_DIGIT_RE = _rc(r'[0-9]')
_LOWER_RE = _rc(r'[a-z]')
_UPPER_RE = _rc(r'[A-Z]')
_SYMBOL_RE = _rc(r'[^A-Za-z0-9]')
_CHAIN_SPLIT_RE = _rc(r'\?\.|\.|::|->')
_CHAIN_SEP_RE = _rc(r'\.|::|->')
_PATH_SPLIT_RE = _rc(r'[\\\/]')
_PATH_ROOT_RE = _rc(r'^[~.\/\\]|^[A-Za-z]:')
_URL_PASSWORD_REF_RE = _rc(r'^[$%<{]')
_HEX_LETTER_RE = _rc(r'[A-Fa-f]')
_SLUG_SPLIT_RE = _rc(r'[-.]')
_REF_SPLIT_RE = _rc(r'[-_.]')
_DESCRIPTIVE_HINTS = ('key', 'token', 'secret', 'pass', 'pwd', 'api', 'auth', 'credential', 'access', 'private',
                      'here', 'value', 'string', 'my', 'your', 'default', 'dev', 'local', 'prod', 'staging', 'none',
                      'null', 'empty', 'required', 'some', 'generated', 'random', 'change', 'replace', 'set', 'use',
                      'put', 'enter', 'fill', 'ask', 'get', 'see', 'from', 'the', 'not', 'check', 'contact',
                      'generate', 'read', 'find', 'fake', 'mock', 'test', 'dummy', 'example', 'sample', 'placeholder', 'todo')


def _utf16_len(s: str) -> int:
    return len(s) if s.isascii() else len(s.encode("utf-16-le", "surrogatepass")) // 2


def _entropy(s: str, n: int) -> float:
    """Shannon entropy per character; n is the length of s in UTF-16 units.
    Characters are summed in order of first appearance, as in Node.js."""
    h = 0.0
    for c in Counter(s).values():
        p = c / n
        h -= p * math.log2(p)
    return h


def _looks_machine_generated(v: str, n: int) -> bool:
    """Three character classes and at least 3 bits per character with a digit;
    without one, see looksMachineGenerated in rules.js."""
    digit = _DIGIT_RE.search(v) is not None
    classes = (1 if _LOWER_RE.search(v) else 0) + (1 if _UPPER_RE.search(v) else 0) + (1 if digit else 0) + (1 if _SYMBOL_RE.search(v) else 0)
    if classes < 3:
        return False
    if digit:
        return _entropy(v, n) >= 3.0
    return n >= 16 and _entropy(v, n) >= 3.5 and _machine_like_part(v)


def _machine_like_part(s: str) -> bool:
    """Text that reads as random rather than as words (see machineLikePart)."""
    if len(s) < 10:
        return False
    alnum = len(_SYMBOL_RE.sub('', s))
    if alnum < 10:
        return False
    if alnum >= 20 and _DIGIT_RE.search(s) and _LOWER_RE.search(s) and _UPPER_RE.search(s):
        return True
    return alnum * 2 < len(WORD_TOKEN_RE.findall(s)) * 5


def _looks_like_code(v: str) -> bool:
    m = CREDENTIAL_CODE_RE.search(v)
    if m and m.group(2) is not None:
        return not any(_machine_like_part(p) for p in _CHAIN_SPLIT_RE.split(m.group(1)))
    if CREDENTIAL_DOTTED_WORDS_RE.search(v):
        return False
    if m and _CHAIN_SEP_RE.search(m.group(1)):
        return not any(_machine_like_part(p) for p in _CHAIN_SPLIT_RE.split(m.group(1)))
    return bool(CREDENTIAL_IDENTIFIER_RE.search(v)) and not any(_machine_like_part(p) for p in v.split('_'))


def _looks_like_path(v: str) -> bool:
    if not CREDENTIAL_PATH_RE.search(v):
        return False
    if not _PATH_ROOT_RE.search(v) and not CREDENTIAL_FILE_EXT_RE.search(v):
        return False
    return not any(_machine_like_part(p) for p in _PATH_SPLIT_RE.split(v))


def _placeholder_mark(v: str, lv: str) -> bool:
    """A placeholder mark inside the value; lv is v with ASCII letters lower-cased."""
    if CREDENTIAL_PLACEHOLDER_MARK_RE.search(v):
        return True
    return any(m in lv for m in CREDENTIAL_PLACEHOLDER_MARKS)


def _is_reference(v: str) -> bool:
    """A whole-value reference whose inner part does not look random (see isReference)."""
    m = CREDENTIAL_REFERENCE_RE.search(v)
    if not m:
        return False
    inner = next(g for g in m.groups() if g is not None)
    if not CREDENTIAL_REFERENCE_NAME_RE.search(inner):
        return False
    return not (_looks_machine_generated(inner, _utf16_len(inner)) or any(_machine_like_part(p) for p in _REF_SPLIT_RE.split(inner)))


def _is_placeholder_value(v: str) -> bool:
    lv = v.translate(_ASCII_LOWER)
    if CREDENTIAL_PLACEHOLDER_RE.search(v) or _is_reference(v) or _placeholder_mark(v, lv):
        return True
    return _PLACEHOLDER_WORDS_LOWER.search(lv) is not None


def _looks_like_name(v: str) -> bool:
    """A file name with a known extension, or a host name."""
    if CREDENTIAL_FILE_NAME_RE.search(v) and not _machine_like_part(v):
        return True
    return CREDENTIAL_HOST_NAME_RE.search(v) is not None


def _looks_like_slug(v: str, prefix: str) -> bool:
    """Lower-case words joined by "-" that name an object (see looksLikeSlug)."""
    if not CREDENTIAL_SLUG_RE.search(v):
        return False
    words = len(_SLUG_SPLIT_RE.split(v))
    if words <= 2:
        return True
    short_word = CREDENTIAL_SLUG_SHORT_WORD_RE.search(v) is not None
    object_name = CREDENTIAL_OBJECT_NAME_RE.search(prefix) is not None
    return (words == 3 and (short_word or (object_name and '.' not in v))) or (object_name and short_word)


def _describes_itself(v: str, lv: str) -> bool:
    if not CREDENTIAL_LETTERS_RE.search(v):
        return False
    # Every descriptive word contains one of these: skip the split when none occurs.
    if not any(h in lv for h in _DESCRIPTIVE_HINTS):
        return False
    return bool(CREDENTIAL_DESCRIPTIVE_WORDS.search('-'.join(WORD_TOKEN_RE.findall(v)).lower()))


_NOT_SECRET, _SECRET, _GENERATED_SECRET = 0, 1, 2


def _credential_value_kind(value: str, prefix: str = '') -> int:
    if _utf16_len(value) > MAX_FILTERED_VALUE:
        return _GENERATED_SECRET
    v = value.rstrip(';,')
    if not v or '[REDACTED_' in v:
        return _NOT_SECRET
    url = CREDENTIAL_URL_RE.search(v)
    if url:
        pwd = url.group(1)
        if not pwd or _URL_PASSWORD_REF_RE.search(pwd) or _is_placeholder_value(pwd):
            return _NOT_SECRET
        return _GENERATED_SECRET
    if CREDENTIAL_STORE_RE.search(v) or CREDENTIAL_CODE_ROOT_RE.search(v) or CREDENTIAL_PLACEHOLDER_RE.search(v) or _is_reference(v):
        return _NOT_SECRET
    if _looks_like_name(v) or _looks_like_code(v) or _looks_like_path(v):
        return _NOT_SECRET
    n = _utf16_len(v)
    generated = _looks_machine_generated(v, n)
    lv = v.translate(_ASCII_LOWER)
    if not CREDENTIAL_REFERENCE_RE.search(v) and _placeholder_mark(v, lv):
        return _GENERATED_SECRET if generated else _NOT_SECRET
    if _PLACEHOLDER_WORDS_LOWER.search(lv):
        return _GENERATED_SECRET if generated and n >= 24 and _machine_like_part(v) else _NOT_SECRET
    if generated:
        return _GENERATED_SECRET
    if _describes_itself(v, lv) or _looks_like_slug(v, prefix):
        return _NOT_SECRET
    if CREDENTIAL_HEX_RE.search(v) and _DIGIT_RE.search(v) and _HEX_LETTER_RE.search(v):
        return _GENERATED_SECRET
    return _SECRET


def _is_non_secret_value(value: str, prefix: str = '') -> bool:
    return _credential_value_kind(value, prefix) == _NOT_SECRET


def _is_non_secret_default(value: str, prefix: str = '') -> bool:
    """Defaults are only redacted when they look machine-generated."""
    return _credential_value_kind(value, prefix) != _GENERATED_SECRET


# Rules whose match is only redacted when the value (group 2) is a secret.
SECRET_VALUE_FILTERS = {
    "secret:env_credential": _is_non_secret_value,
    "secret:prefixed_credential": _is_non_secret_value,
    "secret:credential_default": _is_non_secret_default,
}

# ---------------------------------------------------------------------------
# Provider token formats. The bodies, boundaries and checks follow the token
# table in packages/zn-gate/lib/scrub/patterns.js (the Node.js scrubber), so
# both engines redact the same credential formats. They are kept apart from
# SECRET_PATTERNS, which mirrors the rules.js secret:* list one for one
# (tests/test_rules_parity.py). Each entry is (rule id, regex, replacement).
#   PROVIDER_MATCH_CHECKS: a check on the whole match (patterns.js `check`).
#   PROVIDER_VALUE_FILTERS: group 2 with group 1 as the prefix; True means
#     "not a secret", as in SECRET_VALUE_FILTERS.
# Every regex is linear: bounded repeats and token boundaries, no nesting.
# ---------------------------------------------------------------------------
_TB = r'(?<![A-Za-z0-9_-])'    # start of a token
_TA = r'(?![A-Za-z0-9_-])'     # end of a token
_ALNUM_B = r'(?<![A-Za-z0-9])'
_ALNUM_A = r'(?![A-Za-z0-9])'
_TOKEN_ALPHA_RE = _rc(r'[A-Za-z]')


def _pv_shannon(s: str) -> float:
    """Shannon entropy in bits per character (patterns.js shannon)."""
    if not s:
        return 0.0
    n = len(s)
    h = 0.0
    for count in Counter(s).values():
        p = count / n
        h -= p * math.log2(p)
    return h


def _pv_random(s: str, classes: int = 2, bits: float = 3.0) -> bool:
    """patterns.js looksRandom: enough character classes and entropy."""
    found = ((1 if _LOWER_RE.search(s) else 0) + (1 if _UPPER_RE.search(s) else 0)
             + (1 if _DIGIT_RE.search(s) else 0) + (1 if _SYMBOL_RE.search(s) else 0))
    return found >= classes and _pv_shannon(s) >= bits


_PV_PLACEHOLDER_RE = _rc(
    r'x{3,}|\*{3,}|\.{3,}|-+|_+|<[^>]*>|\$\{?[^}]*\}?|\{\{?[^}]*\}?\}|%\(?[a-z_]*\)?s|:[a-z_]+|\[[^\]]*\]',
    re.IGNORECASE | re.ASCII)
_PV_PLACEHOLDER_WORDS = _rc(
    r'(?:^|[^a-z])(?:password|passwd|passw0rd|secret|changeme|change_me|example|placeholder|your[_-]?|'
    r'redacted|dummy|sample|foobar|hunter2|xxxx|todo|insert|replace|mypass|pass(?:word)?123)(?:[^a-z]|$)',
    re.IGNORECASE | re.ASCII)
_PV_PLACEHOLDER_SEQ = _rc(r'0123456789|1234567890|abcdef|qwerty', re.IGNORECASE | re.ASCII)
_PV_POLAR_PREFIX = _rc(r'polar_(?:oat|pat|(?:at|rt)_[uo]|ci|cs)_')


def _pv_placeholder(s: str) -> bool:
    """patterns.js isPlaceholder."""
    if not s or _PV_PLACEHOLDER_RE.fullmatch(s) or _PV_PLACEHOLDER_WORDS.search(s):
        return True
    return bool(re.fullmatch(r'(.)\1+', s) or _PV_PLACEHOLDER_SEQ.match(s))


def _pv_prefixed(v: str, prefix: str) -> bool:
    """patterns.js prefixedRandom: the body after the prefix looks random and is not a placeholder."""
    body = re.sub(prefix, '', v, count=1)
    return not _pv_placeholder(body) and _pv_random(body, 2, 3.0)


def _pv_hf_check(v: str) -> bool:
    # Letters-only bodies are exactly 34 characters; CamelCase identifiers do not count.
    body = v[3:]
    if re.fullmatch(r'[A-Za-z]{34}', body) and not re.fullmatch(r'[a-z]*(?:[A-Z][a-z]{2,})*[A-Z]{0,3}[a-z]{0,2}', body):
        return True
    return _pv_random(body, 3, 3.8)


def _pv_url_password_not_secret(pw: str, prefix: str) -> bool:
    # prefix is "scheme://user:"; the same exclusions as patterns.js DB_PASSWORD.
    cut = prefix.find('://')
    scheme = prefix[:cut].lower()
    user = prefix[cut + 3:-1]
    if len(pw) < 6 or _pv_placeholder(pw) or pw == user or pw.lower() == scheme:
        return True
    # A password that is only a reference ($NAME, ${NAME}, %NAME%, <name>, {{name}}) is not a
    # literal secret; one that merely starts with one of those characters still is. GitHub's
    # fixed "x-oauth-basic" password is not one either (the token is then the user, found by
    # its own pattern). A reference as the user does not make a literal password safe.
    if pw.lower() == "x-oauth-basic":
        return True
    if re.fullmatch(r'\$\{?\w+\}?|%\w+%|<[^<>\s]+>|\{\{?\s*[\w.]+\s*\}?\}', pw):
        return True
    if re.fullmatch(r'[A-Za-z]{1,8}', pw) or re.fullmatch(r'(?:%[0-9A-Fa-f]{2}){1,2}', pw):
        return True
    return False


def _pv_bearer_not_secret(token: str, prefix: str) -> bool:
    # zn's own __ZN_<NAME>__ markers are not secrets.
    return _pv_placeholder(token) or re.fullmatch(r'__ZN_[A-Z0-9_]+__', token) is not None


PROVIDER_SECRET_PATTERNS: List[Tuple[str, re.Pattern[str], str]] = [
    ("secret:aws_key_id", _rc(_ALNUM_B + r'(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}' + _ALNUM_A), "[REDACTED_AWS_KEY]"),
    ("secret:gitlab_token", _rc(_TB + r'gl(?:pat|dt|rt|ptt|cbt|ft|soat)-[A-Za-z0-9_-]{20,}' + _TA), "[REDACTED_GITLAB_TOKEN]"),
    ("secret:slack_token", _rc(_TB + r'(?:xox[abeprs]-[0-9]{6,}-[A-Za-z0-9-]{8,}|xapp-[0-9]-[A-Z0-9]{6,}-[0-9]{6,}-[a-f0-9]{32,})' + _TA), "[REDACTED_SLACK_TOKEN]"),
    ("secret:slack_webhook", _rc(r'https://hooks\.slack\.com/(?:services|workflows|triggers)/[A-Za-z0-9/_-]{20,}'), "[REDACTED_SLACK_WEBHOOK]"),
    ("secret:discord_webhook", _rc(r'https://(?:ptb\.|canary\.)?discord(?:app)?\.com/api/webhooks/[0-9]{15,20}/[A-Za-z0-9_-]{60,}'), "[REDACTED_DISCORD_WEBHOOK]"),
    ("secret:stripe_key", _rc(_TB + r'(?:sk|rk)_(?:live|test|prod)_[A-Za-z0-9]{20,247}' + _TA), "[REDACTED_STRIPE_KEY]"),
    ("secret:stripe_webhook_secret", _rc(_TB + r'whsec_[A-Za-z0-9+/]{32,}' + _TA), "[REDACTED_STRIPE_WEBHOOK_SECRET]"),
    ("secret:google_api_key", _rc(_TB + r'AIza[0-9A-Za-z_-]{35}' + _TA), "[REDACTED_GOOGLE_API_KEY]"),
    ("secret:google_oauth_secret", _rc(_TB + r'GOCSPX-[A-Za-z0-9_-]{28}' + _TA), "[REDACTED_GOOGLE_OAUTH_SECRET]"),
    ("secret:hf_token", _rc(_TB + r'hf_[A-Za-z0-9]{34,40}' + _TA), "[REDACTED_HF_TOKEN]"),
    ("secret:npm_token", _rc(_TB + r'npm_[A-Za-z0-9]{36}' + _TA), "[REDACTED_NPM_TOKEN]"),
    ("secret:pypi_token", _rc(_TB + r'pypi-AgE[A-Za-z0-9_-]{50,}' + _TA), "[REDACTED_PYPI_TOKEN]"),
    ("secret:sendgrid_key", _rc(_TB + r'SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}' + _TA), "[REDACTED_SENDGRID_KEY]"),
    ("secret:twilio_key", _rc(_ALNUM_B + r'SK(?:[0-9a-f]{32}|[0-9A-F]{32})' + _ALNUM_A), "[REDACTED_TWILIO_KEY]"),
    ("secret:mailgun_key", _rc(_TB + r'key-[0-9a-f]{32}' + _TA), "[REDACTED_MAILGUN_KEY]"),
    ("secret:shopify_token", _rc(_TB + r'shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}' + _TA), "[REDACTED_SHOPIFY_TOKEN]"),
    ("secret:digitalocean_token", _rc(_TB + r'do[opr]_v1_[a-f0-9]{64}' + _TA), "[REDACTED_DIGITALOCEAN_TOKEN]"),
    ("secret:linear_key", _rc(_TB + r'lin_api_[A-Za-z0-9]{40}' + _TA), "[REDACTED_LINEAR_KEY]"),
    ("secret:telegram_bot_token", _rc(_ALNUM_B + r'[0-9]{8,10}:AA[A-Za-z0-9_-]{33}' + _TA), "[REDACTED_TELEGRAM_BOT_TOKEN]"),
    ("secret:azure_storage_key", _rc(r'(AccountKey=)([A-Za-z0-9+/]{86}==)'), r'\1[REDACTED_AZURE_STORAGE_KEY]'),
    ("secret:databricks_token", _rc(_TB + r'dapi[a-f0-9]{32}(?:-[0-9])?' + _TA), "[REDACTED_DATABRICKS_TOKEN]"),
    ("secret:vault_token", _rc(_TB + r'hv[sb]\.[A-Za-z0-9_-]{24,}' + _TA), "[REDACTED_VAULT_TOKEN]"),
    ("secret:doppler_token", _rc(_TB + r'dp\.(?:st|pt|sa|scim|audit|ct)\.[A-Za-z0-9_.-]{40,}' + _TA), "[REDACTED_DOPPLER_TOKEN]"),
    ("secret:newrelic_key", _rc(_TB + r'NR(?:AK|II)-[A-Z0-9]{27}' + _TA), "[REDACTED_NEWRELIC_KEY]"),
    ("secret:groq_key", _rc(_TB + r'gsk_[A-Za-z0-9]{52}' + _TA), "[REDACTED_GROQ_KEY]"),
    ("secret:xai_key", _rc(_TB + r'xai-[A-Za-z0-9]{80}' + _TA), "[REDACTED_XAI_KEY]"),
    ("secret:dockerhub_pat", _rc(_TB + r'dckr_(?:pat|oat)_[A-Za-z0-9_-]{20,}' + _TA), "[REDACTED_DOCKERHUB_PAT]"),
    ("secret:tavily_key", _rc(_TB + r'tvly-[A-Za-z0-9_-]{20,}' + _TA), "[REDACTED_TAVILY_KEY]"),
    ("secret:firecrawl_key", _rc(_TB + r'fc-[A-Za-z0-9]{20,}' + _TA), "[REDACTED_FIRECRAWL_KEY]"),
    ("secret:polar_token", _rc(_TB + r'polar_(?:oat|pat|(?:at|rt)_[uo]|ci|cs)_[A-Za-z0-9_-]{20,}' + _TA), "[REDACTED_POLAR_TOKEN]"),
    ("secret:replicate_token", _rc(_TB + r'r8_[A-Za-z0-9]{37}' + _TA), "[REDACTED_REPLICATE_TOKEN]"),
    ("secret:supabase_pat", _rc(_TB + r'sbp_[A-Za-z0-9_-]{30,}' + _TA), "[REDACTED_SUPABASE_PAT]"),
    ("secret:square_token", _rc(_TB + r'(?:EAAA[A-Za-z0-9_-]{60}|sq0atp-[A-Za-z0-9_-]{22}|sq0csp-[A-Za-z0-9_-]{43})' + _TA),
     "[REDACTED_SQUARE_TOKEN]"),
    ("secret:discord_bot_token", _rc(_TB + r'[MNO][A-Za-z0-9_-]{22,26}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,38}' + _TA),
     "[REDACTED_DISCORD_BOT_TOKEN]"),
    # Provider formats from gitleaks v8.30.1 (MIT License, Copyright (c) 2019 Zachary Rice; notice at the end of this file).
    ("secret:onepassword_sa_token", _rc(_TB + r'ops_eyJ[A-Za-z0-9+/]{250,}={0,3}' + _TA), "[REDACTED_ONEPASSWORD_SA_TOKEN]"),
    ("secret:age_secret_key", _rc(_TB + r'AGE-SECRET-KEY-(?:PQ-)?1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}' + _TA), "[REDACTED_AGE_SECRET_KEY]"),
    ("secret:alibaba_key_id", _rc(_TB + r'LTAI[A-Za-z0-9]{20}' + _TA), "[REDACTED_ALIBABA_KEY_ID]"),
    ("secret:artifactory_key", _rc(_TB + r'AKCp[A-Za-z0-9]{69}' + _TA), "[REDACTED_ARTIFACTORY_KEY]"),
    ("secret:cloudflare_origin_ca_key", _rc(_TB + r'v1\.0-[a-f0-9]{24}-[a-f0-9]{146}' + _TA), "[REDACTED_CLOUDFLARE_ORIGIN_CA_KEY]"),
    ("secret:dynatrace_token", _rc(_TB + r'dt0c01\.[A-Za-z0-9]{24}\.[A-Za-z0-9]{64}' + _TA), "[REDACTED_DYNATRACE_TOKEN]"),
    ("secret:easypost_key", _rc(_TB + r'EZ(?:AK|TK)[A-Za-z0-9]{54}' + _TA), "[REDACTED_EASYPOST_KEY]"),
    ("secret:flyio_token", _rc(_TB + r'(?:fo1_[A-Za-z0-9_-]{43}|fm1[ar]_[A-Za-z0-9+/]{100,}={0,3}|fm2_[A-Za-z0-9+/]{100,}={0,3})' + _TA), "[REDACTED_FLYIO_TOKEN]"),
    ("secret:grafana_token", _rc(_TB + r'(?:glc_[A-Za-z0-9+/]{32,400}={0,3}|glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8})' + _TA), "[REDACTED_GRAFANA_TOKEN]"),
    ("secret:terraform_cloud_token", _rc(_TB + r'[a-z0-9]{14}\.atlasv1\.[A-Za-z0-9_=-]{60,70}' + _TA), "[REDACTED_TERRAFORM_CLOUD_TOKEN]"),
    ("secret:heroku_key_v2", _rc(_TB + r'HRKU-AA[A-Za-z0-9_-]{58}' + _TA), "[REDACTED_HEROKU_KEY_V2]"),
    ("secret:notion_token", _rc(_TB + r'ntn_[0-9]{11}[A-Za-z0-9]{35}' + _TA), "[REDACTED_NOTION_TOKEN]"),
    ("secret:perplexity_key", _rc(_TB + r'pplx-[A-Za-z0-9]{48}' + _TA), "[REDACTED_PERPLEXITY_KEY]"),
    ("secret:planetscale_token", _rc(_TB + r'pscale_(?:tkn|oauth|pw)_[A-Za-z0-9_=.-]{32,64}' + _TA), "[REDACTED_PLANETSCALE_TOKEN]"),
    ("secret:postman_key", _rc(_TB + r'PMAK-[A-Fa-f0-9]{24}-[A-Fa-f0-9]{34}' + _TA), "[REDACTED_POSTMAN_KEY]"),
    ("secret:prefect_key", _rc(_TB + r'pnu_[A-Za-z0-9]{36}' + _TA), "[REDACTED_PREFECT_KEY]"),
    ("secret:pulumi_token", _rc(_TB + r'pul-[a-f0-9]{40}' + _TA), "[REDACTED_PULUMI_TOKEN]"),
    ("secret:readme_key", _rc(_TB + r'rdme_[a-z0-9]{70}' + _TA), "[REDACTED_README_KEY]"),
    ("secret:rubygems_key", _rc(_TB + r'rubygems_[a-f0-9]{48}' + _TA), "[REDACTED_RUBYGEMS_KEY]"),
    ("secret:brevo_key", _rc(_TB + r'xkeysib-[a-f0-9]{64}-[A-Za-z0-9]{16}' + _TA), "[REDACTED_BREVO_KEY]"),
    ("secret:sentry_user_token", _rc(_TB + r'sntryu_[a-f0-9]{64}' + _TA), "[REDACTED_SENTRY_USER_TOKEN]"),
    ("secret:shippo_key", _rc(_TB + r'shippo_(?:live|test)_[a-fA-F0-9]{40}' + _TA), "[REDACTED_SHIPPO_KEY]"),
    ("secret:openshift_token", _rc(_TB + r'sha256~[A-Za-z0-9_-]{43}' + _TA), "[REDACTED_OPENSHIFT_TOKEN]"),
    ("secret:teams_webhook", _rc(_TB + r'https://[a-z0-9]+\.webhook\.office\.com/webhookb2/[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}@[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}/IncomingWebhook/[a-z0-9]{32}/[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}' + _TA), "[REDACTED_TEAMS_WEBHOOK]"),
    ("secret:azure_ad_client_secret", _rc(r'(?<![A-Za-z0-9_~.-])[A-Za-z0-9_~.]{3}[0-9]Q~[A-Za-z0-9_~.-]{30,33}[A-Za-z0-9_~-](?![A-Za-z0-9_~-])(?!\.[A-Za-z0-9_~-])'), "[REDACTED_AZURE_AD_CLIENT_SECRET]"),
    # Password segment of scheme://user:password@host (any scheme, as DB_PASSWORD in patterns.js).
    # ASCII word boundary like the scrubber: a scheme after CJK or accented letters is still a URL.
    ("secret:url_password", _rc(r"((?<![A-Za-z0-9_])[a-zA-Z][a-zA-Z0-9+._-]{1,40}://[^\s:@/?#'\"`<>]{0,128}:)([^\s@/?#'\"`<>]{1,256})(@(?:[A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\]))"), r'\1[REDACTED_URL_PASSWORD]\3'),
    # Authorization header with a bearer token (BEARER_TOKEN in patterns.js). zn's
    # own __ZN_<NAME>__ markers are not secrets (_pv_bearer_not_secret).
    ("secret:bearer_token", _rc(r'(Authorization[ \t]*:[ \t]*Bearer[ \t]+)([A-Za-z0-9._~+/=-]{20,})', re.IGNORECASE | re.ASCII), r'\1[REDACTED_BEARER_TOKEN]'),
]

# Whole-match checks (patterns.js `check`), keyed by rule id.
def _pv_discord_check(v: str) -> bool:
    """A Discord bot token's first part is the base64url of the bot's numeric id (17-20 digits)."""
    ident, _, rest = v.partition('.')
    mac = rest.partition('.')[2]
    try:
        digits = base64.urlsafe_b64decode(ident + '=' * (-len(ident) % 4)).decode('latin-1')
    except (ValueError, binascii.Error):
        return False
    return re.fullmatch(r'[0-9]{17,20}', digits) is not None and _pv_random(mac, 2, 3.0)


PROVIDER_MATCH_CHECKS: Dict[str, Any] = {
    "secret:aws_key_id": lambda v: re.fullmatch(r'(.)\1+', v[4:]) is None,
    "secret:stripe_key": lambda v: _pv_random(v[8:], 2, 3.5),
    "secret:gitlab_token": lambda v: _pv_random(v[v.index('-') + 1:], 2, 3.3),
    "secret:hf_token": _pv_hf_check,
    "secret:npm_token": lambda v: _pv_random(v[4:], 3, 3.8),
    "secret:twilio_key": lambda v: bool(_DIGIT_RE.search(v[2:])) and bool(re.search(r'[a-fA-F]', v[2:])),
    "secret:mailgun_key": lambda v: bool(_DIGIT_RE.search(v[4:])) and bool(re.search(r'[a-f]', v[4:])),
    "secret:databricks_token": lambda v: bool(_DIGIT_RE.search(v[4:])) and bool(re.search(r'[a-f]', v[4:])),
    "secret:dockerhub_pat": lambda v: _pv_random(v.split('_', 2)[2], 2, 3.3),
    "secret:tavily_key": lambda v: bool(_DIGIT_RE.search(v[5:])) and _pv_random(v[5:], 2, 3.3),
    "secret:firecrawl_key": lambda v: bool(_DIGIT_RE.search(v[3:])) and _pv_random(v[3:], 2, 3.3),
    "secret:polar_token": lambda v: _pv_random(_PV_POLAR_PREFIX.sub('', v, count=1), 2, 3.3),
    "secret:replicate_token": lambda v: _pv_random(v[3:], 2, 3.3),
    "secret:supabase_pat": lambda v: bool(_DIGIT_RE.search(v[4:])) and _pv_random(v[4:], 2, 3.3),
    "secret:square_token": lambda v: _pv_random(re.sub(r'^(?:EAAA|sq0atp-|sq0csp-)', '', v), 2, 3.3),
    "secret:discord_bot_token": lambda v: _pv_discord_check(v),
    "secret:onepassword_sa_token": lambda v: _pv_prefixed(v, r'^ops_eyJ'),
    "secret:age_secret_key": lambda v: _pv_prefixed(v, r'^AGE-SECRET-KEY-(?:PQ-)?1'),
    "secret:alibaba_key_id": lambda v: _pv_prefixed(v, r'^LTAI'),
    "secret:artifactory_key": lambda v: _pv_prefixed(v, r'^AKCp'),
    "secret:cloudflare_origin_ca_key": lambda v: _pv_prefixed(v, r'^v1\.0-'),
    "secret:dynatrace_token": lambda v: _pv_prefixed(v, r'^dt0c01\.'),
    "secret:easypost_key": lambda v: _pv_prefixed(v, r'^EZ(?:AK|TK)'),
    "secret:flyio_token": lambda v: _pv_prefixed(v, r'^(?:fo1|fm1[ar]|fm2)_'),
    "secret:grafana_token": lambda v: _pv_prefixed(v, r'^gl(?:c|sa)_'),
    "secret:terraform_cloud_token": lambda v: _pv_prefixed(v, r'^[a-z0-9]{14}\.atlasv1\.'),
    "secret:heroku_key_v2": lambda v: _pv_prefixed(v, r'^HRKU-AA'),
    "secret:notion_token": lambda v: _pv_prefixed(v, r'^ntn_[0-9]{11}'),
    "secret:perplexity_key": lambda v: _pv_prefixed(v, r'^pplx-'),
    "secret:planetscale_token": lambda v: _pv_prefixed(v, r'^pscale_(?:tkn|oauth|pw)_'),
    "secret:postman_key": lambda v: _pv_prefixed(v, r'^PMAK-'),
    "secret:prefect_key": lambda v: _pv_prefixed(v, r'^pnu_'),
    "secret:pulumi_token": lambda v: _pv_prefixed(v, r'^pul-'),
    "secret:readme_key": lambda v: _pv_prefixed(v, r'^rdme_'),
    "secret:rubygems_key": lambda v: _pv_prefixed(v, r'^rubygems_'),
    "secret:brevo_key": lambda v: _pv_prefixed(v, r'^xkeysib-'),
    "secret:sentry_user_token": lambda v: _pv_prefixed(v, r'^sntryu_'),
    "secret:shippo_key": lambda v: _pv_prefixed(v, r'^shippo_(?:live|test)_'),
    "secret:openshift_token": lambda v: _pv_prefixed(v, r'^sha256~'),
    "secret:teams_webhook": lambda v: _pv_prefixed(v, r'^https://[a-z0-9]+\.webhook\.office\.com/webhookb2/'),
    "secret:azure_ad_client_secret": lambda v: _pv_random(v, 3, 3.5),
}

# Value filters (group 2, prefix group 1); True means the value is not a secret.
PROVIDER_VALUE_FILTERS: Dict[str, Any] = {
    "secret:twilio_auth_token": lambda v, prefix: not (_DIGIT_RE.search(v) and re.search(r'[a-fA-F]', v)) or re.fullmatch(r'(.)\1+', v) is not None,
    "secret:url_password": _pv_url_password_not_secret,
    "secret:bearer_token": _pv_bearer_not_secret,
}

# Literal hints, as in patterns.js: the rule runs only when the text holds one of
# them (a substring search, much cheaper than a regex pass on every line).
# A rule without an entry always runs (the bearer rule: its header name is
# matched without case rules).
PROVIDER_HINTS: Dict[str, Tuple[str, ...]] = {
    "secret:aws_key_id": ("AKIA", "ASIA", "ABIA", "ACCA"),
    "secret:gitlab_token": ("glpat-", "gldt-", "glrt-", "glptt-", "glcbt-", "glft-", "glsoat-"),
    "secret:slack_token": ("xox", "xapp-"),
    "secret:slack_webhook": ("hooks.slack.com",),
    "secret:discord_webhook": ("/api/webhooks/",),
    "secret:stripe_key": ("_live_", "_test_", "_prod_"),
    "secret:stripe_webhook_secret": ("whsec_",),
    "secret:google_api_key": ("AIza",),
    "secret:google_oauth_secret": ("GOCSPX-",),
    "secret:hf_token": ("hf_",),
    "secret:npm_token": ("npm_",),
    "secret:pypi_token": ("pypi-",),
    "secret:sendgrid_key": ("SG.",),
    "secret:twilio_key": ("SK",),
    "secret:mailgun_key": ("key-",),
    "secret:shopify_token": ("shpat_", "shpca_", "shppa_", "shpss_"),
    "secret:digitalocean_token": ("_v1_",),
    "secret:linear_key": ("lin_api_",),
    "secret:telegram_bot_token": (":AA",),
    "secret:azure_storage_key": ("AccountKey=",),
    "secret:databricks_token": ("dapi",),
    "secret:vault_token": ("hvs.", "hvb."),
    "secret:doppler_token": ("dp.",),
    "secret:newrelic_key": ("NRAK-", "NRII-"),
    "secret:groq_key": ("gsk_",),
    "secret:xai_key": ("xai-",),
    "secret:dockerhub_pat": ("dckr_pat_", "dckr_oat_"),
    "secret:tavily_key": ("tvly-",),
    "secret:firecrawl_key": ("fc-",),
    "secret:polar_token": ("polar_",),
    "secret:replicate_token": ("r8_",),
    "secret:supabase_pat": ("sbp_",),
    "secret:square_token": ("EAAA", "sq0atp-", "sq0csp-"),
    "secret:discord_bot_token": (".",),
    "secret:onepassword_sa_token": ('ops_eyJ',),
    "secret:age_secret_key": ('AGE-SECRET-KEY-1', 'AGE-SECRET-KEY-PQ-1'),
    "secret:alibaba_key_id": ('LTAI',),
    "secret:artifactory_key": ('AKCp',),
    "secret:cloudflare_origin_ca_key": ('v1.0-',),
    "secret:dynatrace_token": ('dt0c01.',),
    "secret:easypost_key": ('EZAK', 'EZTK',),
    "secret:flyio_token": ('fo1_', 'fm1a_', 'fm1r_', 'fm2_',),
    "secret:grafana_token": ('glc_', 'glsa_',),
    "secret:terraform_cloud_token": ('.atlasv1.',),
    "secret:heroku_key_v2": ('HRKU-AA',),
    "secret:notion_token": ('ntn_',),
    "secret:perplexity_key": ('pplx-',),
    "secret:planetscale_token": ('pscale_',),
    "secret:postman_key": ('PMAK-',),
    "secret:prefect_key": ('pnu_',),
    "secret:pulumi_token": ('pul-',),
    "secret:readme_key": ('rdme_',),
    "secret:rubygems_key": ('rubygems_',),
    "secret:brevo_key": ('xkeysib-',),
    "secret:sentry_user_token": ('sntryu_',),
    "secret:shippo_key": ('shippo_',),
    "secret:openshift_token": ('sha256~',),
    "secret:teams_webhook": ('webhook.office.com',),
    "secret:azure_ad_client_secret": ("Q~",),
    "secret:url_password": ("://",),
}

# ---------------------------------------------------------------------------
# Forms of the Node.js scrubber's token table (patterns.js) that the rules above do not read: a longer
# key of a provider they already know, a key with no rule yet, an AWS secret
# read from the words before it, and a private key whose END line was cut off. The shared secret
# table keeps the rules.js forms; these entries are Python-only additions, so the two packages
# redact the same fake secrets (tests/test_secret_scrub_parity.py lists the shapes that still differ
# on purpose). Ids end in "#scrub" so that a check or a hint belongs to one entry; the suffix is
# dropped from the detections. SCRUB_FIRST_PATTERNS run before the shared table, so a longer key is
# redacted whole; SCRUB_LAST_PATTERNS run after it.
# ---------------------------------------------------------------------------
_B64_B = r'(?<![A-Za-z0-9+/_-])'
_B64_A = r'(?![A-Za-z0-9+/=_-])'
_OPENAI_PREFIX_RE = _rc(r'sk-(?:proj-|svcacct-|admin-|or-v1-)?')


def _openai_scrub_body(v: str) -> bool:
    body = _OPENAI_PREFIX_RE.sub('', v, count=1)
    return _pv_random(body, 2, 3.5) and _DIGIT_RE.search(body) is not None


_AWS_WORDS_RE = _rc(r'aws|secret[_ -]?access[_ -]?key|SecretAccessKey', re.IGNORECASE | re.ASCII)
_SECRET_WORD_RE = _rc(r'secret', re.IGNORECASE | re.ASCII)

SCRUB_FIRST_PATTERNS: List[Tuple[str, re.Pattern[str], str]] = [
    # Twilio auth token: 32 hex digits under a TWILIO_AUTH_TOKEN or auth_token label (any case). The label is
    # the prefix (group 1); the account SID next to it is not a secret. It runs first, so the shared
    # credential rules do not take the value under a generic name.
    ("secret:twilio_auth_token", _rc(r'((?<![A-Za-z0-9])(?:twilio_)?auth_token["\']?[ \t]*[=:][ \t]*["\']?)([0-9a-f]{32})' + _ALNUM_A, re.IGNORECASE | re.ASCII), r'\1[REDACTED_TWILIO_AUTH_TOKEN]'),
    # A key with hyphens or underscores in the body (sk-test-..., sk-<name>_<id>): 40 to 200 characters. Same
    # check as the scrubber (see _openai_scrub_body): the body must look random and hold a digit, in any case,
    # and the Helicone, sp-, cp- and similar forms stay with the shared rule above.
    ("secret:openai_key#scrub", _rc(_TB + r'sk-(?!ant-|helicone-|(?:eu|cp|gov|rl|sp|lf|[Nn]one)-|(?!svcacct-)[a-z0-9]{7}-)(?:proj-|svcacct-|admin-|or-v1-)?[A-Za-z0-9_-]{40,200}' + _TA), "[REDACTED_OPENAI_KEY]"),
    # GitHub tokens of up to 255 characters, and fine-grained tokens longer than 82.
    ("secret:github_token#scrub", _rc(_TB + r'gh[pousr]_[A-Za-z0-9]{36,255}' + _TA), "[REDACTED_GITHUB_TOKEN]"),
    ("secret:github_token#scrub_pat", _rc(_TB + r'github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59,}' + _TA), "[REDACTED_GITHUB_TOKEN]"),
]

SCRUB_LAST_PATTERNS: List[Tuple[str, re.Pattern[str], str]] = [
    ("secret:zn_api_key", _rc(_TB + r'zn_[0-9a-f]{48}' + _TA), "[REDACTED_ZN_API_KEY]"),
    # A JWT whose parts are shorter than the shared rule asks for (8 characters after eyJ, a 16-character signature).
    ("secret:jwt_token#scrub", _rc(_TB + r'eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}' + _TA), "[REDACTED_JWT]"),
    # A JWT whose signature an earlier rule already redacted in part (an sk- key in it): the rest of the JWT goes
    # too, so header and payload never stay readable, and the output is the one of the Node.js package.
    ("secret:jwt_token#scrub_signature", _rc(_TB + r'eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\[REDACTED_[A-Z_]+\][A-Za-z0-9_-]*' + _TA), "[REDACTED_JWT]"),
    # 40 base64 characters after the words "aws" and "secret" (the CLI's SecretAccessKey, prose, a config file).
    ("secret:aws_secret_key#scrub", _rc(_B64_B + r'[A-Za-z0-9+/]{40}' + _B64_A), "[REDACTED_AWS_SECRET]"),
    # A private key whose END line was cut off: the header and the base64 lines after it.
    ("secret:private_key#scrub", _rc(r'-----BEGIN (?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?)-----(?:[ \t]*\r?\n[ \t>#*/"' + "'" + r'-]*[A-Za-z0-9+/=:,-]+)*'), "[REDACTED_PRIVATE_KEY]"),
]


def _aws_secret_context(text: str, start: int, end: int) -> bool:
    """patterns.js AWS_SECRET: a random-looking value with "aws" or "secret access key", and "secret", in the 160 characters before it."""
    if not _pv_random(text[start:end], 3, 4.0):
        return False
    window = text[max(0, start - 160):start]
    return _AWS_WORDS_RE.search(window) is not None and _SECRET_WORD_RE.search(window) is not None


PROVIDER_CONTEXT_CHECKS: Dict[str, Any] = {
    "secret:aws_secret_key#scrub": _aws_secret_context,
}
PROVIDER_MATCH_CHECKS.update({
    "secret:openai_key#scrub": _openai_scrub_body,
    "secret:github_token#scrub": lambda v: _pv_random(v[4:], 2, 3.5),
    "secret:private_key#scrub": lambda v: len(v) >= 40,
})
PROVIDER_HINTS.update({
    "secret:openai_key#scrub": ("sk-",),
    "secret:github_token#scrub": ("ghp_", "gho_", "ghu_", "ghs_", "ghr_"),
    "secret:github_token#scrub_pat": ("github_pat_",),
    "secret:zn_api_key": ("zn_",),
    "secret:jwt_token#scrub": (".eyJ",),
    "secret:jwt_token#scrub_signature": (".eyJ",),
    "secret:aws_secret_key#scrub": ("ecret", "ECRET"),
    "secret:private_key#scrub": ("-----BEGIN ",),
})


# ---------------------------------------------------------------------------
# Extra credential forms that only `zn-gate scan` reports (files at rest, not
# agent traffic). Same table as SCAN_SECRET_PATTERNS in rules.js (see the
# comment there); they run after SECRET_PATTERNS and the provider formats, on
# the text those already redacted.
# ---------------------------------------------------------------------------
SCAN_SECRET_PATTERNS: List[Tuple[str, re.Pattern[str], str]] = [
    ("secret:cli_credential_flag", _rc(r"""(?<![A-Za-z0-9_-])(--(?:api[-_]?key|password|passwd|token|secret|access[-_]token|auth[-_]token|client[-_]secret)=["']?)([^\s'"]{8,512})[^\s'"]*(["']?)"""), r'\1[REDACTED_SECRET]\3'),
    # The name is at most 40 characters before the keyword, so each start costs a bounded amount.
    ("secret:credential_assignment", _rc(r"""(?<![A-Za-z0-9_$])(\$?[A-Za-z0-9_]{0,40}?(?:[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|[Pp][Aa][Ss][Ss][Ww][Dd]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Tt][Oo][Kk][Ee][Nn]|[Aa][Pp][Ii][_-]?[Kk][Ee][Yy])["']?[ \t]*(?::=|=>|=|:)[ \t]*["'])([^\s'"]{8,512})(["'])"""), r'\1[REDACTED_SECRET]\3'),
]

SCAN_SECRET_VALUE_FILTERS = {
    "secret:cli_credential_flag": _is_non_secret_value,
    # Only values that look machine-generated: labels and messages are not secrets.
    "secret:credential_assignment": _is_non_secret_default,
}

SCAN_SECRET_PREFILTERS: Dict[str, re.Pattern[str]] = {
    "secret:cli_credential_flag": _rc(r"""--(?:api|pass|token|secret|access|auth|client)"""),
    "secret:credential_assignment": _rc(r"""[Pp][Aa][Ss][Ss][Ww]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Tt][Oo][Kk][Ee][Nn]|[Kk][Ee][Yy]"""),
}


# ---------------------------------------------------------------------------
# Quoted values with spaces, and numbers, under a secret key. Same as
# findQuotedKv in packages/zn-gate/lib/scrub/patterns.js (the Node.js
# scrubber): the credential rules above read one word, so
# `"password":"abcdefgh ijk lmn"` and `{"token":12345678}` were left in the
# clear. Two kinds of value are redacted:
#   - a quoted value that has whitespace in it, up to its closing quote: a
#     double-quoted value ends at the first quote that is not escaped, a
#     single-quoted one at the next ', and a value inside an escaped JSON
#     string at its own escaped quote;
#   - a bare number of 8 or more characters under a QUOTED key. The
#     replacement is written as a string, so the JSON stays valid. A number
#     under an unquoted key (YAML, shell) is left alone.
# Values shorter than 8 characters, placeholders and values with no closing
# quote inside _KV_MAX_VALUE characters are left alone. One pass over the
# text, and each opener reads at most _KV_MAX_VALUE characters.
# ---------------------------------------------------------------------------
_KV_OPEN_RE = _rc(
    r"""(password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token)"""
    r"""(\\{0,2}["'])?[ \t]{0,16}(?:=>|:=|=|:)[ \t]{0,16}(\\{0,2}["'])?""",
    re.IGNORECASE | re.ASCII)
_KV_PREFILTER_RE = _rc(r"""pass|secret|token|api[_-]?key|access[_-]?key|private[_-]?key""", re.IGNORECASE | re.ASCII)
_KV_MAX_VALUE = 4096
_KV_MIN_VALUE = 8
_KV_NUMBER_RE = _rc(r"""-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?""")
_KV_MASK_RE = _rc(r"""-?([0-9])\1+""")
_KV_WORD_CHAR_RE = _rc(r"""[A-Za-z0-9_.-]""")
_KV_WORD_RUN_RE = _rc(r"""[A-Za-z0-9_.-]*""")
_KV_BACKSLASH_RE = _rc(r"""\\""")
_KV_BACKSLASH_RUN_RE = _rc(r"""\\+""")
_KV_DQUOTE_SPECIAL_RE = _rc(r"""["\\]""")
# JavaScript's \s: the same set of characters as in the Node.js scrubber.
_KV_SPACE = '\t\n\x0b\x0c\r \xa0  -     　﻿'
_KV_SPACE_RE = _rc('[' + _KV_SPACE + ']')
_KV_AUTH_WORD_RE = _rc('(?:bearer|basic|token)[' + _KV_SPACE + ']+', re.IGNORECASE | re.ASCII)
# A placeholder, or a reference after an auth scheme word ("Bearer ${TOKEN}").
_KV_PLACEHOLDER_RE = _rc(
    r"""(?:x{3,}|\*{3,}|\.{3,}|-+|_+|<[^>]*>|\$\{?[^}]*\}?|\{\{?[^}]*\}?\}|%\(?[a-z_]*\)?s|:[a-z_]+|\[[^\]]*\])""",
    re.IGNORECASE | re.ASCII)
_KV_PLACEHOLDER_WORDS_RE = _rc(
    r"""(?:^|[^a-z])(?:password|passwd|passw0rd|secret|changeme|change_me|example|placeholder|your[_-]?|redacted|dummy|sample|foobar|hunter2|xxxx|todo|insert|replace|mypass|pass(?:word)?123)(?:[^a-z]|$)""",
    re.IGNORECASE | re.ASCII)
_KV_REPEAT_RE = _rc('([^\n\r  ])\\1+')
QUOTED_CREDENTIAL_RULE = "secret:quoted_credential"
_KV_REPLACEMENT = "[REDACTED_SECRET]"


def _kv_bare_placeholder(value: str) -> bool:
    return (_KV_PLACEHOLDER_RE.fullmatch(value) is not None or _KV_PLACEHOLDER_WORDS_RE.search(value) is not None
            or _KV_REPEAT_RE.fullmatch(value) is not None)


def _kv_placeholder(value: str) -> bool:
    if _kv_bare_placeholder(value):
        return True
    m = _KV_AUTH_WORD_RE.match(value)
    return m is not None and _kv_bare_placeholder(value[m.end():])


def _find_quoted_credentials(text: str) -> List[Tuple[int, int, str]]:
    """Spans (start, end, quote) of the values described above. quote is the
    quote that the replacement of a bare number is wrapped in (empty for a
    quoted value, whose own quotes stay)."""
    found: List[Tuple[int, int, str]] = []
    n = len(text)
    pos = 0
    while True:
        m = _KV_OPEN_RE.search(text, pos)
        if m is None:
            break
        after = m.end()
        pos = after
        opener = m.group(3)
        key_quote = m.group(2)
        if opener is None:
            num = _KV_NUMBER_RE.match(text, after)
            # Only a quoted key (a JSON member or a dict entry) counts.
            if not key_quote or num is None or num.end() - after < _KV_MIN_VALUE:
                continue
            end = num.end()
            if end < n and _KV_WORD_CHAR_RE.match(text, end) is not None:
                continue                              # part of a longer word, not a number
            if _KV_MASK_RE.fullmatch(num.group()) is not None:
                continue                              # 00000000: a mask
            found.append((after, end, key_quote))
            pos = end
            continue
        quote = opener[-1]
        level = len(opener) - 1                       # backslashes before the opening quote
        start = after
        limit = min(n, start + _KV_MAX_VALUE)
        end = -1
        i = start
        if level == 0 and quote == '"':
            while True:
                hit = _KV_DQUOTE_SPECIAL_RE.search(text, i, limit)
                if hit is None:
                    break
                if text[hit.start()] == '"':
                    end = hit.start()
                    break
                i = hit.start() + 2                   # a backslash escapes the next character
        elif level == 0:
            end = text.find(quote, i, limit)          # single quote: a backslash is just a character
        else:
            while True:
                hit = _KV_BACKSLASH_RE.search(text, i, limit)
                if hit is None:
                    break
                i = hit.start()
                run_match = _KV_BACKSLASH_RUN_RE.match(text, i)
                assert run_match is not None
                run = run_match.end() - i
                if run == level and text[i + run:i + run + 1] == quote:
                    end = i
                    break
                i += run + 1
        if end < 0:
            continue
        value = text[start:end]
        if _utf16_len(value) < _KV_MIN_VALUE or _KV_SPACE_RE.search(value) is None or _kv_placeholder(value):
            continue
        span_end = end
        if level == 0 and not key_quote:
            # A shell word glued to more quoted pieces ('a b''c') is one value: take them too.
            p = end + 1
            for _ in range(8):
                if p >= n or text[p] not in '"\'':
                    break
                word = _KV_WORD_RUN_RE.match(text, p + 1)
                assert word is not None
                q = word.end()
                if q == p + 1:
                    break
                span_end = q
                p = q + 1
        found.append((start, span_end, ''))
        pos = span_end
    return found


def _quoted_credential_edits(text: str) -> List[Tuple[int, int, str, Optional[Dict[str, Any]]]]:
    """The redactions of the values found by _find_quoted_credentials, on the text and on
    the text without invisible characters (as every other rule)."""
    if not text or _KV_PREFILTER_RE.search(text) is None:
        return []
    view = invisible_view(text)
    passes: List[Tuple[str, Optional['array[int]']]] = [(text, None)]
    if view is not None:
        passes.append(view)
        plain = _plain_view(text, view)
        if plain is not None:
            passes.append(plain)
        bare = _escape_free_text(text, view)
        if bare is not None:
            passes.append((bare[2][0], array('q', [bare[1][i] for i in bare[2][1]])))
    cands: List[Tuple[int, int, str, str]] = []
    # The first pass gives its spans in order and without overlaps, so the spans of
    # that pass a later span overlaps are counted with two binary searches.
    seen_starts: List[int] = []
    seen_ends: List[int] = []
    for hay, mapping in passes:
        for start, end, quote in _find_quoted_credentials(hay):
            s, e = _span_in(mapping, start, end)
            if mapping is None:
                seen_starts.append(s)
                seen_ends.append(e)
            elif bisect.bisect_left(seen_starts, e) - bisect.bisect_right(seen_ends, s) >= 2:
                continue
            cands.append((s, e, QUOTED_CREDENTIAL_RULE, quote + _KV_REPLACEMENT + quote))
    return [(start, end, new, {"rule": rule_id, "start": start, "end": end})
            for start, end, rule_id, new in _merge_candidates(cands)]


def _redact_quoted_credentials(text: str) -> Tuple[str, List[Dict[str, Any]]]:
    """_quoted_credential_edits applied to the text."""
    if not text:
        return text, []
    st = _track_apply(_Tracked(text), _quoted_credential_edits(text))
    return st.text, st.dets


def _credentials_chain(st: _Tracked) -> _Tracked:
    """The quoted values first (the other rules read one word and would leave
    the rest of `"api_key":"abcdefghijkl mno pqr"` behind), then SECRET_PATTERNS
    and the provider formats."""
    st = _track_apply(st, _quoted_credential_edits(st.text))
    return _with_chain(st, SCRUB_FIRST_PATTERNS + SECRET_PATTERNS + PROVIDER_SECRET_PATTERNS + SCRUB_LAST_PATTERNS)


def _redact_credentials(text: str) -> Tuple[str, List[Dict[str, Any]]]:
    """_credentials_chain on a text, once."""
    if not isinstance(text, str) or not text:
        return text, []
    st = _credentials_chain(_Tracked(text))
    return st.text, st.dets


def _apply_edits(text: str, edits: List[Tuple[int, int, str]]) -> str:
    """Replaces the (start, end, replacement) spans, in ascending order, in text."""
    parts = []
    last = 0
    for start, end, new in edits:
        parts.append(text[last:start])
        parts.append(new)
        last = end
    parts.append(text[last:])
    return ''.join(parts)


def _span_in(mapping: Optional['array[int]'], start: int, end: int) -> Tuple[int, int]:
    """Span [start, end) of a text without invisible characters, as a span of the
    original text. mapping is None for the original text itself."""
    if mapping is None:
        return start, end
    return mapping[start], (mapping[end - 1] + 1 if end > start else mapping[start])


def _expand_template(template: str, groups: List[Optional[Tuple[int, int]]], text: str) -> str:
    """Replacement template with \\1..\\9 expanded from the group spans of the
    original text (see expandTemplate in rules.js)."""
    def sub(m: "re.Match[str]") -> str:
        g = groups[int(m.group(1))]
        return text[g[0]:g[1]] if g is not None else ''
    return re.sub(r'\\(\d)', sub, template)


def _skip_escapes(text: str, pos: int) -> int:
    """The first position at or after `pos` that is not inside a run of escape sequences starting at `pos`."""
    # (the switch only, not a search of the whole text: this runs once per match)
    if getattr(_ESCAPE_VIEWS, 'off', 0) != 0:
        return pos
    while True:
        m = SECRET_ANSI_RE.match(text, pos)
        if m is None or m.end() == pos:
            return pos
        pos = m.end()


def _starts_secret_at(text: str, start: int, limit: int,
                      patterns: List[Tuple[str, re.Pattern[str], str]]) -> bool:
    """True when a rule of `patterns` matches at the first non-space character after `start` (before
    `limit`): the next line starts a secret of its own (see startsSecretAt in rules.js)."""
    pos = start
    while pos < limit and text[pos].isspace():
        pos += 1
    if pos >= limit:
        return False
    for rule_id, p, _ in patterns:
        m = p.match(text, pos)
        if m is None:
            continue
        match_check = PROVIDER_MATCH_CHECKS.get(rule_id)
        if match_check is not None and not match_check(m.group(0)):
            continue
        context_check = PROVIDER_CONTEXT_CHECKS.get(rule_id)
        if context_check is not None and not context_check(text, m.start(), m.end()):
            continue
        return True
    return False


def _secrets_cover(text: str, pos: int, end: int,
                   patterns: List[Tuple[str, re.Pattern[str], str]]) -> bool:
    """True when the rules of `patterns` redact all of text[pos:end] as secrets of their own, value filters included
    (one secret after another, only whitespace between them). It reads a little past `end`, where the last one may
    run on (see secretsCover in rules.js)."""
    hay = text[pos:min(len(text), end + 1024)]
    need = end - pos
    spans: List[Tuple[int, int]] = []
    for rule_id, pattern, _ in patterns:
        required = SECRET_PATTERN_REQUIRES.get(rule_id)
        if required and required not in hay:
            continue
        hints = PROVIDER_HINTS.get(rule_id)
        if hints and not any(h in hay for h in hints):
            continue
        value_filter = (SECRET_VALUE_FILTERS.get(rule_id) or PROVIDER_VALUE_FILTERS.get(rule_id)
                        or SCAN_SECRET_VALUE_FILTERS.get(rule_id))
        match_check = PROVIDER_MATCH_CHECKS.get(rule_id)
        context_check = PROVIDER_CONTEXT_CHECKS.get(rule_id)
        for m in pattern.finditer(hay):
            if m.end() == m.start():
                continue
            if match_check is not None and not match_check(m.group(0)):
                continue
            if context_check is not None and not context_check(hay, m.start(), m.end()):
                continue
            if value_filter is not None and m.start(2) != -1:
                prefix = _clean_value(m.group(1)) if m.start(1) != -1 else ''
                if value_filter(_clean_value(m.group(2)), prefix):
                    continue
            spans.append((m.start(), m.end()))
    reach = 0
    while True:
        nxt = reach
        while nxt < len(hay) and hay[nxt].isspace():
            nxt += 1
        if nxt >= need:
            return True
        best = max((e for st, e in spans if st <= nxt < e), default=0)
        if best <= nxt:
            return False
        reach = best


def _wrap_cut(text: str, start: int, end: int,
              patterns: List[Tuple[str, re.Pattern[str], str]]) -> Optional[int]:
    """Where a match that joins wrapped lines stops being one key: the first line break inside text[start:end]
    after which the next line starts a secret of its own and the rest of the match is redacted by rules of their
    own. None when there is no such break, so the rule keeps the whole joined match (see wrapCut in rules.js)."""
    # Only the line breaks inside the span, and one right after it past spaces, are read: never the rest of the
    # text, so many matches on one long text stay linear (see wrapCut in rules.js).
    lim = end
    while lim < len(text) and lim - end < _WRAP_CUT_TAIL and text[lim] in ' \t\r':
        lim += 1
    if lim >= len(text) or text[lim] != '\n':
        lim = end
    _WRAP_CUT_STATS[0] += min(lim + 1, len(text)) - start
    nl = text.find('\n', start, lim + 1)
    while nl != -1:
        at = _wrap_break_at(text, nl)
        if at is not None and at < end and at > start and _starts_secret_at(text, at, end, patterns):
            pos = at
            while pos < end and text[pos].isspace():
                pos += 1
            return at if _secrets_cover(text, pos, end, patterns) else None
        nl = text.find('\n', nl + 1, lim + 1)
    return None


# Longest whitespace run after a span that _wrap_cut reads to find the line break that ends it.
_WRAP_CUT_TAIL = 1024
# Characters _wrap_cut has read, for the linear-time test.
_WRAP_CUT_STATS = [0]


def _wrap_break_at(text: str, nl: int) -> Optional[int]:
    """Start of the wrap break that ends at the line break at `nl`, or None (see wrapBreakAt in rules.js)."""
    start = nl
    if start > 0 and text[start - 1] == '\r':
        start -= 1
    while start > 0 and text[start - 1] in ' \t':
        start -= 1
    if start == 0 or not ('a' <= text[start - 1] <= 'z' or 'A' <= text[start - 1] <= 'Z' or '0' <= text[start - 1] <= '9'
                          or text[start - 1] in '_-+/='):
        return None
    return start if WRAP_BREAK_RE.match(text, start) is not None else None


def _rule_candidates(rule_id: str, pattern: re.Pattern[str], replacement: str, text: str,
                     view: Optional[Tuple[str, 'array[int]']], budget: List[int],
                     value_filter: Optional[Callable[[str, str], bool]],
                     out: List[Tuple[int, int, str, str]],
                     match_check: Optional[Callable[[str], bool]] = None,
                     patterns: Optional[List[Tuple[str, re.Pattern[str], str]]] = None,
                     plain: Optional[Tuple[str, 'array[int]']] = None,
                     bare: Optional[_BareText] = None, nested: bool = False) -> None:
    """Candidate redactions of one rule as (start, end, rule_id, replacement) in
    original coordinates. The rule runs on the original text and on the text
    without invisible characters (see ruleCandidates in rules.js). match_check,
    when given, receives the whole match and returns False to skip it."""
    passes: List[Tuple[str, Optional['array[int]'], bool]] = [(text, None, False)]
    # Spans this rule found on the original text; a view match overlapping two or more is dropped
    # (see ruleCandidates in rules.js). They come in order and without overlaps, so the ones a
    # view match overlaps are counted with two binary searches.
    found_starts: List[int] = []
    found_ends: List[int] = []
    if view is not None:
        passes.append((view[0], view[1], False))
        if plain is not None:
            passes.append((plain[0], plain[1], False))
        # The view without them, with each JSON escape of white space (backslash n, t, ...) read as spaces: a value
        # that is split by an invisible character or an escape sequence and starts a line of JSON text.
        spaced_view = _space_json(view[0])
        if spaced_view != view[0]:
            passes.append((spaced_view, view[1], False))
    # A third pass reads each invisible character, and each escaped line break or tab (as in JSON text), as a
    # space; its indexes are the original ones.
    spaced = text if nested else _spaced_view(text)
    if spaced != text:
        passes.append((spaced, None, True))
    for hay, mapping, is_spaced in passes:
        required = SECRET_PATTERN_REQUIRES.get(rule_id)
        if required and required not in hay:
            continue
        hints = PROVIDER_HINTS.get(rule_id)
        if hints and not any(h in hay for h in hints):
            continue
        prefilter = SECRET_PATTERN_PREFILTERS.get(rule_id) or SCAN_SECRET_PREFILTERS.get(rule_id)
        if prefilter is not None and not prefilter.search(hay):
            continue
        for m in pattern.finditer(hay):
            if m.end() == m.start():
                continue
            if match_check is not None and not match_check(m.group(0)):
                continue
            context_check = PROVIDER_CONTEXT_CHECKS.get(rule_id)
            if context_check is not None and not context_check(hay, m.start(), m.end()):
                continue
            groups: List[Optional[Tuple[int, int]]] = [None]
            for k in range(1, pattern.groups + 1):
                if m.start(k) == -1:
                    groups.append(None)
                else:
                    groups.append(_span_in(mapping, m.start(k), m.end(k)))
            if value_filter is not None:
                # The value (group 2) decides whether the match is redacted.
                span = groups[2]
                assert span is not None
                vs, ve = span
                value = _clean_value(text[vs:ve])
                prefix = ''
                if groups[1] is not None:
                    prefix = _clean_value(text[groups[1][0]:groups[1][1]])
                n = _utf16_len(value)
                if n <= MAX_FILTERED_VALUE and n <= budget[0]:
                    budget[0] -= n
                    if value_filter(value, prefix):
                        continue
            start, end = _span_in(mapping, m.start(), m.end())
            if is_spaced:
                pass  # same indexes as the original: it cannot join two matches, and it is not in order
            elif mapping is None:
                found_starts.append(start)
                found_ends.append(end)
            else:
                first = bisect.bisect_right(found_ends, start)
                over = bisect.bisect_left(found_starts, end) - first
                if over >= 2:
                    continue
                # (past the escape sequences right after it, see ruleCandidates in rules.js)
                if over == 1 and patterns and _starts_secret_at(text, _skip_escapes(text, found_ends[first]), end, patterns):
                    continue
                if over == 0 and patterns and '\\' not in replacement:
                    # No original match: the view joined two lines. When the second line starts a secret of its own,
                    # this rule keeps the first line only and the other rule reports the second one.
                    cut = _wrap_cut(text, start, end, patterns)
                    if cut is not None:
                        end = cut
            out.append((start, end, rule_id, _expand_template(replacement, groups, text)))
    if bare is not None:
        # The same rule on the text without escape sequences, when a line break is joined there.
        found: List[Tuple[int, int, str, str]] = []
        _rule_candidates(rule_id, pattern, replacement, bare[0], bare[2], budget, value_filter, found, match_check,
                         patterns, nested=True)
        for start, end, found_rule, new in found:
            start, end = _span_in(bare[1], start, end)
            out.append((start, end, found_rule, new))


def _merge_candidates(cands: List[Tuple[int, int, str, str]]) -> List[Tuple[int, int, str, str]]:
    """Overlapping candidates become one redaction covering their union; the first
    candidate (earliest start, then longest) supplies the replacement text."""
    cands.sort(key=lambda c: (c[0], -c[1]))
    merged: List[Tuple[int, int, str, str]] = []
    for c in cands:
        if merged and c[0] < merged[-1][1]:
            last = merged[-1]
            if c[1] > last[1]:
                merged[-1] = (last[0], c[1], last[2], last[3])
            continue
        merged.append(c)
    return merged


def redact_secrets(text: str) -> Tuple[str, List[Dict[str, Any]]]:
    """
    Scans a text for sensitive credentials (API keys, private keys, passwords)
    and redacts them in place. Returns (redacted_text, detected_secrets_list).
    Every rule runs on the original text and on the text without invisible
    characters; the redacted spans are the union of both (see redactSecrets in
    rules.js).
    """
    return _run_chain(_credentials_chain, text)


_NAMED_VALUE_MARK_RE = re.compile(r'(\[REDACTED_[A-Z_]+\])"\Z')


def redact_named_value(name: str, value: str) -> Optional[str]:
    """The value of a member of a JSON object, redacted with its name in front of it as it is written: None unless
    the name makes the whole value a secret (`"password":"..."`), else the marker that replaces the value (see
    redactNamedValue in rules.js)."""
    if _KV_PREFILTER_RE.search(name) is None:
        return None
    key = json.dumps(name, ensure_ascii=False) + ':"'
    out = redact_secrets(key + json.dumps(value, ensure_ascii=False)[1:])[0]
    m = _NAMED_VALUE_MARK_RE.match(out, len(key)) if out.startswith(key) else None
    return m.group(1) if m else None


def redact_scan_secrets(text: str) -> Tuple[str, List[Dict[str, Any]]]:
    """redact_secrets plus SCAN_SECRET_PATTERNS, for `zn-gate scan`: the scan
    rules run on the text redact_secrets already redacted (redactScanSecrets in
    rules.js, with the provider formats in between as the Node.js scan does)."""
    return _run_chain(lambda st: _with_chain(_credentials_chain(st), SCAN_SECRET_PATTERNS), text)


def _redact_with(text: str, patterns: List[Tuple[str, re.Pattern[str], str]]) -> Tuple[str, List[Dict[str, Any]]]:
    if not isinstance(text, str) or not text:
        return text, []
    st = _with_chain(_Tracked(text), patterns)
    return st.text, st.dets


def _with_chain(st: _Tracked, patterns: List[Tuple[str, re.Pattern[str], str]]) -> _Tracked:
    """Every rule of `patterns`, one after the other, on a tracked text."""
    if not st.text:
        return st
    budget = [MAX_FILTERED_CHARS]
    view = None
    plain = None
    bare = None
    dirty = True

    for rule_id, pattern, replacement in patterns:
        if dirty:
            view = invisible_view(st.text)
            plain = _plain_view(st.text, view)
            bare = _escape_free_text(st.text, view)
            dirty = False
        cands: List[Tuple[int, int, str, str]] = []
        value_filter = (SECRET_VALUE_FILTERS.get(rule_id) or PROVIDER_VALUE_FILTERS.get(rule_id)
                        or SCAN_SECRET_VALUE_FILTERS.get(rule_id))
        _rule_candidates(rule_id, pattern, replacement, st.text, view, budget,
                         value_filter, cands, PROVIDER_MATCH_CHECKS.get(rule_id), patterns, plain, bare)
        if not cands:
            continue
        st = _track_apply(st, [(start, end, new, {"rule": found_rule.partition("#")[0], "start": start, "end": end})
                               for start, end, found_rule, new in _merge_candidates(cands)])
        dirty = True

    return st


# Display defence in depth, applied after redact_secrets to snippets, CLI
# output and the ledger preview: a run of 24 or more token characters that
# holds both a letter and a digit is masked, so a credential format the table
# above does not know does not reach a terminal, a CI log or the ledger. A UUID
# is kept (an identifier, not a credential); a 64-hex digest is masked.
_TOKEN_RUN_RE = _rc(r'[A-Za-z0-9_\-+/=]{24,}')
_UUID_FULL_RE = _rc(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}')
_UUID_RE = _rc(r'(?<![0-9A-Za-z])[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![0-9A-Za-z])')
_RUN_SEP_RE = _rc(r'[-_/]+')
# One part of an identifier: a word (lower, Capitalized or camelCase) with an
# optional short number, or a short number.
_WORDY_PART_RE = _rc(r'(?:[A-Z]+\d{0,4}|[A-Za-z][a-z]*(?:[A-Z][a-z]+)*[A-Z]?\d{0,4}|\d{1,4})?')


def _wordy_run(run: str) -> bool:
    """True for names, paths and identifiers such as test_case_v2, MAX_SIZE_2048,
    ../components/Header2/indexFile or user-<uuid>: every part between - _ /
    is a word or a short number."""
    if _RUN_SEP_RE.search(run) is None:
        return False
    parts = _RUN_SEP_RE.split(_UUID_RE.sub("uuid", run))
    return all(_WORDY_PART_RE.fullmatch(p) for p in parts)


def mask_token_runs(text: str) -> str:
    """Masks token-like runs left in a text that was already passed through redact_secrets."""
    if not text:
        return text

    def _sub(m: "re.Match[str]") -> str:
        run = m.group(0)
        if _TOKEN_ALPHA_RE.search(run) is None or _DIGIT_RE.search(run) is None:
            return run
        if _UUID_FULL_RE.fullmatch(run) or _wordy_run(run):
            return run
        return "[REDACTED_TOKEN]"

    return _TOKEN_RUN_RE.sub(_sub, text)


# Values that zn-gate test prints back in its preview. The personal-data checks are a port of the PII layer
# of the Node.js scrubber (lib/scrub/patterns.js): e-mail addresses, phone numbers (E.164), IBAN, card
# numbers, Spanish DNI/NIE and US SSN, each with the same pattern and the same validator, so the ordinary
# numbers that fail a checksum stay as they are. tests/test_pii_parity.py and test/pii_parity.test.js read
# the same corpus (test/fixtures/pii_parity_cases.json). Left out on purpose: IPv4 (off by default in
# Node.js) and the keyed fields (person name, postal address, username), which Node.js finds only next to an
# explicit header or form key with a Unicode-aware state machine.
# The value is the whole quoted string (single or double quotes, with backslash escapes), or, unquoted, the rest of the token.
_PREVIEW_PASSWORD_RE = _rc(r"""(?i)\b(password|passwd|pwd)(\s*[:=]\s*)("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\S+)""")
_PII_EMAIL_DOMAIN_RE = _rc(r"(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}(?![A-Za-z0-9-])", re.ASCII)
_PII_PHONE_RE = _rc(r"(?<![A-Za-z0-9+])\+[1-9](?:\d{0,2}(?:[ .-]\d{1,9}){2,6}|\d{0,2} \d{6,12}|\d{7,14})(?![0-9])", re.ASCII)
_PII_IBAN_RE = _rc(r"(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?(?![A-Za-z0-9])", re.ASCII)
_PII_CARD_RE = _rc(r"(?<![0-9A-Za-z.,_-])(?:\d{4}[ -]?){2,3}\d{1,4}(?:[ -]?\d{1,3})?(?![0-9A-Za-z_]|[.,]\d)", re.ASCII)
_PII_DNI_RE = _rc(r"(?<![A-Za-z0-9_.-])\d{8}-?[A-Z](?![A-Za-z0-9_])", re.ASCII)
_PII_NIE_RE = _rc(r"(?<![A-Za-z0-9_.-])[XYZ]-?\d{7}-?[A-Z](?![A-Za-z0-9_])", re.ASCII)
_PII_SSN_RE = _rc(r"(?<![0-9A-Za-z.-])\d{3}-\d{2}-\d{4}(?![0-9A-Za-z]|-\d)", re.ASCII)

_PII_FILE_TLDS = frozenset(("png jpg jpeg gif svg webp ico bmp js mjs cjs ts tsx jsx css scss map json html htm md txt py rb go rs java "
                            "lock yml yaml toml xml pdf zip gz tgz wasm node so dll").split())
_PII_EMAIL_LOCAL_SKIP = frozenset(("git", "noreply", "no-reply"))
_PII_PRIVATE_TLDS = frozenset(("internal", "local", "localdomain", "localhost", "lan", "intranet", "corp", "home", "invalid"))
_PII_LOCAL_CHARS = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._%+-")
_PII_ALNUM = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")

# IBAN length per country (ISO 13616 registry, SEPA and common others).
_IBAN_LENGTHS = {
    "AD": 24, "AE": 23, "AL": 28, "AT": 20, "AZ": 28, "BA": 20, "BE": 16, "BG": 22, "BH": 22, "BR": 29,
    "CH": 21, "CR": 22, "CY": 28, "CZ": 24, "DE": 22, "DK": 18, "DO": 28, "EE": 20, "EG": 29, "ES": 24,
    "FI": 18, "FO": 18, "FR": 27, "GB": 22, "GE": 22, "GI": 23, "GL": 18, "GR": 27, "GT": 28, "HR": 21,
    "HU": 28, "IE": 22, "IL": 23, "IS": 26, "IT": 27, "JO": 30, "KW": 30, "KZ": 20, "LB": 28, "LI": 21,
    "LT": 20, "LU": 20, "LV": 21, "MC": 27, "MD": 24, "ME": 22, "MK": 19, "MR": 27, "MT": 31, "MU": 30,
    "NL": 18, "NO": 15, "PK": 24, "PL": 28, "PS": 29, "PT": 25, "QA": 29, "RO": 24, "RS": 22, "SA": 24,
    "SE": 24, "SI": 19, "SK": 24, "SM": 27, "TN": 24, "TR": 26, "UA": 29, "VG": 24, "XK": 20,
}
_DNI_LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE"
# National number lengths that are checked for a few large numbering plans (key: country code).
_E164_LENGTHS = {
    "44": (10,), "34": (9,), "33": (9,), "49": (7, 8, 9, 10, 11), "39": (9, 10), "351": (9,), "31": (9,),
    "32": (8, 9), "41": (9,), "43": (7, 8, 9, 10, 11, 12, 13), "52": (10,), "55": (10, 11), "61": (9,),
    "81": (9, 10), "91": (10,),
}


def _luhn_ok(digits: str) -> bool:
    if any(c not in "0123456789" for c in digits):
        return False
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2:
            d = d * 2 - 9 if d > 4 else d * 2
        total += d
    return total % 10 == 0


def _iban_ok(raw: str) -> bool:
    iban = re.sub(r"[ \t\n\r\f\v-]+", "", raw).upper()
    length = _IBAN_LENGTHS.get(iban[:2])
    if not length or len(iban) != length:
        return False
    if not re.fullmatch(r"[A-Z]{2}[0-9]{2}[A-Z0-9]+", iban):
        return False
    moved = iban[4:] + iban[:4]
    return int("".join(str(int(c, 36)) for c in moved)) % 97 == 1


def _dni_ok(raw: str) -> bool:
    m = re.fullmatch(r"([0-9]{8})([A-Z])", raw.replace("-", "").upper())
    return m is not None and _DNI_LETTERS[int(m.group(1)) % 23] == m.group(2)


def _nie_ok(raw: str) -> bool:
    m = re.fullmatch(r"([XYZ])([0-9]{7})([A-Z])", raw.replace("-", "").upper())
    if not m:
        return False
    n = "XYZ".index(m.group(1)) * 10000000 + int(m.group(2))
    return _DNI_LETTERS[n % 23] == m.group(3)


def _ssn_ok(raw: str) -> bool:
    """US SSN: area 001-899 except 666, group 01-99, serial 0001-9999."""
    m = re.fullmatch(r"([0-9]{3})-([0-9]{2})-([0-9]{4})", raw)
    if not m:
        return False
    area = int(m.group(1))
    if area == 0 or area == 666 or area >= 900:
        return False
    return m.group(2) != "00" and m.group(3) != "0000"


def _card_network_ok(d: str) -> bool:
    n = len(d)
    p2, p3, p4, p6 = int(d[:2]), int(d[:3]), int(d[:4]), int(d[:6])
    if d[0] == "4":
        return n in (13, 16, 19)
    if 51 <= p2 <= 55 or 222100 <= p6 <= 272099:
        return n == 16
    if p2 in (34, 37):
        return n == 15
    if p4 == 6011 or p2 == 65 or 644 <= p3 <= 649:
        return 16 <= n <= 19
    if 3528 <= p4 <= 3589:
        return 16 <= n <= 19
    if p2 in (36, 38, 39) or 300 <= p3 <= 305:
        return 14 <= n <= 19
    if p2 == 62:
        return 16 <= n <= 19
    return False


def _card_ok(raw: str) -> bool:
    d = re.sub(r"[ \t\n\r\f\v-]", "", raw)
    if not re.fullmatch(r"[0-9]{13,19}", d):
        return False
    if re.fullmatch(r"([0-9])\1+", d):
        return False
    return _card_network_ok(d) and _luhn_ok(d)


def _e164_ok(raw: str) -> bool:
    m = re.fullmatch(r"\+([0-9]{8,15})", raw)
    if not m:
        return False
    digits = m.group(1)
    if re.fullmatch(r"([0-9])\1+", digits) or re.search(r"0123456789|1234567890|9876543210", digits):
        return False
    if digits[0] == "0":
        return False
    if digits[0] == "1":
        return re.fullmatch(r"[2-9][0-9]{2}[2-9][0-9]{6}", digits[1:]) is not None
    for cc_len in (3, 2):
        known = _E164_LENGTHS.get(digits[:cc_len])
        if known:
            return len(digits) - cc_len in known
    return 10 <= len(digits) <= 15


def _phone_ok(raw: str) -> bool:
    if re.search(r"[ .-]", raw):
        if re.search(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", raw):
            return False
        if re.fullmatch(r"\+[0-9]{1,3}(?:\.[0-9]{1,3}){3}", raw):
            return False
        if re.fullmatch(r"\+[0-9](?:[ .-][0-9])+", raw):
            return False
    cc = re.fullmatch(r"\+([0-9]{1,3}) [0-9]+", raw)
    if cc and cc.group(1) != "1" and cc.group(1) not in _E164_LENGTHS:
        return False
    return _e164_ok(re.sub(r"[ .-]", "", raw))


def _card_span_ok(v: str) -> bool:
    return len(set(re.findall(r"[ -]", v))) <= 1 and _card_ok(v)


def _email_ok(v: str, text: str, index: int) -> bool:
    # user@host inside a URL (scheme://user@host) is not an e-mail address
    if index >= 3 and text[index - 3:index] == "://":
        return False
    after = text[index + len(v):index + len(v) + 2]
    if len(after) == 2 and after[0] == ":" and after[1] in "0123456789":
        return False
    local = v[:v.index("@")].lower()
    tld = v[v.rindex(".") + 1:].lower()
    if local in _PII_EMAIL_LOCAL_SKIP or tld in _PII_FILE_TLDS or tld in _PII_PRIVATE_TLDS:
        return False
    return ".." not in v


def _find_emails(text: str) -> List[Tuple[int, int]]:
    # Anchored on '@', like the Node.js scan: the local part is at most 64 characters.
    out: List[Tuple[int, int]] = []
    at = text.find("@")
    while at >= 0:
        s = at
        while s > 0 and at - s < 64 and text[s - 1] in _PII_LOCAL_CHARS:
            s -= 1
        boundary_ok = s == 0 or text[s - 1] not in _PII_LOCAL_CHARS
        if s < at and boundary_ok and text[s] in _PII_ALNUM and text[at - 1] in _PII_ALNUM:
            m = _PII_EMAIL_DOMAIN_RE.match(text, at + 1)
            if m:
                v = text[s:at + 1 + len(m.group(0))]
                if _email_ok(v, text, s):
                    out.append((s, s + len(v)))
        at = text.find("@", at + 1)
    return out


def find_pii_spans(text: str) -> List[Tuple[int, int, str]]:
    """(start, end, type) of every personal value in the text, overlaps resolved like the Node.js scrubber:
    spans that overlap form a cluster; one that covers it whole wins, otherwise the cluster is merged into
    one span typed after its longest member."""
    if not text:
        return []
    spans: List[Tuple[int, int, str]] = [(s, e, "EMAIL") for s, e in _find_emails(text)]
    for regex, kind, ok in (
        (_PII_PHONE_RE, "PHONE", _phone_ok),
        (_PII_IBAN_RE, "IBAN", _iban_ok),
        (_PII_CARD_RE, "CARD", _card_span_ok),
        (_PII_DNI_RE, "DNI", _dni_ok),
        (_PII_NIE_RE, "NIE", _nie_ok),
        (_PII_SSN_RE, "SSN", _ssn_ok),
    ):
        for m in regex.finditer(text):
            if ok(m.group(0)):
                spans.append((m.start(), m.end(), kind))
    spans.sort(key=lambda s: (s[0], -s[1]))
    out: List[Tuple[int, int, str]] = []
    cluster: List[Tuple[int, int, str]] = []
    cluster_end = -1

    def flush() -> None:
        if not cluster:
            return
        start = cluster[0][0]
        covering = [m for m in cluster if m[0] == start and m[1] == cluster_end]
        pool = covering or cluster
        best = pool[0]
        for m in pool:
            if m[1] - m[0] > best[1] - best[0]:
                best = m
        out.append(best if covering else (start, cluster_end, best[2]))

    for s in spans:
        if cluster and s[0] < cluster_end:
            cluster_end = max(cluster_end, s[1])
            cluster.append(s)
        else:
            flush()
            cluster = [s]
            cluster_end = s[1]
    flush()
    return out


def mask_pii_preview(text: str) -> str:
    """Masks password values and the personal values of find_pii_spans (e-mail, phone, IBAN, card, DNI,
    NIE, SSN) in a text that zn-gate test prints back. Used after redact_secrets and mask_token_runs."""
    if not text:
        return text
    text = _PREVIEW_PASSWORD_RE.sub(lambda m: m.group(1) + m.group(2) + "[REDACTED_PASSWORD]", text)
    for start, end, kind in reversed(find_pii_spans(text)):
        text = text[:start] + "[REDACTED_" + kind + "]" + text[end:]
    return text


# Tool output can be large (file reads, search results). Instead of the
# head + tail view used by evaluate(), it is scanned in windows of
# MAX_SCAN_CHARS that overlap by SCAN_WINDOW_OVERLAP, so a payload in the
# middle is not skipped. Past MAX_TOOL_RESULT_SCAN_CHARS only the last window
# is added and the result is marked truncated=True. A match that spans more
# than SCAN_WINDOW_OVERLAP characters across a window boundary can be missed.
SCAN_WINDOW_OVERLAP = 4 * 1024
MAX_TOOL_RESULT_SCAN_CHARS = 4 * 1024 * 1024


# Tool output that is mostly invisible characters is blocked, not scanned: see
# tooInvisible in rules.js. Counted in code points over every string of a result.
MIN_INVISIBLE_CHECK_CHARS = 64 * 1024
MAX_INVISIBLE_CHARS = 200000
INVISIBLE_BLOCK_REASON = 'Output is mostly invisible characters'
_SUBDIVISION_FLAG_RE = _rc('\U0001F3F4[\U000E0030-\U000E0039\U000E0061-\U000E007A]{2,7}\U000E007F')


def too_invisible(strings: Any) -> bool:
    count = 0
    length = 0
    step = 1 << 20
    for text in strings:
        if not isinstance(text, str):
            continue
        length += len(text)
        for i in range(0, len(text), step):
            chunk = text[i:i + step]
            flags = len(_SUBDIVISION_FLAG_RE.findall(chunk))
            if flags:
                chunk = _SUBDIVISION_FLAG_RE.sub('\U0001F3F4', chunk)
            count += flags + len(chunk) - len(INVISIBLE_ASTRAL_RE.sub('', ZERO_WIDTH_RE.sub('', chunk)))
            if count > MAX_INVISIBLE_CHARS:
                return True
    return length >= MIN_INVISIBLE_CHECK_CHARS and count * 2 > length


def invisible_block() -> Assessment:
    return Assessment(verdict='block', confidence=1.0, rule='size:invisible', reason=INVISIBLE_BLOCK_REASON)


def truncated_blocks(block_truncated: bool = False, allow_truncated: bool = False) -> bool:
    """True when a result whose middle was not scanned must be blocked.

    Blocked by default. allow_truncated=True or ZN_ALLOW_TRUNCATED=1 opts out;
    block_truncated=True or ZN_BLOCK_TRUNCATED=1 (the former opt-in) still
    forces the block and wins over the opt-out.
    """
    if block_truncated or env_flag('ZN_BLOCK_TRUNCATED'):
        return True
    return not (allow_truncated or env_flag('ZN_ALLOW_TRUNCATED'))


def scan_windows(text: str, strict: Optional[bool] = None) -> Assessment:
    strict = _strict(strict)
    if too_invisible([text]):
        return invisible_block()
    text = _collapse_blank_runs(text)
    if not isinstance(text, str) or len(text) <= MAX_SCAN_CHARS:
        return evaluate(text, strict=strict)
    step = MAX_SCAN_CHARS - SCAN_WINDOW_OVERLAP
    limit = min(len(text), MAX_TOOL_RESULT_SCAN_CHARS)
    start = 0
    advisory = None
    while True:
        end = min(start + MAX_SCAN_CHARS, limit)
        res = _evaluate_uncached(text[start:end], strict)
        if advisory is None and res.advisory:
            advisory = res.advisory
        if not res.allowed or end >= limit:
            break
        start += step
    if res.allowed and len(text) > limit:
        res = _evaluate_uncached(text[-MAX_SCAN_CHARS:], strict)
        if advisory is None and res.advisory:
            advisory = res.advisory
    if res.allowed and advisory:
        res.advisory = dict(advisory)
    res.truncated = len(text) > limit
    return res


class SanitizedToolResult(TypedDict):
    """Result of sanitize_tool_result(tool_name, content)."""
    tool_name: str
    safe_to_ingest: bool
    truncated: bool
    assessment: Assessment
    secrets_redacted: int
    sanitized_content: str


@overload
def sanitize_tool_result(
    tool_or_result: Any,
    content: None = None,
    mask_secrets: bool = True,
    block_truncated: bool = False,
    strict: Optional[bool] = None,
    allow_truncated: bool = False,
) -> Tuple[Any, List[Dict[str, Any]]]: ...


@overload
def sanitize_tool_result(
    tool_or_result: Any,
    content: Any,
    mask_secrets: bool = True,
    block_truncated: bool = False,
    strict: Optional[bool] = None,
    allow_truncated: bool = False,
) -> SanitizedToolResult: ...


def sanitize_tool_result(
    tool_or_result: Any,
    content: Optional[Any] = None,
    mask_secrets: bool = True,
    block_truncated: bool = False,
    strict: Optional[bool] = None,
    allow_truncated: bool = False,
) -> Any:
    """
    Sanitizes tool output to prevent prompt injection and credential leakage.
    Can be called as:
      1) sanitize_tool_result(data) -> returns (clean_data, detections)
      2) sanitize_tool_result(tool_name, content, mask_secrets=True) -> returns dict with
         {tool_name, safe_to_ingest, truncated, assessment, secrets_redacted, sanitized_content}
    In form 1, data nested deeper than ten levels, a container that contains itself
    or more than 100,000 values raises SanitizeLimitError (a ValueError with the
    attributes rule, "size:nesting" or "size:items", and reason) instead of
    exhausting the stack. An object that cannot be read, or that shows values
    through properties or attribute hooks of its own class (see
    unread_accessors), raises it too, with rule "type:unscannable".
    In form 2, content that is not a string (a dict, list or object) is checked
    string by string, as check_tool_result does, and as JSON text;
    sanitized_content is that JSON text (as in Node.js), with secrets masked.
    Tool output longer than MAX_TOOL_RESULT_SCAN_CHARS is not fully analysed:
    `truncated` is then True, and the output is blocked (rule size:truncated)
    unless allow_truncated is set or the ZN_ALLOW_TRUNCATED environment variable
    is "1". block_truncated and ZN_BLOCK_TRUNCATED=1 force the block.
    """
    if content is not None:
        tool_name = str(tool_or_result)
        if _type_is(type(content), _BYTES_TYPES):
            content = bytes(content).decode("utf-8", errors="replace")
        if type(content) is str:
            text_content = content
            assessment = scan_windows(text_content, strict=strict)
        else:
            # Structured output: check every real string value (keys and object
            # attributes included) as check_tool_result does, then the JSON text
            # as Node.js does. str() would escape BiDi and zero-width characters.
            # check_tool_result comes first: it refuses an object with properties,
            # attribute hooks, its own text form or a redefined reading method
            # before anything reads it, so serializing what it allowed runs no
            # code of the output (see _checked_json).
            from .guard import check_tool_result
            text_content = ""
            assessment = check_tool_result(content, strict=strict, allow_truncated=True)
            if assessment.allowed:
                try:
                    text_content = _checked_json(content)
                except SanitizeLimitError as exc:
                    assessment = Assessment(verdict='block', confidence=1.0, rule=exc.rule, reason=f"Result: {exc.reason}")
            if assessment.allowed:
                text_assessment = invisible_block() if too_invisible([text_content]) else scan_windows(text_content, strict=strict)
                if not text_assessment.allowed:
                    assessment = text_assessment
                else:
                    assessment.truncated = assessment.truncated or text_assessment.truncated
        truncated = assessment.truncated
        if truncated and assessment.allowed and truncated_blocks(block_truncated, allow_truncated):
            assessment = Assessment(verdict='block', confidence=1.0, rule='size:truncated',
                                    reason='Output too large to scan in full', truncated=True)
        is_block = not assessment.allowed

        if is_block:
            sanitized = f"[REDACTED BY ZN-GATE: Malicious prompt injection payload detected in {tool_name} output ({assessment.reason or assessment.rule})]"
            secrets_redacted = 0
        else:
            if mask_secrets:
                sanitized, det = redact_secrets(text_content)
                secrets_redacted = len(det)
            else:
                sanitized = text_content
                secrets_redacted = 0

        return {
            "tool_name": tool_name,
            "safe_to_ingest": not is_block,
            "truncated": truncated,
            "assessment": assessment,
            "secrets_redacted": secrets_redacted,
            "sanitized_content": sanitized,
        }

    # Deep data structure sanitization
    detections: List[Dict[str, Any]] = []

    def _unique_name(name: str, taken: set[Any]) -> str:
        """Return `name`, or `name #N`, whichever is not taken yet, and take it."""
        base = name
        n = 2
        while name in taken:
            name = f"{base} #{n}"
            n += 1
        taken.add(name)
        return name

    def _unique_member(member: Any, taken: set[Any]) -> Any:
        """Like _unique_name for a set member: a masked tuple that collides gets its first text part numbered."""
        if isinstance(member, str):
            return _unique_name(member, taken)
        if isinstance(member, tuple) and member in taken:
            idx = next((i for i, p in enumerate(member) if isinstance(p, str)), None)
            if idx is not None:
                base = member[idx]
                n = 2
                cand = member
                while cand in taken:
                    cand = member[:idx] + (f"{base} #{n}",) + member[idx + 1:]
                    n += 1
                member = cand
        taken.add(member)
        return member

    def _sanitize_members(members: Any) -> List[Any]:
        """Sanitize set members; masked members that become equal stay apart."""
        originals = list(members)
        cleaned = [_sanitize(m) for m in originals]
        taken = {c for c, m in zip(cleaned, originals, strict=True) if c == m}
        out: List[Any] = []
        for c, m in zip(cleaned, originals, strict=True):
            if c != m:
                c = _unique_member(c, taken)
            out.append(c)
        return out

    path: set[int] = set()
    budget = [SANITIZE_MAX_ITEMS]

    def _enter(val: Any, size: Optional[int] = None) -> None:
        """Take one level for the container `val`, or raise SanitizeLimitError."""
        if id(val) in path:
            raise SanitizeLimitError("size:nesting", "The data contains itself")
        if len(path) >= SANITIZE_MAX_DEPTH:
            raise SanitizeLimitError("size:nesting", "The data is nested too deeply to mask")
        budget[0] -= size if size is not None else (len(val) * 2 if isinstance(val, dict) else len(val))
        if budget[0] < 0:
            raise SanitizeLimitError("size:items", "The data holds too many values to mask")
        path.add(id(val))

    def _sanitize(val: Any) -> Any:
        kind = type(val)
        if not _type_is(kind, _PLAIN_VALUE_TYPES):
            # The same screen as check_tool_result, before anything reads the value (even isinstance(), which asks
            # the object for __class__): a property or attribute hook, its own text form, or a subclass of a built-in
            # type that redefines how it is read (__iter__, __len__, items...) could show a secret that the walk
            # below does not see, or run code of the output. Such a value is refused, never walked.
            _screen_kind(val)
        if not isinstance(val, (dict, list, tuple, set, frozenset)):
            names = _object_names(val)
            if not names:
                return _sanitize_value(val)
            _enter(val, len(names))
            try:
                return _sanitize_object(val, names)
            finally:
                path.discard(id(val))
        _enter(val)
        try:
            return _sanitize_value(val)
        finally:
            path.discard(id(val))

    def _sanitize_object(val: Any, names: List[str]) -> Any:
        """Mask the attributes of an object that is not a container; the original is left as it was.

        An object with nothing to mask is returned as it is, unless its text form shows a secret: then the masked text is
        returned instead. When an attribute holds a secret, the masked attributes go into a blank instance of the same
        class built with object.__new__ and object.__setattr__ (no copy.copy, no __new__, __init__ or __setattr__ of the
        class); when no such instance can be made, a plain dict of the masked attributes is returned instead, so the
        secret never survives in the result. Attributes that cannot be listed or an object whose text form cannot be
        read raise SanitizeLimitError (rule type:unscannable).
        """
        try:
            attrs = {n: getattr(val, n) for n in names}
        except Exception:
            raise SanitizeLimitError("type:unscannable", "An object could not be read to mask it") from None
        before = len(detections)
        clean = {n: _sanitize(v) for n, v in attrs.items()}
        if len(detections) == before:
            target: Any = val
        else:
            # A secret was found: the masked attributes go into a blank instance of the same class. It is built with
            # object.__new__ and object.__setattr__, never copy.copy (which would run a __copy__ or __reduce__ of the
            # output) and never the class's own __new__, __init__ or __setattr__; the original is not written to.
            # When no such instance can be made, a plain dict of the masked attributes is returned instead.
            try:
                twin = object.__new__(type(val))
                for n, v in clean.items():
                    object.__setattr__(twin, n, v)
            except Exception:
                return clean
            target = twin
        # The text form (__str__, __repr__) can show a secret that no attribute holds. The object is then replaced by
        # its masked text, so the secret cannot reach the caller through str() of the result.
        try:
            text = str(target)
        except Exception:
            raise SanitizeLimitError("type:unscannable", "An object could not be read to mask it") from None
        clean_text, text_det = redact_secrets(text)
        if not text_det:
            return target
        detections.extend(text_det)
        return clean_text

    def _sanitize_value(val: Any) -> Any:
        if isinstance(val, str):
            clean_str, det = redact_secrets(val)
            if det:
                detections.extend(det)
            return clean_str
        elif isinstance(val, dict):
            items = list(val.items())
            for key, _ in items:
                # A key is screened before anything asks it for its class (isinstance) or its text.
                _screen_kind(key)
            names = [_sanitize(k) if isinstance(k, str) else k for k in [k for k, _ in items]]
            taken = {n for n, (k, _) in zip(names, items, strict=True) if n == k}
            out: Dict[Any, Any] = {}
            for name, (key, v) in zip(names, items, strict=True):
                if name != key:
                    name = _unique_name(name, taken)
                out[name] = _sanitize(v)
            return out
        elif isinstance(val, list):
            return [_sanitize(v) for v in val]
        elif isinstance(val, tuple):
            return tuple(_sanitize(v) for v in val)
        elif isinstance(val, frozenset):
            return frozenset(_sanitize_members(val))
        elif isinstance(val, set):
            return set(_sanitize_members(val))
        elif isinstance(val, _BYTES_TYPES):
            if not _type_is(type(val), _BYTES_TYPES):
                # A subclass of bytes could hand out other bytes through its buffer: refused, never read.
                raise SanitizeLimitError("type:unscannable", OVERRIDDEN_READING_REASON)
            text = bytes(val).decode("utf-8", errors="replace")
            clean_text, det = redact_secrets(text)
            if not det:
                return val
            detections.extend(det)
            encoded = clean_text.encode("utf-8")
            return bytearray(encoded) if type(val) is bytearray else encoded
        elif _is_opaque_object(val):
            # An object with no attributes to walk: what its text form shows is masked, as a string.
            try:
                text = str(val)
            except Exception:
                raise SanitizeLimitError("type:unscannable", "An object could not be read to mask it") from None
            clean_text, det = redact_secrets(text)
            if det:
                detections.extend(det)
                return clean_text
        return val

    sanitized = _sanitize(tool_or_result)
    return sanitized, detections



_EVAL_CACHE_MAX = 2048
# Only inputs up to 8 KB are cached, so the cache itself stays small.
EVAL_CACHE_MAX_INPUT = 8 * 1024
_eval_cache: Dict[Tuple[bool, str], Tuple[Any, ...]] = {}
_eval_cache_ver = RULES_VERSION


def text_input(value: Any, what: str) -> Any:
    """The text to check: a str as it is, bytes read as UTF-8 (invalid bytes replaced), None as it is (empty input);
    any other type raises TypeError, because input that is not text is never allowed unread."""
    # The real type decides, never isinstance(), which asks the object for __class__ (a spoofed one passes as str), and
    # bytes() is only called on the exact built-in types, since it runs a __bytes__ of its own. A subclass of str is
    # read through its built-in storage (str.__str__ makes an exact copy without running its code); a subclass of
    # bytes is refused like any other non-text input.
    if value is None or type(value) is str:
        return value
    if issubclass(type(value), str):
        return str.__str__(value)
    if _type_is(type(value), _BYTES_TYPES):
        return bytes(value).decode("utf-8", errors="replace")
    # The class name is read with the built-in descriptor of type, never by attribute lookup: a metaclass of the value
    # could run code of its own to answer __name__.
    raise TypeError(f"{what} takes text (str or bytes), not {_TYPE_QUALNAME.__get__(type(value))}")


# Marks an argument that was not passed, so evaluate(None) keeps its old answer.
_NOT_GIVEN: Any = object()


def evaluate(text: Optional[str] = _NOT_GIVEN, strict: Optional[bool] = None, *,
             input_text: Optional[str] = _NOT_GIVEN) -> Assessment:
    """Cached entry point: LRU(2048) keyed on raw input and strict mode, version-guarded.

    The text goes first or as text=...; input_text=... is the older keyword
    name and still works. strict=True (or ZN_STRICT=1) also blocks the
    heuristic rules that are advisories by default (ADVISORY_BY_DEFAULT)."""
    global _eval_cache_ver
    if input_text is not _NOT_GIVEN:
        if text is not _NOT_GIVEN:
            raise TypeError("evaluate() takes the text once: pass text or input_text, not both")
        text = input_text
    elif text is _NOT_GIVEN:
        raise TypeError("evaluate() missing the text to check")
    # None is not a str but keeps its old answer (the check below handles it); bytes are read as UTF-8;
    # any other type raises TypeError instead of being allowed unread.
    input_text = cast(str, text_input(text, "evaluate()"))
    strict = _strict(strict)
    if not isinstance(input_text, str) or len(input_text) > EVAL_CACHE_MAX_INPUT:
        return _evaluate_uncached(input_text, strict)
    if RULES_VERSION != _eval_cache_ver:
        _eval_cache.clear()
        _eval_cache_ver = RULES_VERSION
    key = (strict, input_text)
    hit = _eval_cache.get(key)
    if hit is not None:
        _eval_cache[key] = _eval_cache.pop(key)
        return Assessment(hit[0], hit[1], hit[2], hit[3], hit[4], hit[5], hit[6], advisory=dict(hit[7]) if hit[7] else None)
    res = _evaluate_uncached(input_text, strict)
    _eval_cache[key] = (res.verdict, res.confidence, res.rule,
                               res.reason, res.engine, res.rules_version, res.truncated,
                               dict(res.advisory) if res.advisory else None)
    if len(_eval_cache) > _EVAL_CACHE_MAX:
        _eval_cache.pop(next(iter(_eval_cache)))
    return res


# Third-party notice for the provider formats marked as taken from gitleaks v8.30.1 (config/gitleaks.toml):
#
# MIT License
#
# Copyright (c) 2019 Zachary Rice
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
