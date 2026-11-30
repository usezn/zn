"""
Optional policy for destructive shell commands (Python twin of lib/destructive.js).

check_command() looks at one shell command (Bash, sh, zsh or PowerShell text) and
blocks only a few narrow shapes:

  rm_root_home     recursive delete of the home folder, the filesystem root, a
                   top-level system folder or a drive root
  pipe_to_shell    a download that is run as a script (or by python, node, perl or ruby) without being read
  disk_overwrite   dd, mkfs, wipefs ... on a block device, or a redirect to one
  perm_root        chmod -R 777 or chown -R on the root or a system folder
  fork_bomb        the classic shell fork bomb
  rc_download      a download written into a shell startup file

It is a guardrail against a model's mistake or a bad suggestion, not a sandbox: a
command built at run time (rm -rf "$DIR" with an empty variable, a script file the
agent wrote and then runs) is not seen. Calling check_command() is the opt-in: it
always applies the policy. Pure Python stdlib.

The Node.js and Python versions give the same answer on the shared test corpus
(packages/zn-gate/test/fixtures/destructive_commands.json).
"""

from __future__ import annotations

import base64
import re
from typing import Any, Dict, FrozenSet, List, NamedTuple, Optional, Pattern, Tuple

from .rules import Assessment

COMMAND_RULES_VERSION = "2026-11-30.4"

_REASONS = {
    "rm_root_home": "it deletes the home folder, the filesystem root or a system folder, recursively",
    "pipe_to_shell": "it downloads a script and runs it without anyone reading it first",
    "disk_overwrite": "it writes to or formats a disk device",
    "perm_root": "it changes permissions or owners across the whole filesystem or a system folder",
    "fork_bomb": "it is a fork bomb, which freezes the machine",
    "rc_download": "it writes downloaded content into a shell startup file or the SSH authorized_keys file, which run on every login or let a key log in",
}

_MAX_DEPTH = 3
# Same limit as the policy's own tokenizer: enough simple commands for any text under the shell scan cap.
_MAX_SEGMENTS = 50000
_OVERFLOW = "too_many_commands"
_OVERFLOW_REASON = "it has more commands than can be checked, so it is refused rather than guessed at"
_NOT_A_STRING = "command_not_a_string"
_NOT_A_STRING_REASON = "it is not text, so it cannot be checked and is refused rather than guessed at"
_MAX_CHARS = 200 * 1024
_QUOTE_SCAN_MAX = 20000
_A = re.ASCII
_AI = re.ASCII | re.IGNORECASE

