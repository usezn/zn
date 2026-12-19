"""A shell pattern or a Windows short name that can name a protected file, judged from the text alone.

`cat ~/.ssh/id_*`, `cat /home/user/.aw?/credentials` and `type C:\\Users\\user\\.aws\\CREDEN~1` name a credential file
without spelling it. The Node gate (globClass in lib/hooks/policy.js) matches such a word against representative protected
paths; this module does the same without looking at the disk. A word is refused when its pattern can match one of the
paths below, under the home folder or, for the names that are protected anywhere, in any folder.

Two deliberate differences from the Node gate, because the Python rules read every text (tool results, prompts), not only
shell commands: a pattern whose last name starts with a wildcard (`*`, `*.env`, `.*`) is not read as a name, so a lone `*`
or a markdown bullet never blocks, and a pattern with more than 512 characters or an expansion over 64 words is not
matched (a long pattern is refused only when it also spells a protected folder).
"""

from __future__ import annotations

import re
from typing import List, Optional, Pattern, Tuple, Union, cast

# Names the Python rules protect in any folder, as folder/file segments (same list as the Node GLOB_EXAMPLES, limited to
# what the Python rules refuse for a plain name).
_ANYWHERE_EXAMPLES = [
    (".aws", "credentials"), (".ssh", "id_rsa"), (".ssh", "id_dsa"), (".ssh", "id_ecdsa"), (".ssh", "id_ed25519"),
    (".netrc",), ("_netrc",), (".docker", "config.json"), (".config", "gh", "hosts.yml"), (".git-credentials",), (".pgpass",),
    (".kube", "config"), (".config", "gcloud", "credentials.db"), (".config", "gcloud", "access_tokens.db"),
    (".config", "gcloud", "application_default_credentials.json"), (".azure", "accessTokens.json"),
    (".azure", "msal_token_cache.json"), (".env",), (".env.local",),
]
# Names protected only in the home folder.
_HOME_EXAMPLES = [(".zn",), (".zn", "config.json"), (".zn", "secrets.age"), (".npmrc",), (".pypirc",)]
_ZN_NAMES = {(".zn",), (".zn", "config.json"), (".zn", "secrets.age")}

_MAX_WORD = 512
_MAX_ALTS = 64
_MAX_BRACE_DEPTH = 8

_GLOB_CHAR_RE = re.compile(r"[*?\[{]")
_WORD_RE = re.compile(r"[^\s\"'`|&;<>()]+")
_BRACE_RE = re.compile(r"\{([^{},]*,[^{}]*)\}")
_ESCAPED_GLOB_RE = re.compile(r"\\([*?\[\]{}])")
_ESCAPE_MAP = {"*": "\ue000", "?": "\ue001", "[": "\ue002", "]": "\ue003", "{": "\ue004", "}": "\ue005"}
_PROTECTED_FOLDER_RE = re.compile(r"\.(?:ssh|aws|zn|env|netrc|kube|docker|azure|gnupg)|id_(?:rsa|dsa|ecdsa|ed25519)|credential", re.IGNORECASE)

# A home folder as the first part of a path, after the home variables were written as `~` (win_path.expand_windows_home_forms).
_HOME_PREFIX_RE = re.compile(
    r"^(?:~[^/]*|\$\{?home\}?|\$env:(?:home|userprofile)|%(?:userprofile|home)%|/home/[^/]+|/users/[^/]+|/root|[a-z]:/users/[^/]+)(?=/|$)",
    re.IGNORECASE,
)
# An 8.3 short name: up to six characters, ~ and digits, an optional extension of up to three (same as the Node gate).
SHORT_NAME_RE = re.compile(r"^([^~\s.:*?\"<>|\\/]{1,6})~[0-9]{1,6}(?:\.([^.\s:*?\"<>|\\/]{1,3}))?$")

_POSIX_CLASSES = {
    "alpha": "a-zA-Z", "digit": "0-9", "alnum": "a-zA-Z0-9", "lower": "a-z", "upper": "A-Z", "xdigit": "0-9a-fA-F",
    "space": " \t\r", "blank": " \t", "punct": "!-/:-@\\[-`{-~",
}
_CLASS_RE = re.compile(r"\[[!^]?\]?(?:\[:[a-z]+:\]|[^\]])*\]")

_STAR = object()
_ONE = object()
Token = Union[str, object, Pattern[str]]


def expand_braces(s: str, depth: int = 0) -> Optional[List[str]]:
    """`a{b,c}` -> ab, ac. None when there are too many alternatives or the lists nest too deep."""
    m = _BRACE_RE.search(s)
    if not m:
        return [s]
    if depth >= _MAX_BRACE_DEPTH:
        return None
    out: List[str] = []
    seen = 0
    for alt in m.group(1).split(","):
        rest = expand_braces(s[:m.start()] + alt + s[m.end():], depth + 1)
        if rest is None:
            return None
        for x in rest:
            seen += 1
            if seen > _MAX_ALTS:
                return None
            if x not in out:
                out.append(x)
    return out


def _class_token(body: str) -> Optional[Pattern[str]]:
    """One bracket expression as a one-character pattern. A class that cannot be read matches any character but `/`."""
    neg = body[:1] in ("!", "^")
    if neg:
        body = body[1:]
    out = ""
    k = 0
    while k < len(body):
        if body.startswith("[:", k):
            end = body.find(":]", k + 2)
            if end != -1:
                ranges = _POSIX_CLASSES.get(body[k + 2:end])
                if ranges is None:
                    return re.compile(r"[^/]")
                out += ranges
                k = end + 2
                continue
        if k + 2 < len(body) and body[k + 1] == "-":
            if body[k] <= body[k + 2]:
                out += re.escape(body[k]) + "-" + re.escape(body[k + 2])
            k += 3
            continue
        out += re.escape(body[k])
        k += 1
    if not out:
        return None if not neg else re.compile(r"[^/]")
    return re.compile(("[^/" if neg else "[") + out + "]", re.IGNORECASE)