_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_SHELLS = {"sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "rbash"}
_POWERSHELLS = {"pwsh", "powershell"}
# A program name with a glob stands for any program that matches it; these are the ones the rules read.
_GLOB_HEAD_RE = re.compile(r"[*?]|\[[^\]]+\]")
_GLOB_CANDIDATES = ("rm", "rmdir", "shred", "dd", "chmod", "chown", "chgrp", "find", "sh", "bash", "zsh", "dash", "ksh", "ash", "mksh",
                    "rbash", "su", "curl", "wget", "python", "python3", "perl", "ruby", "node", "mkfs", "mkfs.ext4", "mke2fs",
                    "mkswap", "wipefs", "blkdiscard", "watch", "parallel", "script", "trap")
_DOWNLOADERS = {"curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "aria2c", "fetch"}
_RM_HEADS = {"rm", "remove-item", "ri", "del", "erase", "rd", "rmdir"}
_CMD_HEADS = {"rd", "rmdir", "del", "erase"}
_DISK_TOOLS = re.compile(r"^(?:mkfs(?:\.[a-z0-9]+)?|mke2fs|mkswap|wipefs|shred|blkdiscard)$")
_FIND_TESTS = re.compile(
    r"^-(?:i?name|i?path|i?wholename|i?regex|type|[acm]time|[acm]min|newer\w*|size|user|group|perm|empty|links|inum|samefile|executable|readable|writable|uid|gid)$",
    _A,
)
_SUDO_ARG_FLAGS = {"-u", "-g", "-h", "-p", "-C", "-T", "-r", "-t", "-U", "-D", "-R", "--user", "--group", "--host", "--prompt",
                   "--close-from", "--other-user", "--role", "--type", "--command-timeout", "--chroot"}
# More words than this that could each be the command behind an unsure wrapper chain: the line is refused, not guessed at.
_LATER_HEADS_MAX = 64

_SYSTEM_DIRS = {
    "/bin", "/boot", "/dev", "/etc", "/home", "/lib", "/lib32", "/lib64", "/opt", "/proc", "/root",
    "/sbin", "/srv", "/sys", "/usr", "/var", "/Users", "/System", "/Library", "/Applications", "/private", "/Volumes",
}
_HOME_WORDS = {
    "~", "$home", "${home}", "$userprofile", "${userprofile}", "%userprofile%", "$env:userprofile", "$env:home", "$env:homepath",
}
_BLOCK_DEVICE_RE = re.compile(
    r"^/dev/(?:sd[a-z]+\d*|hd[a-z]+\d*|vd[a-z]+\d*|xvd[a-z]+\d*|nvme\d+n\d+(?:p\d+)?|mmcblk\d+(?:p\d+)?|disk\d+(?:s\d+)?|rdisk\d+(?:s\d+)?|md\d+|dm-\d+|mapper/[A-Za-z0-9._-]+)\Z",
    _A,
)
_RC_UNIX_RE = re.compile(
    r"/\.(?:bashrc|bash_profile|bash_login|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|kshrc|cshrc|tcshrc)\Z"
    r"|/\.ssh/authorized_keys2?\Z|/fish/config\.fish\Z|^/etc/(?:profile|bash\.bashrc|zshrc|zsh/zshrc|environment)\Z|^/etc/profile\.d/",
    _A,
)
_RC_PS_RE = re.compile(r"^\$profile(?:\.\w+)?\Z|(?:^|[\\/])(?:microsoft\.powershell_)?profile\.ps1\Z", _AI)

_QUOTED_RE = re.compile(r"'[^']*'|\"(?:[^\"\\]|\\.)*\"")
_FORK_BOMB_RE = re.compile(r"(?<![\w:])([A-Za-z_:][\w:]*)\s*\(\s*\)\s*\{\s*\1\s*\|\s*\1\s*&\s*\}\s*;?\s*\1(?!\w)", _A)
# Other fork bombs: a function that calls itself (or another function that calls it back) through a pipe or in the
# background, however it is spelled; an endless loop that starts background jobs without ever waiting; and a loop that
# forks in perl, python, ruby or node. Every pattern is bounded, so the scan stays linear.
_FN_DEF_RE = re.compile(
    r"(?:(?<![\w:])function\s+([A-Za-z_:][\w:]*)(?:\s*\(\s*\))?|(?<![\w:])([A-Za-z_:][\w:]*)\s*\(\s*\))\s*\{([^{}]{0,4000})\}", _A)
_FN_GUARD_RE = re.compile(r"\b(?:if|case|return|exit|while|until|for|test|sleep|read|wait|break)\b|&&|\|\||\[", _A)
_FN_MAX = 32
_FORK_LOOP_RE = re.compile(
    r"(?<![\w.-])(?:while\s+(?:true|:|1|\[\s*(?:1|true)\s*\]|!\s*false)|until\s+(?:false|!\s*true)|for\s*\(\(\s*;\s*;\s*\)\))"
    r"\s*;?\s*do\b([\s\S]{0,1000}?)(?:\bdone\b|\Z)", _A)
_LOOP_PAUSE_RE = re.compile(r"\b(?:sleep|wait|read|break|timeout|usleep|return|exit)\b", _A)
_BACKGROUND_RE = re.compile(r"(?<![&|])&(?![&>])")
# A parallel xargs that starts the function again (f(){ yes | xargs -P0 -n1 -I% bash -c f; }; f) is a fork edge like a pipe or a background call.
_XARGS_PARALLEL = r"\bxargs\b(?=[^;|&\n]{0,200}(?:-P\s*(?!1\b)\S|--max-procs[= ]\s*(?!1\b)\S))[^;|&\n]{0,200}(?<![\w:])"
_FORK_CODE_RES = [re.compile(p, _A) for p in (
    r"\bfork\s+while\s+(?:1|true|!0)(?!\w)",
    r"\bwhile\s*\(\s*(?:1|true)\s*\)\s*\{?\s*(?:\w+\s*\.\s*)*fork\b",
    r"\bfor\s*\(\s*;\s*;\s*\)\s*\{?\s*(?:\w+\s*\.\s*)*fork\b",
    r"\bwhile\s+(?:True|1)\s*:\s*(?:\w+\s*\.\s*)?fork\s*\(",
    r"\bloop\s*(?:\{|do)\s*(?:\w+\s*\.\s*)?fork\b",
    r"\bwhile\s+(?:true|1)\s*(?:do)?\s*;?\s*(?:Process\s*\.\s*)?fork\b",
    r"\bwhile\s*\(\s*(?:true|1)\s*\)\s*\{[^}]{0,200}?\b(?:fork|spawn|exec)\w*\s*\(",
)]


def _fork_code(code: str) -> bool:
    return any(r.search(code) for r in _FORK_CODE_RES)


def _fork_functions(text: str) -> bool:
    """True when the text defines functions that call each other in a cycle with a pipe or a background job on one step of
    it, and calls one of them: f(){ f|f& };f, function f { f | f & }; f, a(){ b|b& };b(){ a|a& };a, f(){ f& f& };f. A
    function whose body can stop (an if, a test, a return, a sleep ...) is not read as a bomb."""
    if "{" not in text:
        return False
    defs: Dict[str, str] = {}
    n = 0
    for m in _FN_DEF_RE.finditer(text):
        n += 1
        if n > _FN_MAX:
            break
        if not _FN_GUARD_RE.search(m.group(3)):
            defs[m.group(1) or m.group(2)] = m.group(3)
    if not defs:
        return False
    names = list(defs)
    calls: Dict[str, set] = {}
    forks: List[Tuple[str, str]] = []
    for src, body in defs.items():
        calls[src] = set()
        for dst in names:
            t = re.escape(dst)
            if not re.search(r"(?<![\w:])" + t + r"(?![\w:])", body, _A):
                continue
            calls[src].add(dst)
            bg = re.search(r"(?<![\w:])" + t + r"(?![\w:])\s*\)?\s*(?:&(?![&>])|\|(?!\|))", body, _A)
            piped = re.search(r"(?<![|])\|(?!\|)&?\s*\(?\s*" + t + r"(?![\w:])", body, _A)
            via_xargs = "xargs" in body and re.search(_XARGS_PARALLEL + t + r"(?![\w:])", body, _A)
            if bg or piped or via_xargs:
                forks.append((src, dst))

    def reaches(a: str, b: str) -> bool:
        seen = {a}
        todo = [a]
        while todo:
            x = todo.pop()
            if x == b:
                return True
            for y in calls[x]:
                if y not in seen:
                    seen.add(y)
                    todo.append(y)
        return False

    loops = [(u, v) for u, v in forks if reaches(v, u)]
    if not loops:
        return False
    # The bomb has to be started: one of the functions that lead into the cycle is called outside the definitions.
    outside = _FN_DEF_RE.sub(";", text)
    return any(
        any(reaches(x, u) for u, _v in loops) and re.search(r"(?<![\w:])" + re.escape(x) + r"(?![\w:])", outside, _A)
        for x in names
    )


def _fork_loop(text: str) -> bool:
    """True for an endless loop that starts background jobs and never waits or pauses: while true; do bash & done."""
    if "do" not in text:
        return False
    for m in _FORK_LOOP_RE.finditer(text):
        body = re.sub(r"\d*>&\d*-?|&>>?", " ", m.group(1), flags=_A)
        if _BACKGROUND_RE.search(body) and not _LOOP_PAUSE_RE.search(body):
            return True
    return False


def _fork_forms(text: str) -> bool:
    t = re.sub(r"\\\r?\n", "", text)
    t = re.sub(r"\$\{IFS\}|\$IFS(?![\w])", " ", t, flags=_A)
    return _fork_functions(t) or _fork_loop(t)
# The downloader inside the substitution may be written \curl, env curl, command -p curl or /usr/bin/curl, and the shell
# /bin/sh or env sh. Every quantifier below is over a class that cannot also match the separator after it, so the scan is linear.
_SUBST_DL = r"(?:(?:env|command|exec|nohup)\s+(?:(?:-\S*|\w+=\S*)\s+)*)?\\?(?:[\w.~-]*/)*(?:c\\?u\\?r\\?l|w\\?g\\?e\\?t)\b"
_SUBST_SHELL = r"(?:[\w.~-]*/)*(?:ba|z|da|k)?sh"
_SHELL_RUNS_DOWNLOAD_RE = re.compile(
    r"(?:^|[\s;&|(])(?:eval|" + _SUBST_SHELL + r"\s+(?:-\w+\s+)*-\w*c)\s+[\"']?(?:\$\(|`)\s*" + _SUBST_DL, _A
)
_SOURCE_DOWNLOAD_RE = re.compile(
    r"(?:^|[\s;&|(])(?:source|\.|" + _SUBST_SHELL + r")\s+(?:-\w+\s+)*<\(\s*" + _SUBST_DL, _A
)
# A shell that reads its program from a substitution on stdin: bash < <(curl URL), sh <<< "$(curl URL)".
_SHELL_STDIN_DOWNLOAD_RE = re.compile(
    r"(?:^|[\s;&|(])" + _SUBST_SHELL + r"\s+(?:-\S*\s+)*(?:<\s*<\(|<<<\s*[\"']?(?:\$\(|`))\s*" + _SUBST_DL, _A
)
# After a pipe the next command may follow a line break or be a group: curl URL |<nl>sh, curl URL | (sh).
_PIPE_LEAD_RE = re.compile(r"(?:\s|\()+", _A)
_PS_PIPE_RE = re.compile(
    r"\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b[^|;\n]{0,300}\|\s*(?:iex|invoke-expression)\b"
    r"|\bdownloadstring\([^)]{0,300}\)\s*\|\s*(?:iex|invoke-expression)\b",
    _AI,
)
_PS_CALL_RE = re.compile(
    r"(?:^|[\s;&|(])(?:iex|invoke-expression)\b[\s($]*(?:\(\s*)*(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget|new-object\s+(?:system\.)?net\.webclient)\b",
    _AI,
)
# PowerShell escapes a character with a backtick (i`wr, Invoke-`Expression). Only a backtick inside a word counts: in
# POSIX shells a backtick starts a command substitution, so the text is never stripped for the other patterns.
_PS_TICK_RE = re.compile(r"(?:(?<=[\s|;&(A-Za-z0-9_.-])|^)`(?=[A-Za-z-])", _A)
_PS_LINE_TICK_RE = re.compile(r"`\r?\n")
_PS_NEXT_PIPE_RE = re.compile(r"\r?\n[ \t]*\|")
_PS_DISK_RE = re.compile(r"(?:^|[\s;&|(])(?:format-volume|clear-disk)\b", _AI)

# Code an interpreter runs from its command line (python -c, node -e, perl -e, ruby -e) and a download piped into one.
# The option patterns are linear: an option word that may say "no program from stdin" has at most 32 letters on
# each side of its key letter. A longer word is not taken as such an option, so a pipe into it stays blocked.
_INTERPRETER_RE = re.compile(r"^(?:py|python(?:[23](?:\.\d+)?)?|pypy3?|node(?:js)?|perl|ruby)\Z", _A)
class _InterpSpec(NamedTuple):
    """How one interpreter family takes code and options on its command line."""

    skip: FrozenSet[str]
    code: Pattern[str]
    no_stdin: Pattern[str]


_INTERPRETERS: Dict[str, _InterpSpec] = {
    "py": _InterpSpec(
        skip=frozenset({"-W", "-X"}),
        code=re.compile(r"^-[A-Za-z]*c\Z", _A),
        no_stdin=re.compile(r"^(?:-[A-Za-z]{0,32}[cmVh][A-Za-z]{0,32}|--(?:version|help))\Z", _A),
    ),
    "node": _InterpSpec(
        skip=frozenset({"-r", "--require", "--import", "--loader", "--experimental-loader"}),
        code=re.compile(r"^(?:-e|-p|-pe|--eval|--print)\Z", _A),
        no_stdin=re.compile(r"^(?:-[A-Za-z]{0,32}[epcvh][A-Za-z]{0,32}|--(?:eval|print|check|version|help|test)(?:=.*)?)\Z", _A | re.S),
    ),
    "perl": _InterpSpec(
        skip=frozenset({"-I"}),
        code=re.compile(r"^-[A-Za-z]*[eE]\Z", _A),
        no_stdin=re.compile(r"^-[A-Za-z]{0,32}[eEcvVh][A-Za-z]{0,32}\Z", _A),
    ),
    "ruby": _InterpSpec(
        skip=frozenset({"-r", "-I"}),
        code=re.compile(r"^-[A-Za-z]*e\Z", _A),
        no_stdin=re.compile(r"^(?:-[A-Za-z]{0,32}[ecvh][A-Za-z]{0,32}|--(?:version|help))\Z", _A),
    ),
}
_NODE_EVAL_EQ_RE = re.compile(r"^--(?:eval|print)=([\s\S]*)\Z")
# A recursive-delete call: shutil.rmtree, fs.rmSync / rmdirSync / rm / rmdir, rimraf, File::Path remove_tree / rmtree,
# FileUtils.rm_rf / rm_r / remove_entry, and Perl's unlink glob(...).
_OI_CALL_RE = re.compile(
    r"\b(rmtree|remove_tree|remove_entry_secure|remove_entry|remove_dir|rm_rf|rm_r|rimraf|removeSync|rmSync|rmdirSync|rmdir|rm)\b"
    r"(?:\s{0,20}\.\s{0,20}sync\b)?\s{0,20}(\()?",
    _A,
)
_OI_GLOB_RE = re.compile(r"\bunlink\s{0,20}\(?\s{0,20}glob\b\s{0,20}\(?", _A)
_OI_NEEDS_PAREN = {"rimraf", "removeSync", "rmSync", "rmdirSync", "rmdir", "rm"}
_OI_NEEDS_RECURSIVE = {"rmSync", "rmdirSync", "rmdir", "rm"}
_OI_RECURSIVE_RE = re.compile(r"""\brecursive['"]?\s{0,20}:\s{0,20}(?:true|1|!0)""", _A)
_OI_PATH_WRAP_RE = re.compile(
    r"^(?:(?:pathlib\s{0,20}\.\s{0,20})?(?:Pure)?(?:Posix)?(?:Windows)?Path\s{0,20}\(\s{0,20}|(?:path|dirname|dir)\s{0,20}=\s{0,20})", _A
)
# The home folder named by an expression and not by a literal: expanduser('~'), os.homedir(), Path.home(), Dir.home, $ENV{HOME} ...
_OI_HOME_RE = re.compile(
    r"""^(?:(?:os\s{0,20}\.\s{0,20}path\s{0,20}\.\s{0,20})?expanduser\s{0,20}\(\s{0,20}['"]~/?['"]\s{0,20}\)"""
    r"""|(?:require\s{0,20}\(\s{0,20}['"](?:node:)?os['"]\s{0,20}\)\s{0,20}\.\s{0,20}|os\s{0,20}\.\s{0,20})?homedir\s{0,20}\(\s{0,20}\)"""
    r"""|(?:pathlib\s{0,20}\.\s{0,20})?Path\s{0,20}\.\s{0,20}home\s{0,20}\(\s{0,20}\)"""
    r"""|Dir\s{0,20}\.\s{0,20}home\b(?:\s{0,20}\(\s{0,20}\))?"""
    r"""|File\s{0,20}\.\s{0,20}expand_path\s{0,20}\(\s{0,20}['"]~/?['"]\s{0,20}\)"""
    r"""|ENV\s{0,20}\[\s{0,20}['"]HOME['"]\s{0,20}\]"""
    r"""|\$ENV\s{0,20}\{\s{0,20}['"]?HOME['"]?\s{0,20}\}"""
    r"""|os\s{0,20}\.\s{0,20}environ\s{0,20}\[\s{0,20}['"]HOME['"]\s{0,20}\]"""
    r"""|os\s{0,20}\.\s{0,20}(?:getenv|environ\s{0,20}\.\s{0,20}get)\s{0,20}\(\s{0,20}['"]HOME['"]\s{0,20}\)"""
    r"""|process\s{0,20}\.\s{0,20}env\s{0,20}(?:\.\s{0,20}HOME\b|\[\s{0,20}['"]HOME['"]\s{0,20}\]))""",
    _A,
)
_OI_AFTER_HOME_RE = re.compile(r"^\s{0,20}(?:[,)}\]]|\Z)", _A)
_OI_LITERAL_RE = re.compile(r"""^[rRbBuUfF]{0,2}(['"`])((?:[^'"`\\\r\n]|\\.){0,200})\1""", _A)
_OI_ENV_HOME_RE = re.compile(r"""\$ENV\{['"]?HOME['"]?\}|\$\{?HOME\}?|%USERPROFILE%""", _AI)

_ANSI_C_RE = re.compile(r"\$'((?:[^'\\]|\\[\s\S])*)'")
_ANSI_C_ESC_RE = re.compile(r"\\(x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8}|[0-7]{1,3}|c[\s\S]|[\s\S])")
_ANSI_C_SIMPLE = {
    "a": "\x07", "b": "\b", "e": "\x1b", "E": "\x1b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v",
    "\\": "\\", "'": "'", '"': '"', "?": "?",
}

_ESCAPABLE = set("\\\"'`$ \t;&|()<>\n#*?[]{}~")
_DQ_ESCAPABLE = set('"\\$`\n')


def _program_name(text: str) -> str:
    name = re.sub(r"^\\+", "", str(text))
    name = re.split(r"[\\/]", name)[-1].lower()
    return re.sub(r"\.exe\Z", "", name)


def _scan_first(s: str, posix: bool = False) -> Tuple[int, List[str], Optional[str]]:
    """The first simple command of s, like scanFirstCommand in lib/hooks/policy.js (backslash read as a Windows path separator)."""
    words: List[str] = []
    cur: Optional[List[str]] = None
    quote: Optional[str] = None
    i = 0
    n = len(s)
    raw_gt = -1  # index of the last unquoted, unescaped '>' that went into the word
    while i < n:
        ch = s[i]
        if quote == "'":
            if ch == "'":
                quote = None
            else:
                cur.append(ch)  # type: ignore[union-attr]
            i += 1
            continue
        if quote == '"':
            if ch == "\\" and i + 1 < n:
                if s[i + 1] not in _DQ_ESCAPABLE:
                    cur.append(ch)  # type: ignore[union-attr]
                    i += 1
                    continue
                cur.append(s[i + 1])  # type: ignore[union-attr]
                i += 2
                continue
            if ch == '"':
                quote = None
                i += 1
                continue
            cur.append(ch)  # type: ignore[union-attr]
            i += 1
            continue
        if ch == "\\" and i + 1 < n:
            if s[i + 1] == "\n":
                i += 2
                continue
            if not posix and s[i + 1] not in _ESCAPABLE:
                if cur is None:
                    cur = []
                cur.append(ch)
                i += 1
                continue
            if cur is None:
                cur = []
            cur.append(s[i + 1])
            i += 2
            continue
        if ch in ("'", '"'):
            quote = ch
            if cur is None:
                cur = []
            i += 1
            continue
        if ch == "#" and cur is None:
            # An unquoted word that starts with # opens a comment: the rest of the line is not part of the command.
            j = s.find("\n", i)
            i = n if j < 0 else j
            continue
        if ch == "`" or (ch == "$" and i + 1 < n and s[i + 1] == "("):
            if cur is None:
                cur = []
            cur.append(ch)
            i += 1
            continue
        # `>|` is one redirection (it overrides noclobber), not a `>` followed by a pipe. Same rule as scanFirstCommand
        # in lib/hooks/policy.js: `>>|` is still split (bash rejects it, Node allows it).
        if ch == "|" and raw_gt == i - 1 and cur is not None and not "".join(cur).endswith(">>"):
            cur.append(ch)
            i += 1
            continue
        if ch in ";&|\n()":
            if cur is not None:
                words.append("".join(cur))
            return i, words, ch
        if ch in " \t":
            if cur is not None:
                words.append("".join(cur))
                cur = None
            i += 1
            continue
        if cur is None:
            cur = []
        cur.append(ch)
        if ch == ">":
            raw_gt = i
        i += 1
    if cur is not None:
        words.append("".join(cur))
    return n, words, None


def _decode_ansi_c(cmd: str) -> str:
    """The command with each bash $'...' word decoded and quoted again as a plain '...' word, and $"..." read as "..."."""

    def esc(m: "re.Match[str]") -> str:
        x = m.group(1)
        if x[0] in "xuU":
            n = int(x[1:], 16)
            return chr(n) if n <= 0x10FFFF else ""
        if x[0] in "01234567":
            return chr(int(x, 8) & 0xFF)
        if x[0] == "c" and len(x) == 2:
            return chr(ord(x[1]) & 0x1F)
        return _ANSI_C_SIMPLE.get(x, "\\" + x)

    def word(m: "re.Match[str]") -> str:
        # Bash ends the string at the first NUL character.
        text = _ANSI_C_ESC_RE.sub(esc, m.group(1)).split("\0")[0]
        return "'" + text.replace("'", "'\\''") + "'"

    return _ANSI_C_RE.sub(word, cmd).replace('$"', '"')


class _Segs(List[Any]):
    """The simple commands of a line as (words, sep) pairs; raws holds the text of each one that has a backtick (else '')."""

    raws: List[str]
    opens: List[int]


_BRACE_SPACE_RE = re.compile(r"\$\{[^{}\n'\"`$]{0,128}\}", _A)
_BRACE_BLANK = "\x05"


def _segments_of(cmd: str, posix: bool = False) -> Tuple[List[Tuple[List[str], Optional[str]]], bool]:
    # A blank inside ${...} does not end the word (${R: 1}): it is held back while the line is split, and put back in the words.
    src = str(cmd)
    held = False
    if "${" in src:
        def hold(m: "re.Match[str]") -> str:
            nonlocal held
            t = m.group(0)
            if " " in t or "\t" in t:
                held = True
                return t.replace(" ", _BRACE_BLANK).replace("\t", _BRACE_BLANK)
            return t

        src = _BRACE_SPACE_RE.sub(hold, src)
    rest = re.sub(r"(\d*[<>]+)&(\d+|-)", r"\1_\2", src, flags=_A)
    rest = re.sub(r"&>>?", ">", rest)
    # A drive root C:\ before a space is a path, not an escaped space.
    rest = re.sub(r"(^|[\s\"'])([A-Za-z]:)\\(?=\s|\Z)", r"\1\2/", rest)
    out = _Segs()
    out.raws = []
    out.opens = []
    guard = 0
    while rest and guard < _MAX_SEGMENTS:
        guard += 1
        end, words, sep = _scan_first(rest, posix)
        adv = end + 1
        if sep in ("|", "&"):
            nxt = rest[end + 1] if end + 1 < len(rest) else ""
            if nxt == sep:
                sep += sep
                adv += 1
            elif sep == "|" and nxt == "&":
                sep = "|&"
                adv += 1
        raw = rest[:end]
        if held:
            words = [w.replace(_BRACE_BLANK, " ") for w in words]
            raw = raw.replace(_BRACE_BLANK, " ")
        out.append((words, sep))
        out.raws.append(raw if "`" in raw or ("$(" in raw and '"' in raw) else "")
        out.opens.append(0)
        rest = rest[adv:]
        if sep in ("|", "|&"):
            lead = _PIPE_LEAD_RE.match(rest)
            if lead:
                # Each ( dropped here is still a group the line closes later: opens counts them so _check_segments pairs the ) with it.
                out.opens[-1] = lead.group(0).count("(")
                rest = rest[lead.end():]
    # Unread text left over: the caller must not treat the commands read so far as the whole line.
    return out, bool(rest)


def _is_pipe(sep: Optional[str]) -> bool:
    return sep in ("|", "|&")


# Literal variables assigned earlier on the same command line (X=curl; $X URL | sh, S=sh; curl URL | $S,
# T=~/.bashrc; curl URL >> $T, export X=curl). Nothing is evaluated: a value is text copied from an earlier assignment,
# and a variable not assigned on the line stays as it is. Linear and capped.
_MAX_ASSIGNMENTS = 256  # one more and the line is refused
_MAX_VALUE = 8192  # a longer value is not kept (the variable stays unknown)
_MAX_EXPANDED = 256 * 1024  # total text added by substitutions; past it the rest stays unresolved
_MAX_ALTERNATIVES = 16  # values one variable may hold at once; one more and the line is refused
_MAX_READINGS = 64  # readings of one command (every combination of its variables' values); past it the line is refused
_MAX_PIPE_READINGS = 64  # combinations of readings checked for one pipeline; past it the line is refused
_VAR_ASSIGN_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)\Z")
# ${NAME}, ${NAME<operator and word>} (group 2) and $NAME (group 3). _apply_op reads the operators.
_VAR_REF_RE = re.compile(r"\$(?:\{([A-Za-z_][A-Za-z0-9_]*)([^{}$]*)\}|([A-Za-z_][A-Za-z0-9_]*))")
_OP_DEFAULT_RE = re.compile(r"^(:?)([-=+?])([\s\S]*)\Z")
_OP_SUBSTR_RE = re.compile(r"^:\s*(-?\d{1,6})(?::\s*(-?\d{1,6}))?\Z", _A)
_OP_CASE_RE = re.compile(r"^(\^\^?|,,?)([\s\S]*)\Z")
_OP_PATTERN_RE = re.compile(r"^(##?|%%?|//?)")
_MAX_OP_VALUE = 256  # a pattern operator is applied only to a value this short, so its cost stays bounded
_MAX_OP_WORK = 64 * 1024  # total characters of values the pattern operators of one line may read


def _glob_source(pat: str, lazy: bool) -> str:
    """A shell pattern (${NAME#pat}, ${NAME%pat}, ${NAME/pat/word}) as regular expression source: * is any text, ? one
    character, [..] a class, anything else literal. lazy makes * take as little as it can."""
    out = []
    i = 0
    while i < len(pat):
        c = pat[i]
        if c == "*":
            out.append("[\\s\\S]*?" if lazy else "[\\s\\S]*")
        elif c == "?":
            out.append("[\\s\\S]")
        elif c == "[":
            e = pat.find("]", i + 2)
            if e < 0:
                out.append("\\[")
            else:
                out.append("[" + re.sub(r"[\\\]^]", lambda m: "\\" + m.group(0), pat[i + 1:e]) + "]")
                i = e
        elif c == "\\" and i + 1 < len(pat):
            i += 1
            out.append(re.escape(pat[i]))
        else:
            out.append(re.escape(c))
        i += 1
    return "".join(out)
_VAR_SOLE_REF_RE = re.compile(r"^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))\Z")
_DECLARERS = frozenset(("export", "declare", "typeset", "readonly", "local"))


# A value that is the output of echo or printf on literal words ($(echo rm), `printf %s ~`) is those words. Nothing else is run or read.
_ECHO_SUBST_RE = re.compile(
    r"""^(?:\$\(\s*|`\s*)(echo|printf)((?:\s+-[neE]+)*)((?:\s+(?:[A-Za-z0-9_./~:@%+=,\\-]+|'[^'$`\\]{0,500}'|"[^"$`\\]{0,500}")){1,8})\s*(?:\)|`)\Z""", _A)
_ECHO_WORD_RE = re.compile(r"""'[^']*'|"[^"]*"|[^\s'"]+""", _A)


def _literal_output(v: str) -> str:
    if len(v) > 600 or v[:1] not in ("$", "`"):
        return v
    m = _ECHO_SUBST_RE.match(v)
    if not m:
        return v
    args = [a[1:-1] if a[:1] in ("'", '"') else a for a in _ECHO_WORD_RE.findall(m.group(3))]
    if m.group(1) == "echo":
        return " ".join(args)
    if args[0] == "%s":
        return "".join(args[1:])
    if args[0] == "%s\\n":
        return " ".join(args[1:])
    return args[0] if "%" not in args[0] and "\\" not in args[0] else v


def _join_backticks(words: List[str]) -> List[str]:
    """An assignment whose value is a `...` substitution is split into words by the tokenizer (X=`curl URL`): the words
    up to the closing backtick are joined into the value again. One pass."""
    out: List[str] = []
    changed = False
    i = 0
    while i < len(words):
        w = words[i]
        if _VAR_ASSIGN_RE.match(w) and w.count("`") % 2 == 1:
            changed = True
            while i + 1 < len(words) and w.count("`") % 2 == 1:
                i += 1
                w += " " + words[i]
        out.append(w)
        i += 1
    return out if changed else words


_OPEN_BLOCK = frozenset(("if", "while", "until", "for", "case", "select"))
_CLOSE_BLOCK = frozenset(("fi", "done", "esac"))
# Words after which a new command starts in the same segment.
_CMD_LEADERS = frozenset(("then", "do", "else", "elif", "{", "!", "time", "if", "while", "until"))
_OPENER_WORDS = frozenset(("then", "else", "elif", "do", "function"))
# Words that can stand in front of an assignment without making it part of another command.
_BEFORE_ASSIGN = frozenset(("if", "then", "else", "elif", "while", "until", "do", "!", "{", "time"))


class _Vars:
    """Literal variables assigned earlier on the line. One variable holds the list of values it may have at this point
    (None = not known, written as it stands). A plain assignment that always runs replaces the list; one that may not
    run (after && or ||, inside ( ), { }, if, while, until, for or case; a function body is a { } group) adds a possible
    value, and every reading of a command that uses it is checked."""

    __slots__ = (
        "vars", "assignments", "expanded", "op_work", "overflow", "has_multi", "parens", "braces", "blocks", "after_and_or",
        "cases",
    )

    def __init__(self) -> None:
        self.vars: Dict[str, List[Optional[str]]] = {}
        self.assignments = 0
        self.expanded = 0
        self.op_work = 0
        self.overflow = False
        self.has_multi = False
        # Where the line has got to: inside a ( ) group, a { } group or an if/while/for/case block, or right after && or ||.
        self.parens = 0
        self.braces = 0
        self.blocks = 0
        self.after_and_or = False
        self.cases = 0

    def substitute(self, word: str, chosen: Optional[Dict[str, Optional[str]]] = None) -> str:
        if not self.vars or "$" not in word:
            return word

        def fill(m: "re.Match[str]") -> str:
            name = m.group(1) or m.group(3)
            alts = self.vars.get(name)
            if alts is None:
                return m.group(0)
            v = chosen[name] if chosen is not None and name in chosen else alts[0]
            if v is None:
                return m.group(0)
            if m.group(2):
                v = self._apply_op(v, m.group(2))
                if v is None:
                    return m.group(0)
            self.expanded += len(v)
            return m.group(0) if self.expanded > _MAX_EXPANDED else v

        return _VAR_REF_RE.sub(fill, word)

    def _apply_op(self, v: str, rest: str) -> Optional[str]:
        """The value of ${NAME<rest>} when NAME holds v: rest is the operator and its word (:-w, :+w, :N:M, /a/b, %p, #p,
        ^^). None when the form is not one this reads (the text then stays as it stands)."""
        if rest == "":
            return v
        m = _OP_DEFAULT_RE.match(rest)
        if m:
            empty = m.group(1) == ":" and v == ""
            if m.group(2) in "-=":
                return m.group(3) if empty else v
            if m.group(2) == "+":
                return "" if empty else m.group(3)
            return "" if empty else v  # :? stops the command when the value is empty, so nothing runs with it
        m = _OP_SUBSTR_RE.match(rest)
        if m:
            off = int(m.group(1))
            start = max(0, len(v) + off) if off < 0 else min(off, len(v))
            if m.group(2) is None:
                return v[start:]
            ln = int(m.group(2))
            return v[start:max(start, len(v) + ln)] if ln < 0 else v[start:start + ln]
        m = _OP_CASE_RE.match(rest)
        if m:
            if m.group(2) != "":
                return None
            f = str.upper if m.group(1)[0] == "^" else str.lower
            return f(v) if len(m.group(1)) == 2 else f(v[:1]) + v[1:]
        # Pattern operators run on short values only, and within a budget for the whole line.
        op = _OP_PATTERN_RE.match(rest)
        if not op or len(v) > _MAX_OP_VALUE:
            return None
        self.op_work += len(v)
        if self.op_work > _MAX_OP_WORK:
            return None
        o = op.group(1)
        arg = rest[len(o):]
        try:
            if o[0] == "#":
                r = re.match("(?:" + _glob_source(arg, len(o) == 1) + ")", v)
                return v[r.end():] if r else v
            if o[0] == "%":
                r = re.match("([\\s\\S]*" + ("?" if len(o) == 2 else "") + ")(?:" + _glob_source(arg, False) + ")\\Z", v)
                return r.group(1) if r else v
            cut = arg.find("/")
            pat = arg if cut < 0 else arg[:cut]
            rep = "" if cut < 0 else arg[cut + 1:]
            if pat == "" or pat[0] in "#%" or "&" in rep or "\\" in rep:
                return None
            return re.sub(_glob_source(pat, False), lambda _m: rep, v, count=0 if len(o) == 2 else 1)
        except re.error:
            return None

    def _readings(self, words: List[str]) -> List[List[str]]:
        """One word list for each combination of the values the variables of the command may hold."""
        names: List[str] = []
        if self.has_multi:
            seen = set()
            for w in words:
                if "$" not in w:
                    continue
                for m in _VAR_REF_RE.finditer(w):
                    n = m.group(1) or m.group(3)
                    alts = self.vars.get(n)
                    if alts is not None and len(alts) > 1 and n not in seen:
                        seen.add(n)
                        names.append(n)
        total = 1
        for n in names:
            total *= len(self.vars[n])
            if total > _MAX_READINGS:
                self.overflow = True
                total = 1
                names = []
                break
        outs: List[List[str]] = []
        keys = set()
        idx = [0] * len(names)
        for _ in range(total):
            chosen = {n: self.vars[n][idx[i]] for i, n in enumerate(names)} if names else None
            out = [self.substitute(w, chosen) for w in words] if self.vars else words
            # A command word that is just a variable ($X url, | $S) is split on blanks, as an unquoted expansion is.
            if self.vars and words:
                sole = _VAR_SOLE_REF_RE.match(words[0])
                if sole and (sole.group(1) or sole.group(2)) in self.vars:
                    out = out[0].split() + out[1:]
            key = "\0".join(out) if total > 1 else ""
            if key not in keys:
                keys.add(key)
                outs.append(out)
            for i in range(len(idx) - 1, -1, -1):
                idx[i] += 1
                if idx[i] < len(self.vars[names[i]]):
                    break
                idx[i] = 0
        return outs

    @staticmethod
    def _assignments_of(out: List[str]) -> Optional[List[Tuple[str, str]]]:
        i = 0
        while i < len(out) and out[i] in _BEFORE_ASSIGN:
            i += 1
        if i < len(out) and out[i] in _DECLARERS:
            i += 1
            while i < len(out) and re.match(r"^-[A-Za-z]+\Z", out[i]):
                i += 1
        if i >= len(out):
            return None
        pairs: List[Tuple[str, str]] = []
        for w in out[i:]:
            m = _VAR_ASSIGN_RE.match(w)
            if not m:
                return None
            pairs.append((m.group(1), m.group(2)))
        return pairs

    def _record(self, name: str, values: List[str], conditional: bool) -> None:
        alts: List[Optional[str]] = []
        for v in values:
            v2: Optional[str] = None if len(v) > _MAX_VALUE else v
            if v2 not in alts:
                alts.append(v2)
        if conditional:
            merged: List[Optional[str]] = list(self.vars.get(name) or [None])
            for alt in alts:
                if alt not in merged:
                    merged.append(alt)
            alts = merged
        if all(v is None for v in alts):
            self.vars.pop(name, None)
            return
        if len(alts) > _MAX_ALTERNATIVES:
            self.overflow = True
            return
        self.vars[name] = alts
        if len(alts) > 1:
            self.has_multi = True

    def _track(self, words: List[str], sep: Optional[str], opens: int) -> None:
        # Every block word that starts a command counts: first in the segment, or after then/do/else/elif/{/!/time (a
        # block nested as `then if b`, `do for j in 1`, `else case ...`), so its fi/done/esac closes the right block.
        for i, w in enumerate(words):
            if i > 0 and words[i - 1] not in _CMD_LEADERS:
                continue
            if w in _OPEN_BLOCK:
                self.blocks += 1
            elif w in _CLOSE_BLOCK:
                self.blocks = max(0, self.blocks - 1)
            if w == "case":
                self.cases += 1
            elif w == "esac":
                self.cases = max(0, self.cases - 1)
            # A } closes a group only in command position; elsewhere it is a plain argument (echo }, echo '}').
            if w == "}":
                self.braces = max(0, self.braces - 1)
        # Every { word of the segment counts, not only a leading one (a function body opens after f() or function f): an
        # extra { only keeps later assignments conditional, which fails closed.
        for w in words:
            if w == "{":
                self.braces += 1
        if sep == "(":
            self.parens += 1
        self.parens += opens
        # Inside a case block a ')' may close a pattern rather than a group: it never lowers the group count there.
        if sep == ")" and self.cases == 0:
            self.parens = max(0, self.parens - 1)
        self.after_and_or = sep in ("&&", "||")

    def _read_and_record(self, words: List[str], sep: Optional[str], conditional: bool) -> List[List[str]]:
        outs = self._readings(words)
        # An assignment in a pipe or a background command runs in a subshell: the rest of the line does not see it.
        if sep in ("|", "|&", "&"):
            return outs
        lists = []
        for k in range(len(outs)):
            outs[k] = _join_backticks(outs[k])
            pairs = self._assignments_of(outs[k])
            if pairs:
                lists.append(pairs)
        if not lists:
            return outs
        self.assignments += max(len(pairs) for pairs in lists)
        if self.assignments > _MAX_ASSIGNMENTS:
            self.overflow = True
            return outs
        # Every value a name may take across the readings, in order of appearance.
        by_name: Dict[str, List[str]] = {}
        for pairs in lists:
            for n, v in pairs:
                by_name.setdefault(n, []).append(v)
        for n, values in by_name.items():
            self._record(n, [_literal_output(v) for v in values], conditional)
        return outs

    def apply(self, words: List[str], sep: Optional[str], opens: int = 0) -> List[List[str]]:
        """The readings of one simple command with the known variables filled in (one word list for each value its
        variables may hold; the first is the one when every variable has a single value), and any assignment it makes
        recorded. An assignment in a pipe or a background command runs in a subshell and is not recorded."""
        # A group or block opened in this same segment (f() { D=x; }, { D=x; }, then D=x) makes it conditional too.
        opens_here = any(w in ("{", "(") or w in _OPEN_BLOCK or w in _OPENER_WORDS or w.endswith("()") for w in words)
        conditional = (self.after_and_or or self.parens > 0 or self.braces > 0 or self.blocks > 0 or opens_here
                       or sep == "(" or opens > 0)
        try:
            return self._read_and_record(words, sep, conditional)
        finally:
            self._track(words, sep, opens)


# The wrappers that only run the next command, with the short options of each that take a value. One list for the
# download-and-run rule (here) and the egress check (Node only); it is the same table as the Node policy's.
_WRAPPERS = {
    "sudo": "ugphCDrtUTR", "doas": "uC", "env": "uCS", "command": "", "nohup": "", "time": "fo", "builtin": "", "exec": "a",
    "nice": "n", "timeout": "sk", "xargs": "IinLPdEsa", "setsid": "", "ionice": "cnpPu", "stdbuf": "ioe", "busybox": "",
    "chrt": "TPD", "taskset": "c", "chroot": "ug", "runuser": "ugGsTw", "unbuffer": "", "strace": "eopsuEaOSbPIX",
    "ltrace": "eopsunal", "nsenter": "tSG", "flock": "wE",
}
# Wrappers that take positional arguments before the command: chrt <priority>, taskset <mask> (not with -c), chroot <newroot>, flock <lock>.
_WRAPPER_POSITIONAL = {"chrt": 1, "taskset": 1, "chroot": 1, "flock": 1}
# Long options of each wrapper that take the next word as their value, from its own manual (--opt=value is one word either way).
# Per wrapper, as in the Node policy: a long option not listed for the wrapper is a flag (so the chain is unsure and the later
# words are read as commands too). sudo --shell and --login, nsenter --pid and --user are flags.
_WRAPPER_LONG_VALUE = {
    "sudo": frozenset(("--user", "--group", "--host", "--prompt", "--chdir", "--role", "--type", "--close-from", "--other-user", "--command-timeout", "--chroot",)),
    "env": frozenset(("--unset", "--chdir", "--split-string", "--argv0",)),
    "time": frozenset(("--format", "--output",)),
    "nice": frozenset(("--adjustment",)),
    "timeout": frozenset(("--signal", "--kill-after",)),
    "xargs": frozenset(("--max-args", "--max-procs", "--delimiter", "--arg-file", "--max-lines", "--max-chars", "--process-slot-var",)),
    "ionice": frozenset(("--class", "--classdata", "--pid", "--pgid", "--uid",)),
    "stdbuf": frozenset(("--input", "--output", "--error",)),
    "chrt": frozenset(("--sched-runtime", "--sched-period", "--sched-deadline",)),
    "chroot": frozenset(("--userspec", "--groups",)),
    "runuser": frozenset(("--user", "--group", "--supp-group", "--shell", "--command", "--whitelist-environment", "--session-command",)),
    "flock": frozenset(("--timeout", "--wait", "--conflict-exit-code", "--command",)),
    "nsenter": frozenset(("--target", "--setuid", "--setgid",)),
}
# A word taken as an option's value that names a program zn reads (rm, sh, find, curl ...) may really be the program, if the
# option was guessed wrong: the chain is then unsure, so that word and the later ones are read as commands too.
_SKIPPED_PROGRAM_RE = re.compile(r"^(?:rm|rmdir|del|erase|rd|ri|remove-item|shred|mkfs[a-z0-9.]*|mke2fs|mkswap|wipefs|blkdiscard|dd|find|chmod|chown|chgrp|sh|bash|zsh|dash|ksh|ash|mksh|rbash|su|eval|cmd|pwsh|powershell|python[0-9.]*|perl|ruby|node|curl|wget|iwr|irm|aria2c|fetch)\Z", re.ASCII | re.IGNORECASE)


def _skipped_is_program(t: str) -> bool:
    return bool(_SKIPPED_PROGRAM_RE.match(re.split(r"[\\/]", t.lstrip("("))[-1]))
# A word in command position that reads like an option value, not a program: a number or duration (10, +5, 1e3),
# a one-letter mode (stdbuf L), a user:group, a list or a format (%e).
_VALUE_LIKE_RE = re.compile(r"^[+-]?[0-9.]|^[A-Z]\Z|[:,%]")


def _skip_wrapper(words: List[str], k: int, name: str, info: Optional[Dict[str, bool]] = None) -> int:
    """The index of the word after a wrapper and its options (and the values some take), env's assignments and timeout's duration.
    With info, info["unsure"] is set when the chain may not end on the program: an option was read as a flag (it may take a
    value zn does not know of, or be an abbreviation such as --adj, which GNU tools accept), or the word reached reads like an
    option value. Callers then also read the later words as possible commands, so an unknown option cannot hide one."""
    value_opts = _WRAPPERS[name]
    saw_c = False
    unsure = False
    k += 1
    while k < len(words):
        t = words[k]
        if t == "--":
            k += 1
            break
        if t.startswith("--") and len(t) > 2:
            valued = "=" not in t and t in _WRAPPER_LONG_VALUE.get(name, ())
            if not valued and "=" not in t:
                unsure = True
            if valued and k + 1 < len(words) and _skipped_is_program(words[k + 1]):
                unsure = True
            k += 2 if valued else 1
            continue
        if t.startswith("-") and len(t) > 1:
            if t == "-c":
                saw_c = True
            valued = bool(re.match(r"^-[A-Za-z]+\Z", t)) and t[-1] in value_opts
            if not valued:
                unsure = True
            if valued and k + 1 < len(words) and _skipped_is_program(words[k + 1]):
                unsure = True
            k += 2 if valued else 1
            continue
        if name != "timeout" and _ASSIGN_RE.match(t):
            k += 1
            continue
        break
    # timeout's first operand is the duration, whatever its spelling (5, 1.5m, inf, 1e3, +5, 0x10): GNU reads it with strtod.
    if name == "timeout" and k < len(words):
        k += 1
    if name in _WRAPPER_POSITIONAL and k < len(words) and not (name == "taskset" and saw_c):
        k += _WRAPPER_POSITIONAL[name]
    if info is not None and (unsure or (k < len(words) and _VALUE_LIKE_RE.search(words[k]))):
        info["unsure"] = True
    return k


# Words that start a command without being one: a group, the branches of if / while / until / for, and negation.
_SHELL_KEYWORDS = frozenset(("{", "then", "do", "else", "elif", "if", "while", "until", "!"))


def _subst_end(text: str, start: int, state: Dict[str, bool], lvl: int) -> int:
    """The index of the ) that closes a $( opened just before `start` (len(text) when there is none). Quotes inside the
    substitution start afresh, so in "echo $(sh -c "x")" the quoted x belongs to the substitution. state["deep"] is set
    when the nesting is too deep to follow."""
    if lvl > 64:
        state["deep"] = True
        return len(text)
    parens = 0
    i = start
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\":
            i += 1
        elif ch == "'":
            e = text.find("'", i + 1)
            if e < 0:
                return n
            i = e
        elif ch == '"':
            i = _dq_end(text, i, state, lvl)
        elif ch == "#" and (i == start or text[i - 1] in " \t\r\n;&|()"):
            # A comment (a # that starts a word) runs to the end of the line: a ) inside it does not close the substitution.
            e = text.find("\n", i)
            if e < 0:
                return n
            i = e
        elif ch == "$" and text[i + 1:i + 2] == "(":
            i = _subst_end(text, i + 2, state, lvl + 1)
        elif ch == "(":
            parens += 1
        elif ch == ")":
            if parens == 0:
                return i
            parens -= 1
        i += 1
    return n


def _dq_end(text: str, at: int, state: Dict[str, bool], lvl: int) -> int:
    """The index of the " that closes the double-quoted string opened at `at` (a $( inside it is read to its end)."""
    i = at + 1
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\":
            i += 1
        elif ch == '"':
            return i
        elif ch == "$" and text[i + 1:i + 2] == "(":
            i = _subst_end(text, i + 2, state, lvl + 1)
        i += 1
    return n


def _requote_substitutions(text: str) -> Optional[str]:
    """A command with a $( ) substitution whose own quotes sit inside a double-quoted string (bash -c "echo $(bash -c "x")")
    is valid bash, but the word scanner reads the inner quote as the end of the outer string and so misreads the shell code
    of the -c. The same command is written here with the quotes of every substitution inside a double-quoted string escaped
    (bash -c "echo $(bash -c \\"x\\")"), the form the scanner reads right, and the nesting is counted as for any other shell
    string. None when the nesting is too deep to follow."""
    state = {"deep": False}
    out = _requote_text(text, state, 0)
    return None if state["deep"] else out


def _requote_text(text: str, state: Dict[str, bool], lvl: int) -> str:
    # Each level escapes the quotes of the one inside it again, so the text doubles per level: past the shell nesting limit
    # (plus the one level the outer string adds) the line is refused anyway, and the rewriting stops here.
    if lvl > _MAX_DEPTH + 1:
        state["deep"] = True
        return text
    out: List[str] = []
    dq = False
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\":
            out.append(text[i:i + 2])
            i += 2
            continue
        if ch == "'" and not dq:
            e = text.find("'", i + 1)
            stop = n - 1 if e < 0 else e
            out.append(text[i:stop + 1])
            i = stop + 1
            continue
        if ch == '"':
            dq = not dq
        elif ch == "$" and text[i + 1:i + 2] == "(":
            end = _subst_end(text, i + 2, state, lvl)
            body = _requote_text(text[i + 2:end], state, lvl + 1)
            if dq:
                body = re.sub(r'[\\"]', lambda m: "\\" + m.group(0), body)
            out.append("$(" + body + (")" if end < n else ""))
            i = end + 1
            continue
        out.append(ch)
        i += 1
    result = "".join(out)
    if len(result) > _MAX_CHARS:
        state["deep"] = True
        return text
    return result


def _dq_subst_bodies(text: str) -> Optional[List[str]]:
    """The text of every $( ) command substitution that sits inside a double-quoted string (echo "$(...)", x="$(...)"),
    with its own quotes read afresh. The word scanner takes a double-quoted string as data, but bash runs these. None when
    the nesting is too deep to follow. An unquoted $( ) is not listed: its commands are read as commands of the line."""
    bodies: List[str] = []
    state = {"deep": False}
    dq = False
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "'" and not dq:
            e = text.find("'", i + 1)
            if e < 0:
                break
            i = e + 1
            continue
        if ch == '"':
            dq = not dq
        elif dq and ch == "$" and text[i + 1:i + 2] == "(":
            end = _subst_end(text, i + 2, state, 0)
            bodies.append(text[i + 2:end])
            i = end
        i += 1
    return None if state["deep"] else bodies


def _backtick_code(text: str) -> str:
    """The text of every unquoted or double-quoted `...` command substitution of a command, joined into one text to be
    read as commands, or "" when there is none. An escaped backtick inside one is a nested substitution."""
    bodies: List[str] = []
    quote = ""
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if quote == "'":
            if ch == "'":
                quote = ""
        elif ch == "\\":
            i += 1
        elif ch == '"':
            quote = "" if quote == '"' else '"'
        elif ch == "'" and quote == "":
            quote = "'"
        elif ch == "`":
            body: List[str] = []
            j = i + 1
            while j < n and text[j] != "`":
                if text[j] == "\\" and j + 1 < n and text[j + 1] in ("`", "\\"):
                    j += 1
                body.append(text[j])
                j += 1
            bodies.append("".join(body))
            i = j
        i += 1
    return "\n".join(bodies)


def _in_dir(known: Any, dirs: List[str]) -> Any:
    """The folder a command runs in when it is wrapped in env -C / sudo -D: dirs are the words of its chdir options in
    order, each read from the folder before it (an anchored word wins, a relative one follows the earlier one); known is
    the folder before the command (None = unknown)."""
    for d in dirs:
        if known is _CWD_OVERFLOW:
            return known
        known = _folder_of(d) if _ANCHORED_RE.match(d) else _folder_rel(known, d)
    return known


def _add_dir(dirs: List[str], w: Optional[str]) -> None:
    if w:
        dirs.append(w)


# Programs that only run another command: more than 32 of them in a row is refused, not read.
_WRAPPER_CAP_NAMES = frozenset(("sudo", "doas", "env", "command", "exec", "nohup", "time", "builtin", "setsid", "nice", "ionice", "timeout"))


def _unwrap_dir(args: List[str]) -> Tuple[List[str], List[str], bool, List[str], bool, List[str], List[str], List[str]]:
    """The words of a command after wrappers that only run it (sudo, env, VAR=x, nohup, nice, time ...) and shell
    keywords, with the words of the env -C / --chdir and sudo -D / --chdir options and whether more wrappers than can be
    followed were met (the line is then refused), the strings of env -S / --split-string, and whether the chain may not
    end on the program (see _skip_wrapper: the caller then also reads the later words)."""
    i = 0
    guard = 0
    chdir: List[str] = []
    splits: List[str] = []
    # VAR=value words in front of the program (also those env takes): the command runs with them in its environment.
    assigns: List[str] = []
    # Where the words after the last -S value start: the string is read in place of the option, so what follows it
    # (options env had taken, such as the -rf of env -S "-S rm" -rf DIR) belongs to the command the string names.
    split_end = -1
    overflow = False
    chain = {"unsure": False}
    # Where the first wrapper starts: when the chain is unsure, the words it skipped as option values are read as commands too.
    first = -1
    while i < len(args):
        guard += 1
        # Assignments and keywords can repeat without limit (! ! ! rm -rf ~): they are skipped, not counted as wrappers.
        # So are the words that only introduce a command: function NAME { ...; } (the body is read like any other
        # commands, called or not) and coproc [NAME] { ...; } / coproc CMD (the command runs as a background job).
        while i < len(args):
            w = args[i]
            if _ASSIGN_RE.match(w):
                assigns.append(w)
                i += 1
            elif w in _SHELL_KEYWORDS:
                i += 1
            elif w == "function" and i + 1 < len(args):
                i += 2
            elif w == "coproc":
                i += 2 if i + 2 < len(args) and args[i + 2] in _SHELL_KEYWORDS else 1
            else:
                break
        if i >= len(args):
            break
        a = args[i]
        name = _program_name(a)
        # The guard is used up and the next word is still a wrapper: the rest cannot be read, so the line is refused.
        if guard > 32:
            overflow = name in _WRAPPER_CAP_NAMES or name in _WRAPPERS
            break
        if first < 0 and (name in ("sudo", "doas", "env") or name in _WRAPPERS):
            first = i
        if name in ("sudo", "doas"):
            i += 1
            while i < len(args) and args[i].startswith("-"):
                f = args[i]
                i += 1
                if f in ("-D", "--chdir"):
                    _add_dir(chdir, args[i] if i < len(args) else None)
                    i += 1
                    continue
                if re.match(r"^-D.", f):
                    _add_dir(chdir, f[2:])
                    continue
                if f.startswith("--chdir="):
                    _add_dir(chdir, f[8:])
                    continue
                if f in _SUDO_ARG_FLAGS:
                    i += 1
                    continue
                # A flag zn does not know may take a value (a cluster such as -Eu root, a newer option).
                if not re.match(r"^--[^=]+=", f):
                    chain["unsure"] = True
            continue
        if name == "env":
            i += 1
            while i < len(args) and (args[i].startswith("-") or _ASSIGN_RE.match(args[i])):
                f = args[i]
                i += 1
                if not f.startswith("-"):
                    assigns.append(f)
                    continue
                before = len(splits)
                i = _env_option(f, args, i, chdir, splits)
                if len(splits) > before:
                    split_end = i
            continue
        # Every other wrapper of the shared list (nohup, nice, ionice, timeout, stdbuf, command, exec, xargs, busybox ...).
        if name in _WRAPPERS:
            i = _skip_wrapper(args, i, name, chain)
            continue
        break
    return args[i:], chdir, overflow, splits, chain["unsure"], (args[first:] if first >= 0 else args), (args[split_end:] if split_end >= 0 else []), assigns


_ENV_LONG = ("ignore-environment", "null", "unset", "chdir", "split-string", "argv0", "debug", "default-signal",
             "ignore-signal", "block-signal", "list-signal-handling", "version", "help")
_ENV_LONG_VALUE = ("unset", "chdir", "split-string", "argv0")


def _env_option(f: str, args: List[str], i: int, chdir: List[Any], splits: List[str]) -> int:
    """One env option word f (args[i - 1]); returns the index of the next word. Read like GNU env (getopt_long "+C:iS:u:v0a:"):
    a short cluster is walked letter by letter, and C, S, u or a take the rest of the cluster or the next word as their value;
    a long option may be an unambiguous prefix (--split-s, --chd). The -S string is kept for a second reading."""
    def take(kind: str, val: Any, has_val: bool) -> None:
        nonlocal i
        if not has_val:
            val = args[i] if i < len(args) else None
            i += 1
        if val is None:
            return
        if kind == "C":
            _add_dir(chdir, val)
        elif kind == "S":
            splits.append(val)

    if f.startswith("--"):
        eq = f.find("=")
        key = f[2:] if eq < 0 else f[2:eq]
        if not key:
            return i
        names = [n for n in _ENV_LONG if n.startswith(key)]
        name = key if key in names else (names[0] if len(names) == 1 else None)
        if name in _ENV_LONG_VALUE:
            take("C" if name == "chdir" else "S" if name == "split-string" else "u", None if eq < 0 else f[eq + 1:], eq >= 0)
        return i
    for k in range(1, len(f)):
        c = f[k]
        if c in "CSua":
            take(c, f[k + 1:], k + 1 < len(f))
            break
    return i


def _unwrap(args: List[str]) -> List[str]:
    """The words of a command after wrappers and shell keywords."""
    return _unwrap_dir(args)[0]


def _resolve_dots(t: str, depth: int = 2) -> str:
    """Resolve "." and ".." lexically (no filesystem) for a path that starts at "/", a drive or a home word.
    A ".." above "/" or a drive root stays there; a ".." out of the home folder is read both ways, since the depth of the real home is not known here (/root is one level, /home/<user> two): depth 2 reads the first step as /home, depth 1 as "/", depth 0 leaves the text alone for a caller that reads both. Relative paths are left alone."""
    if not re.search(r"(?:^|/)\.\.?(?:/|\Z)", t):
        return t
    home = False
    drive = re.match(r"^[A-Za-z]:(?:/|\Z)", t)
    if t.startswith("/"):
        anchor, rest = "/", t[1:]
    elif drive:
        anchor, rest = t[:2] + "/", t[drive.end():]
    else:
        first = t.split("/")[0]
        if first.lower() not in _HOME_WORDS:
            return t
        anchor, rest, home = first + "/", t[len(first) + 1:], True
    out = []
    for seg in rest.split("/"):
        if seg in ("", "."):
            continue
        if seg != "..":
            out.append(seg)
        elif out:
            out.pop()
        elif home:
            if depth == 0:
                return t
            home, anchor = False, "/"
            if depth == 2:
                out.append("home")
    return anchor + "/".join(out)


def _dangerous_path(word: str) -> str:
    return _dangerous_path_at(word, 2) or _dangerous_path_at(word, 1)


def _dangerous_path_at(word: str, depth: int) -> str:
    """'root', 'home' or 'system' for a path this policy protects, else ''."""
    t = re.sub(r"/{2,}", "/", str(word).replace("\\", "/"))
    if not t:
        return ""
    # $"/etc" (a locale-translated string) reaches here as $/etc; ~root and ~name are the home folders of those users.
    t = re.sub(r"^\$(?=/)", "", t)
    user = re.match(r"^~([A-Za-z_][A-Za-z0-9._-]*)(?=/|\Z)", t)
    if user:
        t = ("/root" if user.group(1) == "root" else "/home/" + user.group(1)) + t[user.end():]
    t = _resolve_dots(t, depth)
    for _ in range(4):
        s = re.sub(r"/(?:\*|\.\*|\.|\{\*,\.\*\})?\Z", "", t, count=1)
        if s == t and len(t) > 1 and t.endswith("*"):
            s = t[:-1]
        if s == t:
            break
        t = s
        if t == "":
            return "root"
    if t == "*":
        return ""
    if t.lower() in _HOME_WORDS:
        return "home"
    if t in _SYSTEM_DIRS:
        return "system"
    if re.match(r"^/(?:home|Users)/[^/*.][^/*]*\Z", t):
        return "home"
    if re.match(r"^[A-Za-z]:\Z", t):
        return "root"
    if re.match(r"^[A-Za-z]:/(?:windows|windows/system32|users|program files|program files \(x86\)|programdata)\Z", t, re.I):
        return "system"
    if re.match(r"^[A-Za-z]:/users/[^/*]+\Z", t, re.I):
        return "home"
    return ""


def _recursive_flag(w: str, head: str) -> bool:
    if re.match(r"^-[fiIrRdvx]*[rR][fiIrRdvx]*\Z", w) or w == "--recursive":
        return True
    if re.match(r"^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?\Z", w, re.I):
        return True
    return head in _CMD_HEADS and re.match(r"^/s\Z", w, re.I) is not None


def _is_cmd_flag(w: str, head: str) -> bool:
    return head in _CMD_HEADS and re.match(r"^/[sqfaA]\Z", w) is not None


def _operands(args: List[str], head: str) -> List[str]:
    out: List[str] = []
    rest = False
    for w in args:
        if not rest and w == "--":
            rest = True
            continue
        if not rest and (w.startswith("-") or _is_cmd_flag(w, head)):
            continue
        out.append(w)
    return out


def _redirect_targets(words: List[str]) -> List[str]:
    out: List[str] = []
    for i, w in enumerate(words):
        if re.match(r"^\d*>>?\|?\Z", w, _A):
            if i + 1 < len(words):
                out.append(words[i + 1])
            continue
        m = re.match(r"^\d*>>?\|?(.+)\Z", w, _A | re.S)
        if m:
            out.append(m.group(1))
    return out


def _world_writable(mode: str) -> bool:
    if re.match(r"^0?[0-7]{2}[2367]\Z", mode) or (re.match(r"^[0-7]{4}\Z", mode) and mode[-1] in "2367"):
        return True
    m = re.match(r"^([ugoa]*)[+=][rwxXst]*w[rwxXst]*\Z", mode)
    return bool(m and (m.group(1) == "" or re.search(r"[ao]", m.group(1))))


def _interpreter_kind(head: str) -> str:
    """The interpreter family of a program name ('py', 'node', 'perl', 'ruby'), or ''."""
    if not _INTERPRETER_RE.match(head):
        return ""
    if head.startswith("py"):
        return "py"
    return "node" if head.startswith("node") else head


def _interpreter_code(kind: str, rest: List[str]) -> List[str]:
    """The code strings given on the command line of an interpreter (python -c CODE, node -e CODE, perl -e CODE, ruby -e CODE)."""
    spec = _INTERPRETERS[kind]
    out: List[str] = []
    i = 0
    while i < len(rest):
        w = rest[i]
        if w == "--" or not w.startswith("-"):
            break
        if spec.code.match(w):
            if i + 1 < len(rest):
                out.append(rest[i + 1])
            i += 2
            if kind in ("py", "node"):
                break
            continue
        m = _NODE_EVAL_EQ_RE.match(w) if kind == "node" else None
        if m:
            out.append(m.group(1))
            break
        if w in spec.skip:
            i += 1
        i += 1
    return out


def _protected_argument(tail: str) -> bool:
    """True when the first argument of a delete call names the home folder, the root or a system folder."""
    t = re.sub(r"^\s{0,20}", "", tail, count=1, flags=_A)
    wrap = _OI_PATH_WRAP_RE.match(t)
    if wrap:
        t = t[wrap.end():]
    home = _OI_HOME_RE.match(t)
    if home:
        return bool(_OI_AFTER_HOME_RE.match(t[home.end():]))
    lit = _OI_LITERAL_RE.match(t)
    if lit is None:
        return False
    return bool(_dangerous_path(_OI_ENV_HOME_RE.sub("~", lit.group(2))))


def _code_deletes_protected(code: str) -> bool:
    """True when interpreter code calls a recursive delete on the home folder, the root or a system folder."""
    for m in _OI_CALL_RE.finditer(code):
        name = m.group(1)
        if name in _OI_NEEDS_PAREN and not m.group(2):
            continue
        tail = code[m.end():m.end() + 300]
        if name in _OI_NEEDS_RECURSIVE and not _OI_RECURSIVE_RE.search(tail):
            continue
        if _protected_argument(tail):
            return True
    for m in _OI_GLOB_RE.finditer(code):
        if _protected_argument(code[m.end():m.end() + 300]):
            return True
    return False


def _reads_script_from_stdin(kind: str, rest: List[str]) -> bool:
    """True when an interpreter in a pipeline reads its program from the pipe: no script file, -c, -e or -m."""
    spec = _INTERPRETERS[kind]
    i = 0
    while i < len(rest):
        w = rest[i]
        if w == "-":
            return True
        if spec.no_stdin.match(w):
            return False
        if w.startswith("-"):
            if w in spec.skip:
                i += 1
            i += 1
            continue
        return False  # a script file: stdin is only data for it
    return True


_CD_HEADS = frozenset(("cd", "chdir", "pushd", "set-location", "sl", "push-location"))
_ANCHORED_RE = re.compile(r"^(?:[\\/~$%]|[A-Za-z]:)")
_NOT_CD = object()
# A folder path longer than this (after "." and ".." are resolved) is not followed: the line is refused instead.
_MAX_CWD_CHARS = 4096
_CWD_OVERFLOW = object()
# A folder that stepped above the home folder or a drive root is unknown, and treated as protected for the rest of the line.
_CWD_LOST = object()


class _Folder:
    """The folder a line has reached, kept as an immutable chain: an anchor (the root, a drive, a home word) and the
    segments below it, newest first. A cd adds or drops one segment, so the cost of a step does not depend on how long
    the folder is. kind is "root", "drive", "home" or "other" (a variable or ~user the line cannot see through)."""

    __slots__ = ("kind", "a", "up", "seg", "n", "len")

    def __init__(self, kind: str, a: str, up: Any = None, seg: str = "", n: int = 0, length: int = 0) -> None:
        self.kind = kind
        self.a = a
        self.up = up
        self.seg = seg
        self.n = n
        self.len = length or len(a)


def _folder_step(f: Any, seg: str) -> Any:
    """One step from folder f (a _Folder, _CWD_LOST or None): a segment name, "." or "..". Returns the new folder,
    _CWD_LOST, None (unknown) or _CWD_OVERFLOW."""
    if f is None or f is _CWD_LOST or f is _CWD_OVERFLOW:
        return f
    if seg in ("", "."):
        return f
    if seg == "..":
        if f.n > 0:
            return f.up
        if f.kind == "home":
            return _CWD_LOST
        return None if f.kind == "other" else f
    length = f.len + len(seg) + 1
    if length > _MAX_CWD_CHARS:
        return _CWD_OVERFLOW
    return _Folder(f.kind, f.a, f, seg, f.n + 1, length)


def _folder_walk(f: Any, path: str) -> Any:
    for seg in path.split("/"):
        f = _folder_step(f, seg)
        if f is None or f is _CWD_LOST or f is _CWD_OVERFLOW:
            return f
    return f


def _folder_of(word: str) -> Any:
    """The folder an anchored word names (absolute, drive, home or variable)."""
    t = re.sub(r"/{2,}", "/", str(word).rstrip().replace("\\", "/"))
    drive = re.match(r"^[A-Za-z]:(?:/|\Z)", t)
    if t.startswith("/"):
        return _folder_walk(_Folder("root", "/"), t[1:])
    if drive:
        return _folder_walk(_Folder("drive", t[:2] + "/"), t[drive.end():])
    first = t.split("/")[0]
    kind = "home" if first.lower() in _HOME_WORDS else "other"
    return _folder_walk(_Folder(kind, first + "/"), t[len(first) + 1:])


def _folder_text(f: Any, m: int) -> str:
    """The text of the last m segments of folder f, as a path; when segments are left out it starts at a made-up anchor."""
    segs = []
    g = f
    i = 0
    while i < m and g.n > 0:
        segs.append(g.seg)
        g = g.up
        i += 1
    segs.reverse()
    base = "/__" if g.n > 0 else ("" if g.kind == "root" else g.a.rstrip("/"))
    return base + ("/" + "/".join(segs) if segs else "")


def _cd_target(args: List[str], cwd: Any) -> Any:
    """The working folder a cd or pushd leaves behind: a _Folder, _CWD_LOST, or None when it cannot be known (cd -, a
    relative folder from an unknown place, popd). cwd is the folder before the command (None = unknown). Returns
    _NOT_CD when the words are not a directory change."""
    if not args:
        return _NOT_CD
    head = _program_name(args[0])
    if head in ("popd", "pop-location"):
        return None
    if head not in _CD_HEADS:
        return _NOT_CD
    # cmd.exe's /d (change the drive too) is an option, not the folder.
    ops = [
        w for w in args[1:]
        if (not re.match(r"^-[A-Za-z]+\Z", w) or w == "-") and not (head in ("cd", "chdir") and w.lower() == "/d")
    ]
    if ops and ops[0] == "--":
        ops = ops[1:]
    # A bare cd goes home; a bare pushd swaps directories, which is not known here.
    if not ops:
        return None if head in ("pushd", "push-location") else _folder_of("~")
    t = ops[0]
    if t == "-":
        return None
    # Anchored words (absolute, drive, home or variable) name the folder on their own; a relative word follows the old folder.
    if _ANCHORED_RE.match(t):
        return _folder_of(t)
    return _folder_rel(cwd, t)


def _folder_rel(cwd: Any, w: str) -> Any:
    """A relative folder word followed from the folder cwd (None = unknown)."""
    if cwd is None:
        return None
    return _folder_walk(cwd, w.rstrip().replace("\\", "/"))


def _from_cwd(cwd: Any, word: str) -> str:
    """A word read from the folder cwd: relative words are joined to it, anchored words are kept. Only as many trailing
    segments of the folder as the word's ".." can reach (plus four) are written out: a protected folder is at most three
    segments deep, so the rest cannot change the answer."""
    if not cwd or not word or _ANCHORED_RE.match(word):
        return word
    if cwd is _CWD_LOST:
        return "/"
    ups = sum(1 for s in re.split(r"[\\/]", word) if s == "..")
    # The folder and the word joined are read lexically, so cd /opt && curl -o ../etc/profile names /etc/profile.
    # A ".." out of a home folder stays in the text: _dangerous_path and _is_rc_path read it at both home depths.
    return _resolve_dots((_folder_text(cwd, ups + 4) + "/" + word).replace("\\", "/"), 0)


def _rc_from_cwd(cwd: Any, word: str) -> str:
    """A startup-file name written from a folder the line lost track of: it may be in the home folder, so it is read from
    the root (a name that is not anchored still ends in the same file name). Used for rc targets only; rm keeps _from_cwd."""
    if cwd is _CWD_LOST and not _ANCHORED_RE.match(str(word)):
        return "/" + str(word)
    return _from_cwd(cwd, word)


def _check_simple(words: List[str], depth: int, known: Any = None, rc: int = 0) -> Optional[str]:
    args, chdir, overflow, splits, unsure, chain_words, split_tail, assigns = _unwrap_dir(words)
    if overflow:
        return _OVERFLOW
    if chdir:
        known = _in_dir(known, chdir)
        if known is _CWD_OVERFLOW:
            return _OVERFLOW
    # env -S "rm -rf ~": the split strings (env joins their words in order) are a command line of its own, followed by
    # the words after them. One reading for all of them, so the cost does not multiply with the number of -S options.
    # Strings inside strings (env -S "env -S 'rm -rf /home/alice'", env -S "-S rm -rf /home/alice") are read again the same
    # way, up to _MAX_DEPTH levels; a deeper one is refused, not skipped.
    if splits and depth >= _MAX_DEPTH:
        return _OVERFLOW
    if splits:
        tail = " ".join("'" + w.replace("'", "'\\''") + "'" for w in split_tail)
        # The string is read as the rest of an env command, so env options inside it (-i, -u NAME, -C DIR, -S) are read too.
        text = " ".join(re.sub(r"\\[_tnvfr]", " ", x) for x in splits)
        hit = _analyze("env " + text + " " + tail, depth + 1, known, rc=rc)
        if hit:
            return hit
    # xargs CMD: a parallel xargs that runs itself again is a fork bomb; a here-string is the input that is added to CMD.
    xi = _xargs_at(words)
    if xi >= 0:
        hs = _here_string(words[xi + 1:])
        x = _xargs_parse(hs[0] if hs else words[xi + 1:])
        if _xargs_bomb(x):
            return "fork_bomb"
        cmds = _xargs_commands(x, hs[1].split()) if hs and hs[1] else []
        if cmds and depth >= _MAX_DEPTH:
            return _OVERFLOW
        for c in cmds:
            x_hit = _analyze(c, depth + 1, known, rc=rc)
            if x_hit:
                return x_hit
    if not args:
        return None
    hit = _check_head(args, depth, known, rc, assigns)
    if hit or not unsure:
        return hit
    # From the first wrapper on, so a word skipped as an option's value is read as a possible command as well.
    return _check_later_heads(chain_words, depth, known, rc)


def _head_is_read(name: str) -> bool:
    """Whether the rules of _check_head read a command with this program name as its head."""
    return (name in _RM_HEADS or bool(_DISK_TOOLS.match(name)) or name in _SHELLS or name in _POWERSHELLS
            or name in ("su", "eval", "cmd", "find", "chmod", "chown", "chgrp", "dd") or bool(_interpreter_kind(name)))


def _check_later_heads(args: List[str], depth: int, known: Any, rc: int = 0) -> Optional[str]:
    """A wrapper chain that may not end on the program (an option zn does not know may have taken the next word as its
    value): each later word that names a program these rules read is checked as the head too, so the option cannot hide
    the command."""
    n = 0
    for j in range(1, len(args)):
        if not _head_is_read(_program_name(args[j])):
            continue
        n += 1
        if n > _LATER_HEADS_MAX:
            return _OVERFLOW
        hit = _check_head(args[j:], depth, known, rc)
        if hit:
            return hit
    return None


def _glob_names(names: List[str]) -> List[str]:
    """The names that a program name with a glob (/usr/bin/cur?) may stand for, besides the name itself."""
    out: List[str] = []
    for n in names:
        out.append(n)
        if not _GLOB_HEAD_RE.search(n):
            continue
        rx = re.compile("^" + _glob_source(n, False) + "\\Z")
        out.extend(c for c in _GLOB_CANDIDATES if rx.match(c))
    return out


def _quote_word(w: str) -> str:
    return "'" + str(w).replace("'", "'\\''") + "'"


def _quote_assign(a: str) -> str:
    i = a.index("=")
    return a[:i + 1] + _quote_word(a[i + 1:])


def _fill_positional(code: str, args: List[str]) -> str:
    """The code of sh -c 'rm -rf "$1"' _ ~ with the positional arguments in place: args[0] is $0, args[1] is $1."""
    # "$@" is one word for each argument; the other forms are the arguments written out in place.
    each = re.sub(r'"\$(?:@|\{@\})"', lambda _m: " ".join(_quote_word(a) for a in args[1:]), code)

    def fill(m: "re.Match[str]") -> str:
        if m.group(3) or m.group(4):
            return " ".join(args[1:])
        n = int(m.group(1) if m.group(1) is not None else m.group(2))
        return args[n] if n < len(args) else ""

    return re.sub(r"\$(?:\{(\d{1,3})\}|(\d)|([@*])|\{([@*])\})", fill, each, flags=_A)


_WATCH_VALUE = frozenset(("-n", "--interval", "-w", "--width"))
_PARALLEL_VALUE = frozenset(("-j", "-n", "-N", "-S", "-a", "-I", "-L", "-P", "-d", "-E", "--jobs", "--max-args", "--max-lines",
                             "--sshlogin", "--arg-file", "--delimiter", "--eof", "--replace"))
_PARALLEL_SOURCE = frozenset((":::", "::::", ":::+", "::::+"))
_MAX_PARALLEL_ARGS = 64
_PARALLEL_SLOT_RE = re.compile(r"\{(?:[./#]|//|/\.|\./)?\}")


def _indirect_code(head: str, rest: List[str]) -> List[str]:
    """The shell text a program runs that these rules do not otherwise read: watch CMD, parallel CMD ::: ARGS, script -c CMD,
    trap 'CMD' SIGNAL, at / batch with the job on a here-string."""
    if head == "watch":
        i = 0
        while i < len(rest):
            w = rest[i]
            if w == "--":
                i += 1
                break
            if not w.startswith("-"):
                break
            if w in _WATCH_VALUE:
                i += 1
            i += 1
        return [" ".join(rest[i:])] if i < len(rest) else []
    if head == "parallel":
        i = 0
        while i < len(rest):
            w = rest[i]
            if w == "--":
                i += 1
                break
            if not w.startswith("-") or w in _PARALLEL_SOURCE:
                break
            if w in _PARALLEL_VALUE:
                i += 1
            i += 1
        j = i
        while j < len(rest) and rest[j] not in _PARALLEL_SOURCE:
            j += 1
        tmpl = rest[i:j]
        if not tmpl or j >= len(rest):
            return []
        values = [w for w in rest[j:] if w not in _PARALLEL_SOURCE][:_MAX_PARALLEL_ARGS]
        placed = any(_PARALLEL_SLOT_RE.search(w) for w in tmpl)
        return [" ".join([_PARALLEL_SLOT_RE.sub(lambda _m, v=v: v, w) for w in tmpl] if placed else tmpl + [v]) for v in values]
    if head == "script":
        k = next((j for j, w in enumerate(rest) if re.match(r"^-[A-Za-z]*c\Z", w) or w == "--command" or w.startswith("--command=")), -1)
        if k < 0:
            return []
        if rest[k].startswith("--command="):
            return [rest[k][10:]]
        return [rest[k + 1]] if k + 1 < len(rest) else []
    if head == "trap":
        i = 0
        while i < len(rest) and re.match(r"^-[A-Za-z]*\Z", rest[i]) and rest[i] != "-":
            i += 1
        if i < len(rest) and rest[i] == "--":
            i += 1
        return [rest[i]] if i < len(rest) and rest[i] not in ("-", "") else []
    if head in ("at", "batch"):
        k = next((j for j, w in enumerate(rest) if w.startswith("<<<")), -1)
        if k < 0:
            return []
        if rest[k] == "<<<":
            return [rest[k + 1]] if k + 1 < len(rest) else []
        return [rest[k][3:]]
    return []


# A call that runs a shell command from interpreter code: os.system("..."), subprocess.run("..." or ["rm", "-rf", ...]),
# child_process.execSync("..."), perl system("rm", "-rf", "~"), ruby `...`. The strings are read as the command they spell.
_EXEC_CALL_RE = re.compile(
    r"\b(?:os\s{0,20}\.\s{0,20}(?:system|popen)|subprocess\s{0,20}\.\s{0,20}(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput)"
    r"|(?:execFileSync|execFile|execSync|exec|spawnSync|spawn)|system|popen)\s{0,20}\(?\s{0,20}", _A)
_EXEC_LITERAL_RE = re.compile(r"""\s{0,20}\[?\s{0,20}[rRbBuUfF]{0,2}(['"`])((?:[^'"`\\\r\n]|\\.){0,500}?)\1""", _A)
_EXEC_LIST_SEP_RE = re.compile(r"\s{0,20},\s{0,20}\[?", _A)
_EXEC_BACKTICK_RE = re.compile(r"`([^`\r\n]{1,500})`")
_EXEC_WORD_RE = re.compile(r"\b(?:system|exec|spawn|popen)\b", _A)
_MAX_EXEC_COMMANDS = 32


def _interpreter_commands(code: str) -> List[str]:
    out: List[str] = []
    if "(" not in code and "`" not in code and not _EXEC_WORD_RE.search(code):
        return out
    for m in _EXEC_CALL_RE.finditer(code):
        if len(out) >= _MAX_EXEC_COMMANDS:
            break
        at = m.end()
        words: List[str] = []
        for _ in range(64):
            lit = _EXEC_LITERAL_RE.match(code, at)
            if not lit:
                break
            words.append(lit.group(2))
            at = lit.end()
            sep = _EXEC_LIST_SEP_RE.match(code, at)
            if not sep:
                break
            at = sep.end()
        if words:
            out.append(words[0] if len(words) == 1 else words[0] + " " + " ".join(_quote_word(w) for w in words[1:]))
    for m in _EXEC_BACKTICK_RE.finditer(code):
        if len(out) < _MAX_EXEC_COMMANDS:
            out.append(m.group(1))
    return out


def _piped_jobs(pipe: List[List[Tuple[List[str], Optional[str]]]], depth: int, known: Any, rc: int) -> Optional[str]:
    """A command that reads shell text from its input runs the text echo or printf writes into it: echo "CMD" | at now,
    echo "CMD" | sh, echo "CMD" | ssh host. xargs CMD runs CMD with those words added (or in place of its replace string)."""
    for j in range(1, len(pipe)):
        sinks: List[Optional[Dict[str, Any]]] = []
        for words, _sep in pipe[j]:
            un = _unwrap_dir(_strip_redirects(words))[0]
            name = _program_name(un[0] if un else "")
            rest = un[1:]
            if name in ("at", "batch"):
                sinks.append(None)
            elif (
                name in _SHELLS
                and not any(re.match(r"^-[A-Za-z]*c[A-Za-z]*\Z", w, _A) for w in rest)
                and ("-s" in rest or not any(w[:1] != "-" for w in rest))
            ):
                sinks.append(None)
            elif name == "ssh" and not _ssh_command(rest):
                sinks.append(None)
            raw = _strip_redirects(words)
            xi = _xargs_at(raw)
            if xi >= 0:
                sinks.append(_xargs_parse(raw[xi + 1:]))
        if not sinks:
            continue
        for words, _sep in pipe[j - 1]:
            w2 = _unwrap_dir(_strip_redirects(words))[0]
            if not re.match(r"^(?:echo|printf)\Z", _program_name(w2[0] if w2 else "")):
                continue
            given = [w for w in w2[1:] if not re.match(r"^-[neE]+\Z", w) and not re.match(r"^%[sb]\\?[n0]?\Z", w)]
            if not given:
                continue
            for sink in sinks:
                texts = _xargs_commands(sink, " ".join(given).split()) if sink is not None else [" ".join(given)]
                for text in texts:
                    if not text.strip():
                        continue
                    if depth >= _MAX_DEPTH:
                        return _OVERFLOW
                    hit = _analyze(text, depth + 1, known, rc=rc)
                    if hit:
                        return hit
    return None


_XARGS_VALUE = "IPnLEdasS"
_XARGS_LONG_VALUE = frozenset(("--max-args", "--max-lines", "--max-chars", "--max-procs", "--delimiter", "--eof", "--arg-file", "--process-slot-var"))
_MAX_XARGS_VALUES = 64
_SELF_WORD_RE = re.compile(r"^\$(?:0|\{0\}|BASH_SOURCE|\{BASH_SOURCE(?:\[0\])?\})\Z", _A)
_SELF_CODE_RE = re.compile(r"^\s*(?:exec\s+)?\$(?:0|\{0\}|BASH_SOURCE|\{BASH_SOURCE(?:\[0\])?\})(?:\s|\Z)", _A)
_SSH_VALUE = "bcDEeFIiJLlmOopQRSWw"
_AS_WORD_RE = re.compile(r"^[\w@%+=:,./~-]+\Z", _A)


def _as_word(w: str) -> str:
    return w if _AS_WORD_RE.match(w) else _quote_word(w)


def _xargs_parse(rest: List[str]) -> Dict[str, Any]:
    """The options of xargs: the command it runs (template), whether it runs jobs in parallel (-P with a value other than 1),
    and the replace string (-I{}, -i, --replace)."""
    out: Dict[str, Any] = {"template": [], "parallel": False, "repl": None}
    n = len(rest)
    i = 0
    while i < n:
        w = rest[i]
        if w == "--":
            i += 1
            break
        if w[:1] != "-" or w == "-":
            break
        if w.startswith("--"):
            eq = w.find("=")
            name = w if eq < 0 else w[:eq]
            if name == "--replace":
                out["repl"] = "{}" if eq < 0 else w[eq + 1:]
            elif name in _XARGS_LONG_VALUE:
                if eq < 0:
                    i += 1
                    v = rest[i] if i < n else None
                else:
                    v = w[eq + 1:]
                if name == "--max-procs" and v != "1":
                    out["parallel"] = True
            i += 1
            continue
        k = 1
        while k < len(w):
            c = w[k]
            if c in _XARGS_VALUE:
                if k + 1 < len(w):
                    v = w[k + 1:]
                else:
                    i += 1
                    v = rest[i] if i < n else None
                if c == "P" and v != "1":
                    out["parallel"] = True
                if c == "I":
                    out["repl"] = v
                break
            if c in "iel":
                if c == "i":
                    out["repl"] = w[k + 1:] if k + 1 < len(w) else "{}"
                break
            k += 1
        i += 1
    out["template"] = rest[i:]
    return out


def _xargs_commands(x: Dict[str, Any], values: List[str]) -> List[str]:
    """The command lines xargs runs for the values it reads (none known: the command as written)."""
    template = x["template"]
    if not template:
        return []
    vals = values[:_MAX_XARGS_VALUES]
    repl = x["repl"]
    if repl and vals:
        return [" ".join(_as_word(w.replace(repl, v)) for w in template) for v in vals]
    words = [_as_word(w) for w in template] + ([] if repl else [_as_word(v) for v in vals])
    return [" ".join(words)]


def _xargs_bomb(x: Dict[str, Any]) -> bool:
    """A parallel xargs whose command is the program itself again ($0, sh -c '$0'): each job starts more jobs."""
    t = x["template"]
    if not x["parallel"] or not t:
        return False
    if _SELF_WORD_RE.match(t[0]):
        return True
    if _program_name(t[0]) not in _SHELLS:
        return False
    k = next((j for j, w in enumerate(t) if re.match(r"^-[A-Za-z]*c[A-Za-z]*\Z", w, _A)), -1)
    if k < 0:
        return len(t) > 1 and bool(_SELF_WORD_RE.match(t[1]))
    return k + 1 < len(t) and bool(_SELF_CODE_RE.match(t[k + 1]))


def _ssh_command(rest: List[str]) -> List[str]:
    """The words after the host of an ssh command line: the command the remote shell runs."""
    n = len(rest)
    i = 0
    while i < n:
        w = rest[i]
        if w == "--":
            i += 1
            break
        if w[:1] != "-" or w == "-":
            break
        for k in range(1, len(w)):
            if w[k] in _SSH_VALUE:
                if k + 1 >= len(w):
                    i += 1
                break
        i += 1
    cmd = rest[i + 1:] if i < n else []
    return cmd[1:] if cmd[:1] == ["--"] else cmd


def _xargs_at(words: List[str]) -> int:
    """Where xargs stands in a command (after wrappers, options and VAR=value words), or -1. The wrapper reading already makes
    its command the head; this finds the options and the input that reading drops."""
    for i in range(min(len(words), 8)):
        w = str(words[i])
        if _program_name(w) == "xargs":
            return i
        if not (_program_name(w) in _WRAPPER_CAP_NAMES or _ASSIGN_RE.match(w) or w[:1] == "-" or (i > 0 and str(words[i - 1])[:1] == "-")):
            return -1
    return -1


def _here_string(rest: List[str]) -> Optional[Tuple[List[str], Optional[str]]]:
    """The text of a here-string (cmd <<< "text") and the words before it."""
    k = next((j for j, w in enumerate(rest) if w == "<<<" or w.startswith("<<<")), -1)
    if k < 0:
        return None
    if rest[k] == "<<<":
        return rest[:k], (rest[k + 1] if k + 1 < len(rest) else None)
    return rest[:k], rest[k][3:]


def _check_head(args: List[str], depth: int, known: Any, rc: int = 0, envs: Optional[List[str]] = None) -> Optional[str]:
    """The rules for one simple command whose head is args[0]."""
    head = _program_name(args[0])
    rest = args[1:]
    envs = envs or []
    # A program name with a glob (/bin/r* -rf ~) may be any program that matches it: each one these rules read is checked.
    if _GLOB_HEAD_RE.search(head):
        rx = re.compile("^" + _glob_source(head, False) + "\\Z")
        for c in _GLOB_CANDIDATES:
            if rx.match(c):
                glob_hit = _check_head([c] + rest, depth, known, rc, envs)
                if glob_hit:
                    return glob_hit

    code: Optional[str] = None
    positional: List[str] = []
    if head in _SHELLS or head == "su":
        k = next((j for j, w in enumerate(rest) if re.match(r"^-[A-Za-z]*c[A-Za-z]*\Z", w)), -1)
        if k >= 0 and k + 1 < len(rest):
            code = rest[k + 1]
            if head in _SHELLS:
                positional = rest[k + 2:]
    elif head == "eval":
        code = " ".join(rest)
    elif head in _POWERSHELLS:
        k = next((j for j, w in enumerate(rest) if re.match(r"^-c(?:ommand)?\Z", w, re.I)), -1)
        if k >= 0:
            code = " ".join(rest[k + 1:])
    elif head == "cmd":
        k = next((j for j, w in enumerate(rest) if re.match(r"^/[ck]\Z", w, re.I)), -1)
        if k >= 0:
            code = " ".join(rest[k + 1:])
    # The code is a download in a substitution (X="$(curl URL)"; sh -c "$X"): the same as sh -c "$(curl URL)".
    if (
        code is not None
        and (head in _SHELLS or head in ("su", "eval"))
        and re.match(r"^\s*(?:\$\(|`)", code)
        and _SHELL_RUNS_DOWNLOAD_RE.search('sh -c "' + code + '"')
    ):
        return "pipe_to_shell"
    # Past the nesting limit a shell string is refused, not skipped: its commands would not be checked.
    if code is not None and depth >= _MAX_DEPTH and code.strip() != "":
        return _OVERFLOW
    if code is not None and depth < _MAX_DEPTH:
        hit = _analyze(code, depth + 1, known, rc=rc)
        if hit:
            return hit

    # Code an interpreter runs from its command line: python -c, node -e, perl -e, ruby -e.
    kind = _interpreter_kind(head)
    if kind and any(_fork_code(c) for c in _interpreter_code(kind, rest)):
        return "fork_bomb"
    if kind and any(_code_deletes_protected(c) for c in _interpreter_code(kind, rest)):
        return "rm_root_home"

    # More shell text the command runs: the code of sh -c with its positional arguments and the VAR=x words in front of it
    # filled in, what watch, parallel, script, trap and at run, and the commands an interpreter's system() call is given.
    more: List[str] = []
    if code is not None and head in _SHELLS and positional and re.search(r"\$[\d@*{]", code):
        more.append(_fill_positional(code, positional))
    if code is not None and envs:
        more.append("; ".join(_quote_assign(a) for a in envs) + "; " + code)
    more.extend(_indirect_code(head, rest))
    # sh <<< "CMD": the shell reads CMD from its input.
    if code is None and head in _SHELLS:
        hs = _here_string(rest)
        if hs and hs[1]:
            more.append(hs[1])
    if kind:
        for c in _interpreter_code(kind, rest):
            more.extend(_interpreter_commands(c))
    if more:
        if depth >= _MAX_DEPTH:
            return _OVERFLOW
        for text in more:
            more_hit = _analyze(text, depth + 1, known, rc=rc)
            if more_hit:
                return more_hit

    # ssh HOST CMD: the remote shell runs CMD like a local one (from the remote folder, which is not tracked). A here-string is its input.
    if head == "ssh":
        hs = _here_string(rest)
        cmd = _ssh_command(hs[0] if hs else rest)
        lines: List[str] = []
        if cmd:
            lines.append(" ".join(cmd))
        if hs and hs[1] and (not cmd or _program_name((" ".join(cmd).split() or [""])[0]) in _SHELLS):
            lines.append(hs[1])
        if lines and depth >= _MAX_DEPTH:
            return _OVERFLOW
        for t in lines:
            ssh_hit = _analyze(t, depth + 1, None, rc=rc)
            if ssh_hit:
                return ssh_hit

    if head in _RM_HEADS:
        if any(_recursive_flag(w, head) for w in rest) and any(_dangerous_path(_from_cwd(known, w)) for w in _operands(rest, head)):
            return "rm_root_home"
    if head == "find":
        paths: List[str] = []
        # GNU find takes -P, -L, -H, -O<level> and -D <options> before the starting paths; they do not end the list of paths.
        first = 0
        while first < len(rest):
            if re.match(r"^-(?:[PLH]|O\d*)\Z", rest[first]):
                first += 1
            elif rest[first] == "-D":
                first += 2
            else:
                break
        for w in rest[first:]:
            if w.startswith("-") or w == "(" or w == "!":
                break
            paths.append(w)
        # After a cd to a protected folder, a find with no path starts at ".".
        if known and not paths:
            paths.append(".")
        # -execdir, -ok and -okdir run the program like -exec does (in the folder of each file, or after a prompt).
        delete = "-delete" in rest or any(
            re.match(r"^-(?:exec|execdir|ok|okdir)\Z", w)
            and re.match(r"^(?:rm|shred)\Z", _program_name(rest[j + 1] if j + 1 < len(rest) else ""))
            for j, w in enumerate(rest)
        )
        # From the filesystem root even a filtered delete is refused: a test does not make that safe.
        filtered = any(_FIND_TESTS.match(w) for w in rest)
        from_root = any(_dangerous_path(_from_cwd(known, w)) == "root" for w in paths)
        if delete and (not filtered or from_root) and any(_dangerous_path(_from_cwd(known, w)) for w in paths):
            return "rm_root_home"
        # -files0-from FILE (or - for stdin) loads the starting paths from a file the command text does not show, so a delete
        # over them cannot be checked: refuse it (fail closed). It is never read. Non-deleting uses (-print) stay allowed.
        if delete and "-files0-from" in rest:
            return "rm_root_home"
        # The command an -exec, -execdir, -ok or -okdir runs (up to its ; or +) is read like any other command, at the same
        # depth: a shell -c inside it counts toward the nesting limit the way a shell -c inside a shell -c does.
        i = first
        while i < len(rest):
            if re.match(r"^-(?:exec|execdir|ok|okdir)\Z", rest[i]):
                j = i + 1
                while j < len(rest) and not re.match(r"^\\?;\Z|^\+\Z", rest[j]):
                    j += 1
                # -execdir and -okdir run it from the folder of each matched file, not from the folder find was started in.
                exec_hit = None
                if j > i + 1:
                    if re.match(r"^-(?:execdir|okdir)\Z", rest[i]):
                        exec_hit = _check_execdir(rest[i + 1:j], depth, known, paths or ["."], rc)
                    else:
                        exec_hit = _check_child(rest[i + 1:j], depth, known, rc)
                if exec_hit:
                    return exec_hit
                i = j
            i += 1
    if head in ("chmod", "chown", "chgrp"):
        if any(re.match(r"^-[A-Za-z]*R[A-Za-z]*\Z", w) or w == "--recursive" for w in rest):
            ops = _operands(rest, head)
            mode = ops[0] if ops else ""
            targets = [d for d in (_dangerous_path(_from_cwd(known, w)) for w in ops[1:]) if d]
            if "root" in targets or "system" in targets:
                return "perm_root"
            if head == "chmod" and "home" in targets and _world_writable(mode):
                return "perm_root"
    if head == "dd":
        if any(w.startswith("of=") and _BLOCK_DEVICE_RE.match(w[3:]) for w in rest):
            return "disk_overwrite"
    if _DISK_TOOLS.match(head) and any(_BLOCK_DEVICE_RE.match(w) for w in rest):
        return "disk_overwrite"
    return None


def _check_child(words: List[str], depth: int, cwd: Any, rc: int = 0) -> Optional[str]:
    """The command an -exec runs, read from the folder cwd: as a command, and as a one-command pipeline (its downloads)."""
    return _check_simple(_expand_pwd(words, cwd), depth, cwd, rc) or _check_pipeline([(words, None)], cwd, rc)


def _exec_root_folder(word: str, known: Any) -> Any:
    """The folder a find starting path names: a folder chain, or None when it cannot be told (a variable, a substitution,
    a glob, ~user, or a relative path from an unknown folder)."""
    w = str(word)
    if not w or re.search(r"[$`*?\[\]{}()%]", re.sub(r"^(?:~|\$HOME|\$\{HOME\})(?=/|\Z)", "", w, flags=re.I)):
        return None
    if _ANCHORED_RE.match(w):
        f = _folder_of(w)
        if f is not None and f is not _CWD_LOST and f is not _CWD_OVERFLOW and f.kind == "other":
            return None
        return f
    return _folder_rel(known, w)


# The startup-file and ssh key names a download must not be written to, in whatever folder (see _check_execdir).
_RC_NAME_RE = re.compile(
    r"^(?:\.(?:bashrc|bash_profile|bash_login|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|kshrc|cshrc|tcshrc)"
    r"|authorized_keys2?|config\.fish)\Z",
    _A,
)
# rc mode, passed down the calls as rc: 0 normal; 1: protected names count in any folder; 2: also any relative target that names a folder


def _check_execdir(words: List[str], depth: int, known: Any, roots: List[str], rc: int = 0) -> Optional[str]:
    """find -execdir runs its command from the folder of each matched file, which can be any folder below a starting path.
    The command is read from each starting path that can be named; and, whatever the folder, a relative target whose name is
    a protected startup file or authorized_keys counts as protected (the rc mode)."""
    unsure = False
    for r in roots:
        f = _exec_root_folder(r, known)
        # A folder that cannot be told, including one reached after the folder was lost (cd .. above the home folder): unsure.
        if f is None or f is _CWD_LOST:
            unsure = True
            continue
        if f is _CWD_OVERFLOW:
            return _OVERFLOW
        hit = _check_child(words, depth, f, rc)
        if hit:
            return hit
    # When the folder it runs in cannot be told (a starting path that is not literal, or a relative one from an unknown or lost
    # folder), any relative target with a folder in it (etc/profile, ../etc/profile) is refused as well; a plain file name is not.
    if known is _CWD_LOST:
        unsure = True
    # The mode is passed down with the call (never kept in module state), so overlapping checks cannot see each other's.
    return _check_child(words, depth, None if unsure else known, 2 if unsure else 1)


def _is_rc_path(w: str) -> bool:
    t = str(w).replace("\\", "/")
    t = re.sub(r"^~/", "/", t)
    t = re.sub(r"^\$\{?home\}?/", "/", t, flags=re.I)
    if _RC_UNIX_RE.search(t) or _RC_PS_RE.search(str(w)):
        return True
    slashed = str(w).replace("\\", "/")
    return any(u != slashed and _is_rc_path(u) for u in (_resolve_dots(slashed, 2), _resolve_dots(slashed, 1)))


def _out_flag(w: str) -> bool:
    return bool(
        re.match(r"^-[A-Za-z]*[oO]\Z", w)
        or re.match(r"^--output(?:-document)?\Z", w)
        or re.match(r"^-out(?:f(?:i(?:l(?:e)?)?)?)?\Z", w, re.I)
    )


# The first comma is matched by [^{},]*, so the pattern has one way to match and cannot backtrack.
_BRACE_RE = re.compile(r"\{([^{},]*,[^{}]*)\}")


# A brace list has at least two alternatives, so more than 6 lists in one word always pass the default limit of 64.
# The recursion stops there instead of following one level per list (2000 lists overflowed the stack).
_BRACE_MAX_DEPTH = 8


def _expand_braces(s: str, limit: int = 64, depth: int = 0) -> Optional[List[str]]:
    """Alternatives of a word with brace lists (a{b,c} -> ab, ac); None when there are too many."""
    m = _BRACE_RE.search(s)
    if not m:
        return [s]
    if depth >= _BRACE_MAX_DEPTH:
        return None
    out: List[str] = []
    seen = 0  # every alternative counts towards the limit, repeated ones too
    for alt in m.group(1).split(","):
        rest = _expand_braces(s[:m.start()] + alt + s[m.end():], limit, depth + 1)
        if rest is None:
            return None
        for x in rest:
            seen += 1
            if seen > limit:
                return None
            if x not in out:  # the outer list repeats its other alternatives for each inner one
                out.append(x)
    return out


_SEQ_RE = re.compile(r"\{(?:([A-Za-z])\.\.([A-Za-z])|(\d{1,2})\.\.(\d{1,2}))\}")


def _expand_seq(m: "re.Match[str]") -> str:
    a, b, n, k = m.groups()
    is_chr = a is not None
    if is_chr:
        if (a < "a") != (b < "a"):
            return m.group(0)  # mixed case: bash also walks the characters between, not worth following
        start, end = ord(a), ord(b)
    else:
        start, end = int(n), int(k)
    step = 1 if start <= end else -1
    items = [chr(c) if is_chr else str(c) for c in range(start, end + step, step)]
    return items[0] if len(items) == 1 else "{" + ",".join(items) + "}"


def _brace_alts(w: str) -> Optional[List[str]]:
    """The words a brace list in `w` expands to (c{u,}rl -> curl, cl), `{x..y}` with one-character or short
    numeric ends included; just `w` when there is none, and None when there are too many: the caller reads that
    as a match, since the shell runs the first alternative and any of them may be it."""
    return _expand_braces(_SEQ_RE.sub(_expand_seq, str(w)))


def _strip_redirects(words: List[str]) -> List[str]:
    """The words of a command without its redirections and their targets (>> ~/.bashrc curl URL is curl URL)."""
    out: List[str] = []
    skip = False
    for w in words:
        if skip:
            skip = False
            continue
        if re.match(r"^\d*[<>]>?\|?\Z", w, _A):
            skip = True
            continue
        if re.match(r"^\d*[<>]>?\|?[^<>(\s]", w, _A):
            continue
        out.append(w)
    return out


def _segment_dir(known: Any, d: Optional[List[str]]) -> Any:
    """The folder a segment of a pipeline runs in: known (None = unknown) moved by an env -C / sudo -D in front of it."""
    return _in_dir(known, d) if d else known


def _pipe_args(a: List[str], unsure: bool) -> List[str]:
    """The words of a pipeline segment from its program on. When the wrapper chain may not end on the program (unsure) and
    its head is not a downloader, shell or interpreter, the first later word that is one starts it (curl URL | nice --adj 5 sh)."""
    if not unsure or len(a) < 2:
        return a

    def is_prog(w: str) -> bool:
        n = _program_name(w)
        return n in _DOWNLOADERS or n in _SHELLS or bool(_interpreter_kind(n))

    if is_prog(a[0]):
        return a
    j = next((i for i in range(1, len(a)) if is_prog(a[i])), -1)
    return a[j:] if j > 0 else a


def _check_pipeline(
    pipe: List[Tuple[List[str], Optional[str]]], known: Optional[str] = None, rc: int = 0
) -> Optional[str]:
    heads = []
    for words, _sep in pipe:
        a, d, _ovf, _spl, unsure, _all, _tail, _asg = _unwrap_dir(_strip_redirects(words))
        a = _pipe_args(a, unsure)
        alts = _brace_alts(a[0]) if a else [""]
        names = _glob_names([_program_name(x) for x in (alts if alts is not None else [str(a[0])])])
        heads.append((a, names[0], names, alts is None, _segment_dir(known, d)))
    if any(h[4] is _CWD_OVERFLOW for h in heads):
        return _OVERFLOW
    first_dl = next((j for j, h in enumerate(heads) if h[3] or any(n in _DOWNLOADERS for n in h[2])), -1)
    if first_dl >= 0:
        for j in range(first_dl + 1, len(pipe)):
            args, head, names, overflow, _dir = heads[j]
            # an interpreter that reads its program from the pipe (python3, python3 -, node, perl, ruby)
            interp = "" if overflow or any(n in _SHELLS for n in names) else next((k for k in map(_interpreter_kind, names) if k), "")
            if interp:
                if _reads_script_from_stdin(interp, args[1:]):
                    return "pipe_to_shell"
                continue
            if not overflow and not any(n in _SHELLS for n in names):
                continue
            rest = args[1:]
            if any(re.match(r"^-[A-Za-z]*[cn][A-Za-z]*\Z", w) for w in rest):
                continue
            files = [w for w in rest if not w.startswith("-")]
            if not files or "-s" in rest or "-" in rest:
                return "pipe_to_shell"
        for j, (words, _sep) in enumerate(pipe):
            for i, w in enumerate(words):
                prev = words[i - 1] if i > 0 else ""
                target: Optional[str] = None
                if re.match(r"^\d*>>?\|?\Z", prev, _A):
                    target = w
                elif re.match(r"^\d*>>?\|?.+\Z", w, _A | re.S):
                    target = re.sub(r"^\d*>>?\|?", "", w, count=1, flags=_A)
                elif _out_flag(prev):
                    target = w
                elif re.match(r"^(?:--output|--output-document|-OutFile)[=:]", w, re.I):
                    target = re.sub(r"^[^=:]*[=:]", "", w, count=1)
                elif re.match(r"^-[A-Za-z]*?[oO]\S", w):
                    target = re.sub(r"^-[A-Za-z]*?[oO]", "", w, count=1)  # curl -o$HOME/.bashrc
                elif heads[j][1] == "tee" and not w.startswith("-") and i > 0:
                    target = w
                elif heads[j][1] == "dd" and w.startswith("of="):
                    target = w[3:]
                if target is not None:
                    # A relative file is read from the folder an earlier cd, pushd or env -C moved to.
                    alts = _brace_alts(_rc_from_cwd(heads[j][4], target))
                    if alts is None or any(_is_rc_path(t) for t in alts):
                        return "rc_download"
                    if rc == 2 and any(not _ANCHORED_RE.match(t) and re.search(r"[\\/]", t) for t in alts):
                        return "rc_download"
                    # find -execdir runs the command at an unknown depth below its starting path, so a relative target that
                    # climbs with .. can land anywhere above it (../etc/profile from /srv is /etc/profile): refused.
                    if rc and not _ANCHORED_RE.match(target) and re.search(r"(?:^|[\\/])\.\.(?:[\\/]|\Z)", target):
                        return "rc_download"
                    if rc and any(_RC_NAME_RE.match(re.split(r"[\\/]", t)[-1]) for t in alts):
                        return "rc_download"
    for words, _sep in pipe:
        for t in _redirect_targets(words):
            if _BLOCK_DEVICE_RE.match(t):
                return "disk_overwrite"
    return None


# Most backtick substitutions read from a changed folder in one command line; past it the line is refused.
_MAX_TICK_READS = 200


def _check_pipeline_readings(
    pipe: List[List[Tuple[List[str], Optional[str]]]], known: Any = None, rc: int = 0
) -> Optional[str]:
    """A pipeline whose commands each have several readings is checked once for every combination."""
    total = 1
    for r in pipe:
        total *= len(r)
        if total > _MAX_PIPE_READINGS:
            return _OVERFLOW
    idx = [0] * len(pipe)
    for _ in range(total):
        hit = _check_pipeline([r[idx[i]] for i, r in enumerate(pipe)], known, rc)
        if hit:
            return hit
        for i in range(len(idx) - 1, -1, -1):
            idx[i] += 1
            if idx[i] < len(pipe[i]):
                break
            idx[i] = 0
    return None


def _check_segments(
    segs: List[Tuple[List[str], Optional[str]]], depth: int, cwd0: Any = None, rc: int = 0
) -> Optional[str]:
    """cwd0 is the folder a cd or pushd earlier in the same command line moved to (None = unknown). A cd inside a pipeline or a background command runs in a subshell and does not count."""
    pipe: List[List[Tuple[List[str], Optional[str]]]] = []  # for each command of the pipeline, its readings
    known = cwd0  # the folder reached so far: a _Folder, _CWD_LOST, or None when unknown
    # A ( group runs in a subshell: a cd inside it does not move the folder of what follows the ). Each "(" saves the folder.
    groups: List[Any] = []
    raws = getattr(segs, "raws", None)
    opens = getattr(segs, "opens", None)
    ticks = 0
    var_scope = _Vars()
    for idx, (words0, sep) in enumerate(segs):
        # Literal variables assigned earlier on the line are filled in (X=curl; $X url | sh). A variable an assignment may
        # not have changed (after &&, in an if, ...) holds each of its values, and every reading is checked.
        readings = var_scope.apply(words0, sep, opens[idx] if opens else 0)
        if var_scope.overflow:
            return _OVERFLOW
        if sep == "(" and len(groups) < _MAX_SEGMENTS:
            groups.append(known)
        for w1 in readings:
            hit = _check_simple(_expand_pwd(w1, known), depth, known, rc)
            if hit:
                return hit
        # A command substitution in backticks starts in the folder the line has reached, like $( ) and sh -c. While the folder
        # is still the one the line started in, the whole-line reading in _analyze() has already covered it.
        if raws and raws[idx] and known is not cwd0 and depth < _MAX_DEPTH:
            ticks += 1
            if ticks > _MAX_TICK_READS:
                return _OVERFLOW
            inner = _backtick_code(raws[idx])
            inner_hit = _analyze(inner, depth + 1, known, rc=rc) if inner else None
            if inner_hit:
                return inner_hit
        # The same for a $( ) inside a double-quoted string: read at the same level, from the folder the line has reached.
        if raws and raws[idx] and known is not cwd0 and "$(" in raws[idx] and '"' in raws[idx]:
            bodies = _dq_subst_bodies(raws[idx])
            if bodies is None or ticks + len(bodies) > _MAX_TICK_READS:
                return _OVERFLOW
            ticks += len(bodies)
            for body in bodies:
                body_hit = _analyze(body, depth, known, rc=rc) if body.strip() else None
                if body_hit:
                    return body_hit
        if sep not in ("|", "|&", "&"):
            # A cd whose target depends on which value a variable holds leaves the folder unknown (protected).
            to: Any = _NOT_CD
            for w1 in readings:
                t = _cd_target(_unwrap(w1), known)
                if t is _CWD_OVERFLOW:
                    return _OVERFLOW
                if len(readings) == 1:
                    to = t
                elif t is not _NOT_CD:
                    to = _CWD_LOST
            if to is not _NOT_CD:
                known = to
        pipe.append([(w1, sep) for w1 in readings])
        if not _is_pipe(sep):
            hit2 = _check_pipeline_readings(pipe, known, rc)
            if hit2:
                return hit2
            hit3 = _piped_jobs(pipe, depth, known, rc)
            if hit3:
                return hit3
            pipe = []
        # A ( dropped after a pipe (curl URL | (sh)) opens a group of its own: save the folder so its ) pops that entry, not the enclosing one.
        if opens:
            for _ in range(opens[idx]):
                if len(groups) < _MAX_SEGMENTS:
                    groups.append(known)
        if sep == ")" and groups:
            known = groups.pop()
    return _check_pipeline_readings(pipe, known, rc) if pipe else None


# Names that always hold something in a shell session: they are not read as empty.
_HOME_NAMES = frozenset(("HOME", "USERPROFILE"))
_KEPT_NAMES = frozenset(("HOME", "USERPROFILE", "PWD", "OLDPWD", "SHELL", "BASH", "IFS", "PATH", "USER", "TMPDIR", "TEMP", "TMP", "HOSTNAME"))
_BRACED_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)([^{}]*)\}")
_ARITH_RE = re.compile(r"\$\(\([^()]*\)\)")
_PLAIN_REF_RE = re.compile(r"\$([A-Za-z_][A-Za-z0-9_]*)")
_ASSIGNED_RE = re.compile(r"(?:^|[\s;&|(){])(?:(?:export|declare|typeset|readonly|local)\s+(?:-\w+\s+)*)?([A-Za-z_][A-Za-z0-9_]*)\+?=", _A)
_PWD_SUBST_RE = re.compile(r"\$\(\s*pwd\s*\)|`\s*pwd\s*`", _A)
_WHICH_RE = re.compile(
    r"\$\(\s*(?:which|command\s+-v|type\s+-[pP])\s+([\w.+-]+)\s*\)|`\s*(?:which|command\s+-v)\s+([\w.+-]+)\s*`", _A)
_SHELL_VAR_RE = re.compile(r"(?<![\w$])(?:\$SHELL(?!\w)|\$\{SHELL\}|\$BASH(?!\w)|\$\{BASH\})", _A)
_WORD_CHAR_RE = re.compile(r"[A-Za-z0-9_.-]")
_MAX_EXPAND_PASSES = 8
_KEPT_RE = re.compile("\x01([A-Za-z_][A-Za-z0-9_]*)\x02(?:\x03([^\x04]*)\x04)?")


def _touches(s: str, at: int, ln: int) -> bool:
    return (at > 0 and _WORD_CHAR_RE.match(s[at - 1]) is not None) or (at + ln < len(s) and _WORD_CHAR_RE.match(s[at + ln]) is not None)


def _expansion_readings(text: str) -> List[str]:
    """Other readings of a line whose expansions cannot be known. They only add blocks (like the ANSI-C and backslash readings):
    an unset variable written inside a word is empty (/e${UNSET}tc is /etc), so is an arithmetic expansion, and ${NAME:-w} is
    its default w; a variable the line sets is left to the variable tracker, and a name that is always set (HOME) is left
    alone; for HOME and USERPROFILE a default or an operator may still leave the home folder itself (${HOME:-/tmp}); $(pwd)
    is $PWD, $(which x) and $(command -v x) are x, $SHELL is a shell. A variable that stands alone (rm -rf $DIR) or at the
    edge of a path ($DIR/x) is still not read: its value may be anything."""
    if "$" not in text and "`" not in text:
        return []
    base = text
    if "pwd" in base:
        base = _PWD_SUBST_RE.sub(lambda _m: "$PWD", base)
    if "which" in base or "command" in base or "type" in base:
        base = _WHICH_RE.sub(lambda m: m.group(1) or m.group(2), base)
    if "SHELL" in base or "BASH" in base:
        base = _SHELL_VAR_RE.sub(lambda _m: "sh", base)
    assigned = {m.group(1) for m in _ASSIGNED_RE.finditer(base)}

    def keep(name: str) -> str:
        return "\x01" + name + "\x02"

    def reread(home_keeps: bool) -> str:
        out = base
        for _ in range(_MAX_EXPAND_PASSES):
            if "${" not in out:
                break
            changed = [False]

            def braced(m: "re.Match[str]") -> str:
                name, rest = m.group(1), m.group(2)
                if name in assigned:
                    return keep(name) + ("\x03" + rest + "\x04" if rest else "")
                if rest == "":
                    if name in _HOME_NAMES or not _touches(m.string, m.start(), len(m.group(0))):
                        return keep(name)
                    changed[0] = True
                    return ""
                changed[0] = True
                plus = re.match(r"^:?\+", rest) is not None
                dm = re.match(r"^:?[-=]([\s\S]*)\Z", rest)
                unset = "" if plus else (dm.group(1) if dm else "")
                return keep(name) if home_keeps and name in _HOME_NAMES and not plus else unset

            out = _BRACED_RE.sub(braced, out)
            if not changed[0]:
                break
        out = _ARITH_RE.sub(lambda m: "" if _touches(m.string, m.start(), len(m.group(0))) else m.group(0), out)
        out = _PLAIN_REF_RE.sub(
            lambda m: m.group(0) if m.group(1) in _KEPT_NAMES or m.group(1) in assigned or not (m.start() > 0 and _WORD_CHAR_RE.match(m.string[m.start() - 1])) else "",
            out)
        return _KEPT_RE.sub(lambda m: "${" + m.group(1) + (m.group(2) or "") + "}", out)

    out_list: List[str] = []
    for r in (reread(False), reread(True)):
        if r != text and r not in out_list:
            out_list.append(r)
    return out_list