def _tokens(seg: str) -> Optional[List[Token]]:
    toks: List[Token] = []
    i = 0
    while i < len(seg):
        c = seg[i]
        if c == "*":
            if not toks or toks[-1] is not _STAR:
                toks.append(_STAR)
        elif c == "?":
            toks.append(_ONE)
        elif c == "[":
            m = _CLASS_RE.match(seg, i)
            if m:
                tok = _class_token(m.group(0)[1:-1])
                if tok is None:
                    return None
                toks.append(tok)
                i = m.end()
                continue
            toks.append(c)
        else:
            toks.append(c.lower())
        i += 1
    return toks


def _one(tok: Token, ch: str) -> bool:
    if tok is _ONE:
        return True
    if isinstance(tok, str):
        return tok == ch.lower()
    return cast("Pattern[str]", tok).match(ch) is not None


def _match_segment(toks: List[Token], s: str) -> bool:
    """Wildcard match of one name in time proportional to pattern times name: on a mismatch the last `*` takes one more character."""
    if sum(1 for t in toks if t is not _STAR) > len(s):
        return False
    p = t = 0
    star = -1
    mark = 0
    while t < len(s):
        if p < len(toks) and toks[p] is _STAR:
            star = p
            p += 1
            mark = t
        elif p < len(toks) and _one(toks[p], s[t]):
            p += 1
            t += 1
        elif star != -1:
            p = star + 1
            mark += 1
            t = mark
        else:
            return False
    while p < len(toks) and toks[p] is _STAR:
        p += 1
    return p == len(toks)


def _resolve(word: str) -> List[str]:
    """The segments of a path with repeated slashes, `.` and `name/..` resolved; leading `..` are kept."""
    out: List[str] = []
    for seg in word.split("/"):
        if seg in ("", "."):
            continue
        if seg == ".." and out and out[-1] != "..":
            out.pop()
            continue
        out.append(seg)
    return out


def _starts_with_name(seg: str) -> bool:
    """A last name that starts with a literal dot or underscore and has a second literal character (`.e*`, `_n?trc`)."""
    return len(seg) >= 2 and seg[0] in "._" and seg[1] not in "*?[{"


def _match_alt(alt: str, kinds: str) -> bool:
    anchored = False
    path = alt.replace("\\", "/")
    path = re.sub(r"/{2,}", "/", path) if not path.startswith("//") else "/" + re.sub(r"/{2,}", "/", path)
    m = _HOME_PREFIX_RE.match(path)
    if m:
        anchored = True
        segs = _resolve(path[m.end():])
    else:
        segs = _resolve(path)
        while segs and segs[0] == "..":
            segs.pop(0)
    if not segs:
        return False
    toks: List[Optional[List[Token]]] = [_tokens(s) for s in segs]
    if anchored:
        for ex in _ANYWHERE_EXAMPLES + _HOME_EXAMPLES:
            if len(ex) == len(segs) and _hit(toks, ex, kinds):
                return True
        return False
    for ex in _ANYWHERE_EXAMPLES:
        k = len(ex)
        if k > len(segs):
            continue
        if k == 1 and not _starts_with_name(segs[-1]):
            continue
        if _hit(toks[-k:], ex, kinds):
            return True
    return False


def _hit(toks: List[Optional[List[Token]]], ex: Tuple[str, ...], kinds: str) -> bool:
    if (ex in _ZN_NAMES) != (kinds == "zn"):
        return False
    for tk, name in zip(toks, ex, strict=True):
        if tk is None or not _match_segment(tk, name):
            return False
    return True


def _with_short_names(word: str) -> Tuple[str, bool]:
    """Each short-name segment becomes the pattern of the names it can stand for (`CREDEN~1` -> `{,.}creden*`)."""
    parts = re.split(r"([\\/]+)", word)
    found = False
    for i in range(0, len(parts), 2):
        m = SHORT_NAME_RE.match(parts[i])
        if m:
            found = True
            parts[i] = "{,.}" + m.group(1) + "*" + ("." + m.group(2) + "*" if m.group(2) else "")
    return "".join(parts), found


def names_protected_path(text: str, kinds: str, win32: bool, expand_home=None) -> bool:
    """True when a word of the text is a pattern, or on Windows a short name, that can name a protected file. kinds is
    "zn" for the zn folder names and "secret" for the other credential files. expand_home turns the Windows home
    variable spellings into `~` (win_path.expand_windows_home_forms)."""
    if "~" not in text and not _GLOB_CHAR_RE.search(text):
        return False
    for m in _WORD_RE.finditer(text):
        word = m.group(0)
        if len(word) > _MAX_WORD:
            continue
        word = _ESCAPED_GLOB_RE.sub(lambda e: _ESCAPE_MAP[e.group(1)], word)
        if win32:
            word, _ = _with_short_names(word)
        if not _GLOB_CHAR_RE.search(word):
            continue
        if expand_home is not None:
            word = expand_home(word)
        alts = expand_braces(word)
        if alts is None:
            if kinds == "secret" and _PROTECTED_FOLDER_RE.search(word):
                return True
            continue
        for alt in alts:
            if _match_alt(alt, kinds):
                return True
    return False