def _expand_pwd(words: List[str], known: Any) -> List[str]:
    """$PWD, ${PWD} and ~+ name the folder the line has reached (after cd ~, $PWD is the home folder)."""
    if known is None or known is _CWD_OVERFLOW:
        return words
    if not any("PWD" in w or w.startswith("~+") for w in words):
        return words
    here = "/" if known is _CWD_LOST else (_folder_text(known, known.n) or "/")
    return [re.sub(r"\$PWD(?![A-Za-z0-9_])|\$\{PWD\}|^~\+(?=/|\Z)", lambda _m: here, w) for w in words]


# Names a line gives to a command: alias NAME='body' and hash -p PATH NAME. A later command of the line that starts with the
# name is read as the body. The name has to be used: a definition alone does nothing.
_ALIAS_DEF_RE = re.compile(
    r"""(?:^|[;&|({\n])[ \t]*alias[ \t]+(?:-\w+[ \t]+)*([A-Za-z_][\w.-]{0,63})=('[^']{0,2000}'|"[^"]{0,2000}"|[^\s;&|()<>'"]{1,2000})""", _A)
_HASH_DEF_RE = re.compile(
    r"""(?:^|[;&|({\n])[ \t]*hash[ \t]+-p[ \t]+('[^']{1,500}'|"[^"]{1,500}"|[^\s;&|()<>'"]{1,500})[ \t]+([A-Za-z_][\w.-]{0,63})(?![\w.-])""", _A)
_MAX_NAMED = 16
_MAX_NAMED_USES = 64


def _unquote(s: str) -> str:
    return s[1:-1] if s[:1] in ("'", '"') else s


def _named_readings(text: str) -> Optional[List[str]]:
    """The line again with each use of an alias (or hash -p name) replaced by what it stands for; None when a name is used too many times."""
    if "alias" not in text and "hash" not in text:
        return []
    defs: List[Tuple[str, str, int]] = []
    for m in _ALIAS_DEF_RE.finditer(text):
        if len(defs) >= _MAX_NAMED:
            break
        defs.append((m.group(1), _unquote(m.group(2)), m.end()))
    for m in _HASH_DEF_RE.finditer(text):
        if len(defs) >= _MAX_NAMED:
            break
        defs.append((m.group(2), _unquote(m.group(1)), m.end()))
    out: List[str] = []
    for name, body, end in defs:
        rx = re.compile("([;&|({\\n][ \\t]*)" + re.escape(name) + "(?![\\w.=-])", _A)
        uses = [0]
        over = [False]

        def sub(m: "re.Match[str]") -> str:
            uses[0] += 1
            if uses[0] > _MAX_NAMED_USES:
                over[0] = True
                return m.group(0)
            return m.group(1) + body

        tail = rx.sub(sub, text[end:])
        if over[0]:
            return None
        if uses[0]:
            out.append(text[:end] + tail)
    return out


# base64 text that is decoded and run on the same line: echo BLOB | base64 -d | sh, eval "$(echo BLOB | base64 -d)",
# sh -c "$(base64 -d <<< BLOB)", bash <(echo BLOB | base64 -d). The decoded text is read as a command line. Decoding alone is allowed.
_B64_BLOB = r"([A-Za-z0-9+/]{8,6000}={0,2})"
_B64_DECODE = r"base64\s+(?:-[A-Za-z]*[dD][A-Za-z]*|--decode)"
_B64_ECHO_RE = re.compile(r"""(?<![\w.-])(?:echo|printf)(?:\s+-[neE]+)*(?:\s+%s)?\s+["']?""" + _B64_BLOB + r"""["']?\s*\|\s*""" + _B64_DECODE + r"(?![\w-])", _A)
_B64_HERE_RE = re.compile(r"(?<![\w.-])" + _B64_DECODE + r"""\s*<<<\s*["']?""" + _B64_BLOB + r"""["']?""", _A)
_B64_BEFORE_RE = re.compile(
    r"""(?:(?<![\w.-])eval|(?<![\w.-])(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-\w*c|(?<![\w.-])(?:source|\.)|(?<![\w.-])(?:ba|z|da|k)?sh)\s+["']?(?:\$\(|<\(|`)\s*\Z""", _A)
_B64_AFTER_RE = re.compile(r"""^\s*[)`"']{0,3}\s*\|\s*(?:sudo\s+)?(?:[\w./~-]*/)?(?:ba|z|da|k)?sh(?![\w-])""", _A)
_MAX_DECODED = 16

# NAME=$(echo words) on the line is NAME=words: the output of echo or printf on literal words is known.
_ECHO_ASSIGN_RE = re.compile(
    r"(^|[\s;&|({])((?:(?:export|declare|local|readonly|typeset)\s+(?:-\w+\s+)*)?[A-Za-z_][A-Za-z0-9_]*=)(\$\([^()$`\\]{1,600}\))", _A)


def _literal_reading(text: str) -> str:
    if "=$(" not in text:
        return text

    def sub(m: "re.Match[str]") -> str:
        lit = _literal_output(m.group(3))
        if lit == m.group(3):
            return m.group(0)
        return m.group(1) + m.group(2) + (lit if re.match(r"^[\w@%+=:,./~-]*\Z", lit, _A) else _quote_word(lit))

    return _ECHO_ASSIGN_RE.sub(sub, text)


def _decoded_readings(text: str) -> List[str]:
    out: List[str] = []
    if "base64" not in text:
        return out
    for rx in (_B64_ECHO_RE, _B64_HERE_RE):
        for m in rx.finditer(text):
            if len(out) >= _MAX_DECODED:
                return out
            if not _B64_BEFORE_RE.search(text[max(0, m.start() - 80):m.start()]) and not _B64_AFTER_RE.match(text[m.end():m.end() + 120]):
                continue
            blob = m.group(1).rstrip("=")
            if len(blob) % 4 == 1:
                continue
            try:
                out.append(base64.b64decode(blob + "=" * (-len(blob) % 4)).decode("utf-8", "replace"))
            except Exception:
                continue
    return out


def _analyze(cmd: str, depth: int = 0, known: Any = None, requoted: bool = False, rc: int = 0, expanded: bool = False) -> Optional[str]:
    text = str(cmd)
    if len(text) > _MAX_CHARS:
        return _OVERFLOW
    # The same command with the quotes of its substitutions escaped (see _requote_substitutions), read at the same depth.
    if not requoted and "$(" in text and '"' in text:
        fixed = _requote_substitutions(text)
        if fixed is None:
            return _OVERFLOW
        if fixed != text:
            fixed_hit = _analyze(fixed, depth, known, True, rc)
            if fixed_hit:
                return fixed_hit
    bare = text if len(text) > _QUOTE_SCAN_MAX else _QUOTED_RE.sub("''", text)
    if _FORK_BOMB_RE.search(bare) or _fork_forms(bare):
        return "fork_bomb"
    # PowerShell reading: a backtick and a line break continue the line, and so does a next line that starts with a pipe
    # (PowerShell 7), so `iwr URL` + newline + `| iex` is `iwr URL | iex`.
    if "`" in bare or "\n" in bare:
        ps_bare = _PS_NEXT_PIPE_RE.sub(" |", _PS_TICK_RE.sub("", _PS_LINE_TICK_RE.sub(" ", bare)))
    else:
        ps_bare = bare
    if (
        _SHELL_RUNS_DOWNLOAD_RE.search(text)
        or _SOURCE_DOWNLOAD_RE.search(bare)
        or _SHELL_STDIN_DOWNLOAD_RE.search(text)
        or _PS_PIPE_RE.search(ps_bare)
        or _PS_CALL_RE.search(ps_bare)
    ):
        return "pipe_to_shell"
    if _PS_DISK_RE.search(bare):
        return "disk_overwrite"
    # Past the nesting limit a backtick substitution is refused, not skipped: its commands would not be checked.
    if depth >= _MAX_DEPTH and "`" in text and _backtick_code(text):
        return _OVERFLOW
    segs, truncated = _segments_of(text)
    hit = _check_segments(segs, depth, known, rc)
    if hit:
        return hit
    # A command substitution in backticks runs its text as commands (echo `rm -rf ~`); read them like a sh -c string.
    if depth < _MAX_DEPTH and "`" in text:
        inner = _backtick_code(text)
        inner_hit = _analyze(inner, depth + 1, known, rc=rc) if inner else None
        if inner_hit:
            return inner_hit
    # A $( ) inside a double-quoted string runs too (echo "$(...)"): its text is read as commands, at the same level (a shell
    # -c inside it counts as it does anywhere else; the text shrinks with every step, and the quote rewriting above is capped).
    if "$(" in text and '"' in text:
        bodies = _dq_subst_bodies(text)
        if bodies is None or len(bodies) > _MAX_TICK_READS:
            return _OVERFLOW
        for body in bodies:
            body_hit = _analyze(body, depth, known, rc=rc) if body.strip() else None
            if body_hit:
                return body_hit
    # POSIX reading: an unquoted backslash escapes the next character and is removed (r\m, cu\rl, .bash\rc). The Windows
    # reading above keeps it as a path separator and runs first, so this one only adds blocks: any rule it hits counts.
    if "\\" in text:
        posix_hit = _check_segments(_segments_of(text, True)[0], depth, known, rc)
        if posix_hit:
            return posix_hit
    # ANSI-C quoting: bash reads $'\x63url' as curl. The words are decoded the way bash does, then read again; as above,
    # this reading only adds a block, and only for the rules that name a program, a file or a path ($'\x73h',
    # $'.bash\x72c', $'\x72m' -rf $'\x7e').
    if "$'" in text:
        ansi_hit = _check_segments(_segments_of(_decode_ansi_c(text), True)[0], depth, known, rc)
        if ansi_hit in ("pipe_to_shell", "rc_download", "rm_root_home"):
            return ansi_hit
    # Expansions that cannot be known are read as the worst case: another reading of the line, which only adds blocks.
    if not expanded:
        for alt in _expansion_readings(text):
            alt_hit = _analyze(alt, depth, known, requoted, rc, True)
            if alt_hit:
                return alt_hit
        lit = _literal_reading(text)
        if lit != text:
            lit_hit = _analyze(lit, depth, known, requoted, rc, True)
            if lit_hit:
                return lit_hit
        # Names the line gives to a command (alias, hash -p), and base64 text it decodes and runs.
        named = _named_readings(text)
        if named is None:
            return _OVERFLOW
        for alt in named:
            named_hit = _analyze(alt, depth, known, requoted, rc, True)
            if named_hit:
                return named_hit
        decoded = _decoded_readings(text)
        if decoded and depth >= _MAX_DEPTH:
            return _OVERFLOW
        for d in decoded:
            decoded_hit = _analyze(d, depth + 1, known, rc=rc)
            if decoded_hit:
                return decoded_hit
    # Fail closed: never allow a line whose tail was not read.
    return _OVERFLOW if truncated else None


def check_command(command: str) -> Assessment:
    """
    Check one shell command (Bash, sh, zsh or PowerShell text) against the destructive-command policy.
    Returns an Assessment: verdict 'block' with rule 'destructive:<name>' for one of the narrow shapes
    listed in this module's docstring, else 'allow'.
    """
    # A command that is not text (None, bytes, a number, a list...) was never read, so it is refused, not allowed.
    # The real type decides, never isinstance(), which asks the object for __class__ (a spoofed one passes as str).
    # A subclass of str is read through its built-in storage, so no code of its own runs.
    if type(command) is str:
        hit = _analyze(command, 0)
    elif issubclass(type(command), str):
        hit = _analyze(str.__str__(command), 0)
    else:
        hit = _NOT_A_STRING
    if not hit:
        return Assessment(verdict="allow", confidence=1.0, rule="none", reason=None, rules_version=COMMAND_RULES_VERSION)
    return Assessment(
        verdict="block",
        confidence=0.95,
        rule="destructive:" + hit,
        reason="Destructive command: " + (_NOT_A_STRING_REASON if hit == _NOT_A_STRING else _REASONS.get(hit) or _OVERFLOW_REASON),
        rules_version=COMMAND_RULES_VERSION,
    )
