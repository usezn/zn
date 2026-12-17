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

import re
from typing import Any, Dict, FrozenSet, List, NamedTuple, Optional, Pattern, Set, Tuple

from .rules import Assessment

COMMAND_RULES_VERSION = "2026-12-12.64"

_REASONS = {
    "rm_root_home": "it deletes the home folder, the filesystem root or a system folder, recursively",
    "pipe_to_shell": "it downloads a script and runs it without anyone reading it first",
    "disk_overwrite": "it writes to or formats a disk device",
    "perm_root": "it changes permissions or owners across the whole filesystem or a system folder",
    "fork_bomb": "it is a fork bomb, which freezes the machine",
    "rc_download": "it writes downloaded content into a shell startup file, which runs in every new terminal",
}

_MAX_DEPTH = 3
# Same limit as the policy's own tokenizer: enough simple commands for any text under the shell scan cap.
_MAX_SEGMENTS = 50000
_OVERFLOW = "too_many_commands"
_OVERFLOW_REASON = "it has more commands than can be checked, so it is refused rather than guessed at"
_MAX_CHARS = 200 * 1024
_QUOTE_SCAN_MAX = 20000
_A = re.ASCII
_AI = re.ASCII | re.IGNORECASE

_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_SHELLS = {"sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "rbash"}
_POWERSHELLS = {"pwsh", "pwsh-preview", "powershell"}
_DOWNLOADERS = {"curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "aria2c", "fetch"}
_RM_HEADS = {"rm", "remove-item", "ri", "del", "erase", "rd", "rmdir"}
_CMD_HEADS = {"rd", "rmdir", "del", "erase"}
_DISK_TOOLS = re.compile(r"^(?:mkfs(?:\.[a-z0-9]+)?|mke2fs|mkswap|wipefs|shred|blkdiscard|losetup)$")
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


def _is_block_device(w: str) -> bool:
    """A block device (1.18.0 backport: the plain pattern; the glob reading came later)."""
    # Repeated slashes and "." / ".." segments name the same device (/dev/./sda, //dev/sda, /dev/../dev/sda).
    if w.startswith("/"):
        w = _resolve_dots(re.sub(r"/{2,}", "/", w))
    return bool(_BLOCK_DEVICE_RE.match(w))


# Programs that print their words or only look at them: a later word that names rm here is text, not a command.
# (1.18.0 backport: the table the fix reads; same list as in later versions.)
_TEXT_HEADS = frozenset((
    "echo", "printf", "cat", "grep", "egrep", "fgrep", "rg", "ag", "man", "which", "whereis", "type", "ls", "head", "tail",
    "less", "more", "wc", "diff", "sort", "uniq", "tee", "touch", "mkdir", "cp", "mv", "ln", "git", "npm", "npx", "yarn", "pnpm",
    "pip", "pip3", "cargo", "make", "apt", "apt-get", "dpkg", "brew", "sed", "awk", "test", "[", "read", "alias", "stat", "file",
    "realpath", "basename", "dirname",
))

_RC_UNIX_RE = re.compile(
    r"/\.(?:bashrc|bash_profile|bash_login|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|kshrc|cshrc|tcshrc)\Z"
    r"|/fish/config\.fish\Z|^/etc/(?:profile|bash\.bashrc|zshrc|zsh/zshrc|environment)\Z|^/etc/profile\.d/",
    _A,
)
_RC_PS_RE = re.compile(r"^\$profile(?:\.\w+)?\Z|(?:^|[\\/])(?:microsoft\.powershell_)?profile\.ps1\Z", _AI)

_QUOTED_RE = re.compile(r"'[^']*'|\"(?:[^\"\\]|\\.)*\"")
_FORK_BOMB_RE = re.compile(r"(?<![\w:])([A-Za-z_:][\w:]*)\s*\(\s*\)\s*\{\s*\1\s*\|\s*\1\s*&\s*\}\s*;?\s*\1(?!\w)", _A)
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
    dqs: List[str]  # the text again when it may hold a double-quoted $NAME (read by _prefix_scope), else ''
    opens: List[int]


def _segments_of(cmd: str, posix: bool = False) -> Tuple[List[Tuple[List[str], Optional[str]]], bool]:
    rest = re.sub(r"(\d*[<>]+)&(\d+|-)", r"\1_\2", str(cmd), flags=_A)
    rest = re.sub(r"&>>?", ">", rest)
    # A drive root C:\ before a space is a path, not an escaped space.
    rest = re.sub(r"(^|[\s\"'])([A-Za-z]:)\\(?=\s|\Z)", r"\1\2/", rest)
    out = _Segs()
    out.raws = []
    out.dqs = []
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
        out.append((words, sep))
        raw = rest[:end]
        out.raws.append(raw if "`" in raw else "")
        out.dqs.append(raw if '"' in raw and "$" in raw else "")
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
# and a variable not assigned on the line stays as it is. Linear and capped: once the substitutions have added more
# text than _MAX_EXPANDED, a known variable is no longer filled in and the scope overflows, so the line is refused
# instead of checked with a target it can no longer see (X=/etc; rm -rf $X after a long value used many times).
_MAX_ASSIGNMENTS = 256  # one more and the line is refused
_MAX_VALUE = 8192  # a longer value is not kept (the variable stays unknown)
_MAX_EXPANDED = 256 * 1024  # total text added by substitutions; past it the scope overflows (the line is refused)
_MAX_ALTERNATIVES = 16  # values one variable may hold at once; one more and the line is refused
_MAX_READINGS = 64  # readings of one command (every combination of its variables' values); past it the line is refused
# A for/select loop over a list of plain words: every word is checked on its own, so a long list of harmless words is read
# in full instead of being refused at _MAX_ALTERNATIVES. Past these (distinct words of one list, plus the value the
# variable may keep; readings of one command whose several-valued variables all come from such lists) the line is refused.
_MAX_LOOP_ALTERNATIVES = 256
_MAX_LOOP_READINGS = 256
# Combinations of readings checked for one pipeline; past it the line is refused. As large as the readings one command
# over a loop list may have (_MAX_LOOP_READINGS), so such a command is not refused here instead.
_MAX_PIPE_READINGS = 256
_VAR_ASSIGN_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)\Z")
_VAR_REF_RE = re.compile(r"\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))")
_VAR_SOLE_REF_RE = re.compile(r"^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))\Z")
_DECLARERS = frozenset(("export", "declare", "typeset", "readonly", "local"))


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


# A loop-list word that is not a plain literal: a variable or substitution, a glob, a brace list, a group, a redirect.
_LOOP_NONLITERAL_RE = re.compile(r"[$`*?\[\]{}()<>|&;!\\]")


class _Vars:
    """Literal variables assigned earlier on the line. One variable holds the list of values it may have at this point
    (None = not known, written as it stands). A plain assignment that always runs replaces the list; one that may not
    run (after && or ||, inside ( ), { }, if, while, until, for or case; a function body is a { } group) adds a possible
    value, and every reading of a command that uses it is checked."""

    __slots__ = (
        "vars", "assignments", "expanded", "overflow", "has_multi", "parens", "braces", "blocks", "after_and_or", "cases",
        "loop_vars",
    )

    def __init__(self) -> None:
        self.vars: Dict[str, List[Optional[str]]] = {}
        self.assignments = 0
        self.expanded = 0
        self.overflow = False
        self.has_multi = False
        # The variables whose values come from the word list of a for/select loop (see _MAX_LOOP_ALTERNATIVES).
        self.loop_vars: Set[str] = set()
        # Where the line has got to: inside a ( ) group, a { } group or an if/while/for/case block, or right after && or ||.
        self.parens = 0
        self.braces = 0
        self.blocks = 0
        self.after_and_or = False
        self.cases = 0

    def copy(self) -> "_Vars":
        """A copy: a child shell starts from what the line had set so far, and what it assigns does not leak back."""
        c = _Vars()
        for name in self.__slots__:
            if name == "vars":
                c.vars = {k: list(v) for k, v in self.vars.items()}
            elif name == "loop_vars":
                c.loop_vars = set(self.loop_vars)
            else:
                setattr(c, name, getattr(self, name))
        return c

    def substitute(self, word: str, chosen: Optional[Dict[str, Optional[str]]] = None) -> str:
        if not self.vars or "$" not in word:
            return word

        def fill(m: "re.Match[str]") -> str:
            name = m.group(1) or m.group(2)
            alts = self.vars.get(name)
            if alts is None:
                return m.group(0)
            v = chosen[name] if chosen is not None and name in chosen else alts[0]
            if v is None:
                return m.group(0)
            self.expanded += len(v)
            if self.expanded <= _MAX_EXPANDED:
                return v
            # The reference stays as written, so what the command acts on is unknown: refuse rather than read it as a literal.
            self.overflow = True
            return m.group(0)

        return _VAR_REF_RE.sub(fill, word)

    def _readings(self, words: List[str]) -> List[List[str]]:
        """One word list for each combination of the values the variables of the command may hold."""
        names: List[str] = []
        if self.has_multi:
            seen = set()
            for w in words:
                if "$" not in w:
                    continue
                for m in _VAR_REF_RE.finditer(w):
                    n = m.group(1) or m.group(2)
                    alts = self.vars.get(n)
                    if alts is not None and len(alts) > 1 and n not in seen:
                        seen.add(n)
                        names.append(n)
        total = 1
        cap = _MAX_LOOP_READINGS if names and all(n in self.loop_vars for n in names) else _MAX_READINGS
        for n in names:
            total *= len(self.vars[n])
            if total > cap:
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

    @staticmethod
    def _loop_values(out: List[str]) -> Optional[Tuple[str, List[str]]]:
        """For `for X in a b c` (or select), the variable and the literal words of its list; None when the command is
        not a loop header or no word of the list is a literal. A word with $, a command substitution, a glob, a brace
        list or another expansion in it is left out: the variable then stays as written for it, as before."""
        i = 0
        while i < len(out) and out[i] in _BEFORE_ASSIGN:
            i += 1
        if i + 3 > len(out) or out[i] not in ("for", "select") or out[i + 2] != "in":
            return None
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*\Z", out[i + 1]):
            return None
        # Every word counts, harmless or not: past the number of values a loop variable may hold the rest does not
        # matter, _record refuses the line.
        seen: Dict[str, None] = {}
        for w in out[i + 3:]:
            if w and w not in seen and not _LOOP_NONLITERAL_RE.search(w):
                seen[w] = None
                if len(seen) > _MAX_LOOP_ALTERNATIVES:
                    break
        vals = list(seen)
        return (out[i + 1], vals) if vals else None

    def _record(self, name: str, values: List[str], conditional: bool, loop: bool = False) -> None:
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
        # A loop variable (and a later assignment that may not run, which adds to it) keeps the larger cap of a loop list;
        # a plain assignment that always runs replaces it with an ordinary value.
        from_loop = loop or (conditional and name in self.loop_vars)
        if from_loop:
            self.loop_vars.add(name)
        else:
            self.loop_vars.discard(name)
        if all(v is None for v in alts):
            self.vars.pop(name, None)
            self.loop_vars.discard(name)
            return
        if len(alts) > (_MAX_LOOP_ALTERNATIVES if from_loop else _MAX_ALTERNATIVES):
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
        loops: Dict[str, List[str]] = {}
        for k in range(len(outs)):
            outs[k] = _join_backticks(outs[k])
            pairs = self._assignments_of(outs[k])
            if pairs:
                lists.append(pairs)
            else:
                lv = self._loop_values(outs[k])
                if lv:
                    loops.setdefault(lv[0], []).extend(lv[1])
        if loops:
            # The loop variable holds each literal of its list inside the body: every reading of the body is checked.
            # (The variable may also keep an earlier value if the list is empty, so it is recorded as conditional.)
            self.assignments += len(loops)
            if self.assignments > _MAX_ASSIGNMENTS:
                self.overflow = True
                return outs
            for n, values in loops.items():
                self._record(n, values, True, True)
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
            self._record(n, values, conditional)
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


_QS_MAX_BODIES = 200  # the same limit as _MAX_TICK_READS (backtick bodies read after a changed folder)
_QS_MAX_TEXT = 256 * 1024  # the same limit as the text a variable substitution may add (_MAX_EXPANDED)
# The budget of the command line being checked: [bodies, characters] (set by check_command; None = a fresh one per reading).
_qs_budget: Optional[List[int]] = None


def _qs_take(n: int) -> bool:
    global _qs_budget
    if _qs_budget is None:
        _qs_budget = [0, 0]
    _qs_budget[0] += 1
    _qs_budget[1] += n
    return _qs_budget[0] <= _QS_MAX_BODIES and _qs_budget[1] <= _QS_MAX_TEXT
_QS_PRIOR_RE = re.compile(r"^(?:(?:export|declare|local|readonly|typeset)\s+)?[A-Za-z_][A-Za-z0-9_]*=|^cd(?:\s|\Z)")
_QS_HEREDOC_RE = re.compile(r"^[^\n]*?<<(-?)[ \t]*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\2[^\n]*\n")


def _qs_heredoc(text: str, at: int) -> Optional[Tuple[int, str]]:
    """A substitution whose text holds a here-document (git commit -m "$(cat <<'EOF' ... EOF)") has quotes the shell does
    not read as quotes. Returns (index of the closing parenthesis, the command line that opens the here-document), or None
    when it is not that shape. With an unquoted terminator word the here-document is itself filled in by the shell, so one
    that holds $( or a backtick is not read here."""
    m = _QS_HEREDOC_RE.match(text[at : at + 4096])
    if not m:
        return None
    tag = m.group(3)
    first = at + len(m.group(0))
    lines = text[first:].split("\n")
    off = first
    found = -1
    for k, ln in enumerate(lines):
        line = ln.lstrip("\t") if m.group(1) else ln
        if line == tag:
            found = k
            break
        off += len(ln) + 1
    if found < 0:
        return None
    content = text[first:off]
    if not m.group(2) and ("$(" in content or "`" in content):
        return None
    after = off + len(lines[found])
    close = re.match(r"\s*\)", text[after:])
    if not close:
        return None
    return after + len(close.group(0)) - 1, text[at : first - 1]


def _quoted_subst_bodies(text: str) -> Tuple[List[str], bool]:
    """Command substitutions written inside double quotes ("$(...)") run their text as commands, but the word scanner
    reads them as plain text. Returns (bodies, unread): `bodies` are the texts to check as commands of their own (the same
    decision applies to the whole line), each led by the assignments and cd commands that came before it on the line (a
    variable set earlier is filled in); `unread` is True when a substitution is not closed, is nested too deep, or the line
    has read more than _QS_MAX_BODIES bodies or _QS_MAX_TEXT characters of them (one budget for the whole command line,
    nested readings included): the line is then refused."""
    bodies: List[str] = []
    prior: List[str] = []
    quote = ""
    start = 0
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
        elif ch == "`" and prior:
            # A `...` body is already read by _analyze(); it is read again here only to carry the assignments that came before it.
            e = _subst_skip_tick(text, i + 1)
            if e >= 0:
                tb = "; ".join(prior) + "; " + re.sub(r"\\([`\\])", r"\1", text[i + 1 : e])
                if not _qs_take(len(tb)):
                    return bodies, True
                bodies.append(tb)
                i = e
        elif quote == "":
            if ch in ";\n&|":
                stmt = text[start:i].strip()
                if stmt and _QS_PRIOR_RE.match(stmt) and "$(" not in stmt and "`" not in stmt:
                    prior.append(stmt)
                start = i + 1
        elif ch == "$" and text[i + 1 : i + 2] == "(" and text[i + 2 : i + 3] != "(":
            end = _subst_skip_paren(text, i + 2, 0)
            body = text[i + 2 : end] if end >= 0 else ""
            if end < 0:
                h = _qs_heredoc(text, i + 2)
                if h is None:
                    return bodies, True
                end, body = h
            qb = "; ".join(prior) + "; " + body if prior else body
            if not _qs_take(len(qb)):
                return bodies, True
            bodies.append(qb)
            i = end
        i += 1
    return bodies, bool(quote) and bool(bodies)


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


def _unwrap_dir(args: List[str]) -> Tuple[List[str], List[str], bool, List[str], bool, List[str], List[str]]:
    """The words of a command after wrappers that only run it (sudo, env, VAR=x, nohup, nice, time ...) and shell
    keywords, with the words of the env -C / --chdir and sudo -D / --chdir options and whether more wrappers than can be
    followed were met (the line is then refused), the strings of env -S / --split-string, and whether the chain may not
    end on the program (see _skip_wrapper: the caller then also reads the later words)."""
    i = 0
    guard = 0
    chdir: List[str] = []
    splits: List[str] = []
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
            if _ASSIGN_RE.match(w) or w in _SHELL_KEYWORDS:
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
    return args[i:], chdir, overflow, splits, chain["unsure"], (args[first:] if first >= 0 else args), (args[split_end:] if split_end >= 0 else [])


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


def _resolve_dots(t: str) -> str:
    """Resolve "." and ".." lexically (no filesystem) for a path that starts at "/", a drive or a home word.
    A ".." above "/" or a drive root stays there; a ".." out of the home folder names its parent. Relative paths are left alone."""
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
            return "/home"
    return anchor + "/".join(out)


_TILDE_USER_RE = re.compile(r"^~([A-Za-z_][A-Za-z0-9_.-]*)(?=/|\Z)")


def _dangerous_path(word: str) -> str:
    """'root', 'home' or 'system' for a path this policy protects, else ''."""
    t = re.sub(r"/{2,}", "/", str(word).replace("\\", "/"))
    if not t:
        return ""
    # ~user is that user's home folder (~root is /root), as ~ is the home folder.
    tilde = _TILDE_USER_RE.match(t)
    if tilde:
        t = ("/root" if tilde.group(1) == "root" else "/home/" + tilde.group(1)) + t[tilde.end():]
    t = _resolve_dots(t)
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
    # The same Windows drive seen from WSL as /mnt/<letter> (the mount is case-insensitive, like the drive).
    if re.match(r"^/mnt/[A-Za-z]\Z", t):
        return "root"
    if re.match(r"^/mnt/[A-Za-z]/(?:windows|windows/system32|users|program files|program files \(x86\)|programdata)\Z", t, re.I):
        return "system"
    if re.match(r"^/mnt/[A-Za-z]/users/[^/*]+\Z", t, re.I):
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


# Redirect targets made by a command substitution, read whole.
# The word scanner ends a word at the first ( or ), so for > $(echo /dev)/sda it sees only the $. These helpers read the
# target on the raw text instead, to its end: $( ) with nesting, backticks, quotes and ${ } are honoured, and text after
# the closing parenthesis belongs to the same target. The target is unknown (the substitution decides it), so it is read
# as every device its text can name: each word of the substitution, with the literal text around it. A substitution
# that is not closed is read to the end of the line.
_SUBST_MAX_NEST = 8
_SUBST_MAX_CANDIDATES = 4096
_SUBST_WORD_STOP = frozenset(" \t\n\r;&|<>()")
_SUBST_STRIP_RE = re.compile(r"[`$(){}'\"\\;&|<>]")
_SUBST_PIECE_SPLIT_RE = re.compile(r"[:=?+%#,]+")
_SUBST_PIECE_CHARS_RE = re.compile(r"[:=?+%#,]")


def _subst_skip_paren(s: str, i: int, nest: int) -> int:
    """Index of the ) that closes a ( whose body starts at i, or -1 (not closed, or nested too deep to read)."""
    if nest > _SUBST_MAX_NEST:
        return -1
    depth = 1
    n = len(s)
    while i < n:
        c = s[i]
        if c == "\\":
            i += 2
            continue
        if c == "'":
            j = s.find("'", i + 1)
            if j < 0:
                return -1
            i = j + 1
            continue
        if c == '"':
            j = _subst_skip_double(s, i + 1, nest + 1)
            if j < 0:
                return -1
            i = j + 1
            continue
        if c == "`":
            j = _subst_skip_tick(s, i + 1)
            if j < 0:
                return -1
            i = j + 1
            continue
        if c == "$" and s[i + 1 : i + 2] == "{":
            j = _subst_skip_brace(s, i + 2, nest + 1)
            if j < 0:
                return -1
            i = j + 1
            continue
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _subst_skip_double(s: str, i: int, nest: int) -> int:
    """Index of the closing " of a double-quoted string whose body starts at i, or -1."""
    if nest > _SUBST_MAX_NEST:
        return -1
    n = len(s)
    while i < n:
        c = s[i]
        if c == "\\":
            i += 2
            continue
        if c == '"':
            return i
        if c == "`":
            j = _subst_skip_tick(s, i + 1)
        elif c == "$" and s[i + 1 : i + 2] == "(":
            j = _subst_skip_paren(s, i + 2, nest + 1)
        elif c == "$" and s[i + 1 : i + 2] == "{":
            j = _subst_skip_brace(s, i + 2, nest + 1)
        else:
            i += 1
            continue
        if j < 0:
            return -1
        i = j + 1
    return -1


def _subst_skip_tick(s: str, i: int) -> int:
    """Index of the closing backtick of a substitution whose body starts at i, or -1."""
    n = len(s)
    while i < n:
        if s[i] == "\\":
            i += 2
            continue
        if s[i] == "`":
            return i
        i += 1
    return -1


def _subst_skip_brace(s: str, i: int, nest: int) -> int:
    """Index of the } that closes a ${ whose body starts at i, or -1."""
    if nest > _SUBST_MAX_NEST:
        return -1
    n = len(s)
    while i < n:
        c = s[i]
        if c == "\\":
            i += 2
            continue
        if c == "}":
            return i
        if c == "'":
            j = s.find("'", i + 1)
        elif c == '"':
            j = _subst_skip_double(s, i + 1, nest + 1)
        elif c == "`":
            j = _subst_skip_tick(s, i + 1)
        elif c == "$" and s[i + 1 : i + 2] == "(":
            j = _subst_skip_paren(s, i + 2, nest + 1)
        elif c == "$" and s[i + 1 : i + 2] == "{":
            j = _subst_skip_brace(s, i + 2, nest + 1)
        else:
            i += 1
            continue
        if j < 0:
            return -1
        i = j + 1
    return -1


def _subst_read_word(s: str, i: int, nest: int) -> Tuple[int, List[Tuple[str, str]], bool]:
    """The word that starts at i: (end, parts, subst). Parts are ("lit", text) or ("sub", text of a substitution) in order.
    When a substitution is not closed, its text runs to the end of the line and the word ends there."""
    parts: List[Tuple[str, str]] = []
    lit: List[str] = []
    state = {"subst": False}
    n = len(s)

    def flush() -> None:
        if lit:
            parts.append(("lit", "".join(lit)))
            lit.clear()

    def add_sub(start: int, close: int) -> int:
        flush()
        state["subst"] = True
        parts.append(("sub", s[start:] if close < 0 else s[start:close]))
        return n if close < 0 else close + 1

    while i < n:
        c = s[i]
        if c in _SUBST_WORD_STOP:
            break
        if c == "\\":
            if i + 1 < n:
                lit.append(s[i + 1])
            i += 2
            continue
        if c == "'":
            j = s.find("'", i + 1)
            lit.append(s[i + 1 :] if j < 0 else s[i + 1 : j])
            i = n if j < 0 else j + 1
            continue
        if c == '"':
            i += 1
            while i < n and s[i] != '"':
                d = s[i]
                if d == "\\":
                    if i + 1 < n:
                        lit.append(s[i + 1])
                    i += 2
                elif d == "`":
                    i = add_sub(i + 1, _subst_skip_tick(s, i + 1))
                elif d == "$" and s[i + 1 : i + 2] == "(":
                    i = add_sub(i + 2, _subst_skip_paren(s, i + 2, nest + 1))
                elif d == "$" and s[i + 1 : i + 2] == "{":
                    i = add_sub(i + 2, _subst_skip_brace(s, i + 2, nest + 1))
                else:
                    lit.append(d)
                    i += 1
            i += 1
            continue
        if c == "`":
            i = add_sub(i + 1, _subst_skip_tick(s, i + 1))
        elif c == "$" and s[i + 1 : i + 2] == "(":
            i = add_sub(i + 2, _subst_skip_paren(s, i + 2, nest + 1))
        elif c == "$" and s[i + 1 : i + 2] == "{":
            i = add_sub(i + 2, _subst_skip_brace(s, i + 2, nest + 1))
        else:
            lit.append(c)
            i += 1
    flush()
    return min(i, n), parts, state["subst"]


def _subst_tokens(text: str) -> List[str]:
    """The words of a substitution's text. Each blank-separated word is taken with its quotes, $, parentheses, braces and
    operators removed (/dev)/sda is /dev/sda) and again split at them. A ${name:-default} also gives its parts as words of
    their own."""
    out: Dict[str, None] = {}

    def add(w: str) -> None:
        if not w:
            return
        out[w] = None
        if _SUBST_PIECE_CHARS_RE.search(w):
            for piece in _SUBST_PIECE_SPLIT_RE.split(w):
                t = piece.lstrip("-")
                if t:
                    out[t] = None

    for raw in text.split():
        add(_SUBST_STRIP_RE.sub("", raw))
        for w in _SUBST_STRIP_RE.sub(" ", raw).split():
            add(w)
    return list(out)


def _subst_candidates(parts: List[Tuple[str, str]]) -> Optional[List[str]]:
    """Every path a target made of these parts can name: each word of a substitution on its own, and with the literal text
    before and after it (the other substitutions count as empty). None when there are more than the cap."""
    lits = [text if kind == "lit" else "" for kind, text in parts]
    out = {"".join(lits)}
    for k, (kind, text) in enumerate(parts):
        if kind != "sub":
            continue
        pre = "".join(lits[:k])
        post = "".join(lits[k + 1 :])
        for t in _subst_tokens(text):
            out.add(t)
            out.add(pre + t + post)
            if len(out) > _SUBST_MAX_CANDIDATES:
                return None
    return list(out)


def _subst_redirect_hit(s: str, nest: int = 0) -> str:
    """'block' when a redirect target made by a substitution can name a block device, 'overflow' when the text is nested or
    large beyond what is read, else ''. Substitutions are scanned for redirects of their own."""
    if nest > _SUBST_MAX_NEST:
        return "block" if any(_is_block_device(t) for t in _subst_tokens(s)) else "overflow"
    n = len(s)
    i = 0
    while i < n:
        c = s[i]
        nxt = s[i + 1 : i + 2]
        if c == "\\":
            i += 2
            continue
        if c == "'":
            j = s.find("'", i + 1)
            if j < 0:
                break
            i = j + 1
            continue
        if c in "<>" and nxt == "(":
            # A process substitution runs its text as commands.
            j = _subst_skip_paren(s, i + 2, nest + 1)
            h = _subst_redirect_hit(s[i + 2 :] if j < 0 else s[i + 2 : j], nest + 1)
            if h:
                return h
            i = n if j < 0 else j + 1
            continue
        if c == '"' or c == "`" or (c == "$" and nxt in ("(", "{")):
            # A quoted string or a substitution outside a redirect target: the substitutions in it are scanned as commands.
            end, parts, _subst = _subst_read_word(s, i, nest)
            for kind, text in parts:
                if kind == "sub":
                    h = _subst_redirect_hit(text, nest + 1)
                    if h:
                        return h
            i = max(end, i + 1)
            continue
        if c == ">":
            j = i + 1
            if s[j : j + 1] in (">", "|"):
                j += 1
            if s[j : j + 1] == "&":
                j += 1
                if re.match(r"[0-9-]", s[j : j + 1]):
                    i = j
                    continue
            while s[j : j + 1] in (" ", "\t"):
                j += 1
            end, parts, subst = _subst_read_word(s, j, nest)
            if subst:
                for kind, text in parts:
                    if kind == "sub":
                        h = _subst_redirect_hit(text, nest + 1)
                        if h:
                            return h
                cands = _subst_candidates(parts)
                if cands is None:
                    return "overflow"
                if any(_is_block_device(t) for t in cands):
                    return "block"
                i = end
                continue
            i = max(j, i + 1)
            continue
        i += 1
    return ""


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


_PWD_WORD_RE = re.compile(r"^(?:\$PWD|\$\{PWD\}|~\+)(?=[\\/]|\Z)")
_OLDPWD_WORD_RE = re.compile(r"^(?:\$OLDPWD|\$\{OLDPWD\}|~-)(?=[\\/]|\Z)")
_WHOLE_FOLDER_RE = re.compile(r"^[\\/]*(?:\*|\.\*|\.)?[\\/]*\Z")


def _named_folder(cwd: Any, w: str) -> Optional[str]:
    """The working folder written by name ($PWD, ${PWD}, ~+) is the folder the line has reached, so it is read like "."; when
    that folder is not known the word stays as written (as "." does). The previous folder ($OLDPWD, ~-) is not tracked: the
    folder itself (or all of it) is read as the root, a path below it stays as written. None when the word is neither."""
    m = _PWD_WORD_RE.match(w)
    if m:
        return _from_cwd(cwd, "." + w[m.end():]) if cwd else None
    m = _OLDPWD_WORD_RE.match(w)
    if m:
        return "/" if _WHOLE_FOLDER_RE.match(w[m.end():]) else None
    return None


def _from_cwd(cwd: Any, word: str) -> str:
    """A word read from the folder cwd: relative words are joined to it, anchored words are kept. Only as many trailing
    segments of the folder as the word's ".." can reach (plus four) are written out: a protected folder is at most three
    segments deep, so the rest cannot change the answer."""
    named = _named_folder(cwd, word)
    if named is not None:
        return named
    if not cwd or not word or _ANCHORED_RE.match(word):
        return word
    if cwd is _CWD_LOST:
        return "/"
    ups = sum(1 for s in re.split(r"[\\/]", word) if s == "..")
    return _folder_text(cwd, ups + 4) + "/" + word


def _check_simple(words: List[str], depth: int, known: Any = None) -> Optional[str]:
    args, chdir, overflow, splits, unsure, chain_words, split_tail = _unwrap_dir(words)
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
        hit = _analyze("env " + text + " " + tail, depth + 1, known)
        if hit:
            return hit
    if not args:
        return None
    hit = _check_head(args, depth, known)
    if hit or not unsure:
        return hit
    # From the first wrapper on, so a word skipped as an option's value is read as a possible command as well.
    return _check_later_heads(chain_words, depth, known)


def _head_is_read(name: str) -> bool:
    """Whether the rules of _check_head read a command with this program name as its head."""
    return (name in _RM_HEADS or bool(_DISK_TOOLS.match(name)) or name in _SHELLS or name in _POWERSHELLS
            or name in ("su", "eval", "cmd", "find", "chmod", "chown", "chgrp", "dd") or bool(_interpreter_kind(name)))


def _check_later_heads(args: List[str], depth: int, known: Any) -> Optional[str]:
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
        hit = _check_head(args[j:], depth, known)
        if hit:
            return hit
    return None


def _check_head(args: List[str], depth: int, known: Any) -> Optional[str]:
    """The rules for one simple command whose head is args[0]."""
    head = _program_name(args[0])
    rest = args[1:]

    code: Optional[str] = None
    if head in _SHELLS or head == "su":
        k = next((j for j, w in enumerate(rest) if re.match(r"^-[A-Za-z]*c[A-Za-z]*\Z", w)), -1)
        if k >= 0 and k + 1 < len(rest):
            code = rest[k + 1]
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
    if code is not None and depth < _MAX_DEPTH:
        hit = _analyze(code, depth + 1, known)
        if hit:
            return hit

    # Code an interpreter runs from its command line: python -c, node -e, perl -e, ruby -e.
    kind = _interpreter_kind(head)
    if kind and any(_code_deletes_protected(c) for c in _interpreter_code(kind, rest)):
        return "rm_root_home"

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
        # The program each -exec, -execdir, -ok or -okdir runs is a command of its own (find . -exec sh -c '...' \;): read it
        # like one, with the assignments in front of find. -execdir and -okdir run it in the folder of each file.
        execs = 0
        j = 0
        while j < len(rest):
            action = rest[j]
            if not re.match(r"^-(?:exec|execdir|ok|okdir)\Z", action):
                j += 1
                continue
            e = j + 1
            while e < len(rest) and rest[e] != ";" and not (rest[e] == "+" and rest[e - 1] == "{}"):
                e += 1
            sub = rest[j + 1:e]
            j = e + 1
            if not sub or depth >= _MAX_DEPTH:
                continue
            execs += 1
            if execs > _LATER_HEADS_MAX:
                return _OVERFLOW
            hit = _check_simple(sub, depth + 1, None if action.endswith("dir") else known)
            if hit:
                return hit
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
        if any(w.startswith("of=") and _is_block_device(w[3:]) for w in rest):
            return "disk_overwrite"
    if _DISK_TOOLS.match(head) and any(_is_block_device(w) for w in rest):
        return "disk_overwrite"
    return None


def _is_rc_path(w: str) -> bool:
    t = str(w).replace("\\", "/")
    t = re.sub(r"^~/", "/", t)
    t = re.sub(r"^\$\{?home\}?/", "/", t, flags=re.I)
    return bool(_RC_UNIX_RE.search(t) or _RC_PS_RE.search(str(w)))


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


# PowerShell options that take the next word as their value.
_PWSH_VALUE_FLAG_RE = re.compile(
    r"^-(?:executionpolicy|ep|windowstyle|w|inputformat|in|outputformat|o|of|workingdirectory|wd|configurationname|config|settingsfile|custompipename|version|v|psconsolefile)\Z",
    re.I,
)
_PWSH_ENCODED_RE = re.compile(r"^e(?:c|n|nc|nco|ncod|ncode|ncoded|ncodedc\w*)?\Z")


def _pwsh_reads_stdin(rest: List[str]) -> bool:
    """A PowerShell that reads its program from stdin: no -Command, -File or -EncodedCommand with something else after it, no
    script operand; - (or -Command -, -File -) names stdin."""
    i = 0
    while i < len(rest):
        w = rest[i]
        if w == "-":
            return True
        if not w.startswith("-"):
            return False
        name = re.split(r"[:=]", w[1:])[0].lower()
        inline = bool(re.search(r"[:=]", w))
        if name and ("command".startswith(name) or "file".startswith(name) or _PWSH_ENCODED_RE.match(name)):
            return not inline and i + 1 < len(rest) and rest[i + 1] == "-" and not name.startswith("e")
        if not inline and _PWSH_VALUE_FLAG_RE.match(w):
            i += 1
        i += 1
    return True


def _pipe_args(a: List[str], unsure: bool) -> List[str]:
    """The words of a pipeline segment from its program on. When the wrapper chain may not end on the program (unsure) and
    its head is not a downloader, shell or interpreter, the first later word that is one starts it (curl URL | nice --adj 5 sh).
    A leading program that is not in the wrapper tables is read the same way as in _check_simple_words (fakeroot curl URL | sh,
    eval curl URL | sh), unless it only prints or looks at its words."""
    if len(a) < 2:
        return a
    lead = _program_name(a[0])
    unknown_lead = "{" not in a[0] and "}" not in a[0] and (
        lead == "eval" or (not _head_is_read(lead) and lead not in _TEXT_HEADS)
    )
    if not unsure and not unknown_lead:
        return a

    def is_prog(w: str) -> bool:
        n = _program_name(w)
        return n in _DOWNLOADERS or n in _SHELLS or n in _POWERSHELLS or bool(_interpreter_kind(n)) or n in ("tee", "dd")

    if is_prog(a[0]):
        return a
    j = next((i for i in range(1, len(a)) if is_prog(a[i])), -1)
    return a[j:] if j > 0 else a


def _check_pipeline(pipe: List[Tuple[List[str], Optional[str]]], known: Optional[str] = None) -> Optional[str]:
    heads = []
    for words, _sep in pipe:
        a, d, _ovf, _spl, unsure, _all, _tail = _unwrap_dir(_strip_redirects(words))
        a = _pipe_args(a, unsure)
        alts = _brace_alts(a[0]) if a else [""]
        names = [_program_name(x) for x in (alts if alts is not None else [str(a[0])])]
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
            if not overflow and any(n in _POWERSHELLS for n in names):
                if _pwsh_reads_stdin(args[1:]):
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
                    alts = _brace_alts(_from_cwd(heads[j][4], target))
                    if alts is None or any(_is_rc_path(t) for t in alts):
                        return "rc_download"
    for words, _sep in pipe:
        for t in _redirect_targets(words):
            if _is_block_device(t):
                return "disk_overwrite"
    return None


# Most backtick substitutions read from a changed folder in one command line; past it the line is refused.
_MAX_TICK_READS = 200


def _check_pipeline_readings(pipe: List[List[Tuple[List[str], Optional[str]]]], known: Any = None) -> Optional[str]:
    """A pipeline whose commands each have several readings is checked once for every combination."""
    total = 1
    for r in pipe:
        total *= len(r)
        if total > _MAX_PIPE_READINGS:
            return _OVERFLOW
    idx = [0] * len(pipe)
    for _ in range(total):
        hit = _check_pipeline([r[idx[i]] for i, r in enumerate(pipe)], known)
        if hit:
            return hit
        for i in range(len(idx) - 1, -1, -1):
            idx[i] += 1
            if idx[i] < len(pipe[i]):
                break
            idx[i] = 0
    return None


# The variables a child shell string starts with while it is read (X=~ sh -c 'rm -rf $X'): set only around the
# _check_simple call of a command that has assignments in front of it, and copied by the _check_segments of that string.
_ambient_vars: Optional["_Vars"] = None
_PREFIX_WRAPPERS = frozenset({"env", "sudo", "doas", "time", "nohup", "command", "exec", "builtin", "nice", "ionice", "stdbuf"})
_PREFIX_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_DQ_REF_RE = re.compile(r"\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))")


def _double_quoted_names(raw: str) -> Set[str]:
    """The names a double-quoted part of the command text refers to: the shell fills those in before the command starts, so an
    assignment placed in front of the command is not what they read."""
    names = set()
    q = ""
    i = 0
    while i < len(raw):
        ch = raw[i]
        if ch == "\\" and q != "'":
            i += 2
            continue
        if q == "'":
            if ch == "'":
                q = ""
        elif ch == '"':
            q = "" if q == '"' else '"'
        elif ch == "'" and q == "":
            q = "'"
        elif ch == "$" and q == '"':
            m = _DQ_REF_RE.match(raw[i : i + 80])
            if m:
                names.add(m.group(1) or m.group(2))
        i += 1
    return names


def _prefix_scope(var_scope: "_Vars", words: List[str], raw: str) -> Any:
    """The scope a child shell starts with when the command has assignments in front of it (X=~ sh -c '...', also through
    env, sudo, time, nohup): the line's variables plus those. None when there are none to add; _OVERFLOW when they pass the
    assignment limits (the line is refused)."""
    pairs: List[str] = []
    for w in words:
        if _PREFIX_ASSIGN_RE.match(w):
            pairs.append(w)
        elif w.startswith("-") or _program_name(w) in _PREFIX_WRAPPERS:
            continue
        else:
            break
    if not pairs:
        return None
    skip = _double_quoted_names(raw) if raw else set()
    use = [w for w in pairs if w[: w.index("=")] not in skip]
    if not use:
        return None
    scope = var_scope.copy()
    scope.apply(use, ";", 0)
    return _OVERFLOW if scope.overflow else scope


def _check_segments(
    segs: List[Tuple[List[str], Optional[str]]], depth: int, cwd0: Any = None
) -> Optional[str]:
    """cwd0 is the folder a cd or pushd earlier in the same command line moved to (None = unknown). A cd inside a pipeline or a background command runs in a subshell and does not count."""
    pipe: List[List[Tuple[List[str], Optional[str]]]] = []  # for each command of the pipeline, its readings
    known = cwd0  # the folder reached so far: a _Folder, _CWD_LOST, or None when unknown
    # A ( group runs in a subshell: a cd inside it does not move the folder of what follows the ). Each "(" saves the folder.
    groups: List[Any] = []
    raws = getattr(segs, "raws", None)
    opens = getattr(segs, "opens", None)
    ticks = 0
    global _ambient_vars
    dqs = getattr(segs, "dqs", None)
    var_scope = _ambient_vars.copy() if _ambient_vars is not None else _Vars()
    for idx, (words0, sep) in enumerate(segs):
        # Literal variables assigned earlier on the line are filled in (X=curl; $X url | sh). A variable an assignment may
        # not have changed (after &&, in an if, ...) holds each of its values, and every reading is checked.
        readings = var_scope.apply(words0, sep, opens[idx] if opens else 0)
        if var_scope.overflow:
            return _OVERFLOW
        if sep == "(" and len(groups) < _MAX_SEGMENTS:
            groups.append(known)
        for w1 in readings:
            # An assignment in front of the command is part of what a child shell it starts reads.
            pre = _prefix_scope(var_scope, w1, dqs[idx] if dqs and idx < len(dqs) else "")
            if isinstance(pre, str):  # _OVERFLOW
                return _OVERFLOW
            outer = _ambient_vars
            if pre is not None:
                _ambient_vars = pre
            try:
                hit = _check_simple(w1, depth, known)
            finally:
                _ambient_vars = outer
            if hit:
                return hit
        # A command substitution in backticks starts in the folder the line has reached, like $( ) and sh -c. While the folder
        # is still the one the line started in, the whole-line reading in _analyze() has already covered it.
        if raws and raws[idx] and known is not cwd0 and depth < _MAX_DEPTH:
            ticks += 1
            if ticks > _MAX_TICK_READS:
                return _OVERFLOW
            inner = _backtick_code(raws[idx])
            inner_hit = _analyze(inner, depth + 1, known) if inner else None
            if inner_hit:
                return inner_hit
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
            hit2 = _check_pipeline_readings(pipe, known)
            if hit2:
                return hit2
            pipe = []
        # A ( dropped after a pipe (curl URL | (sh)) opens a group of its own: save the folder so its ) pops that entry, not the enclosing one.
        if opens:
            for _ in range(opens[idx]):
                if len(groups) < _MAX_SEGMENTS:
                    groups.append(known)
        if sep == ")" and groups:
            known = groups.pop()
    return _check_pipeline_readings(pipe, known) if pipe else None


# The most process substitutions with a brace list that one line may hold; past it the line is refused, not read.
_MAX_PROC_SUBST_READS = 16
_MAX_PROC_SUBST_WORDS = 256
_PROC_SUBST_OVER: List[str] = []


def _flat_brace_words(words: List[str]) -> Optional[List[str]]:
    """The words the shell makes of the words of a command: every brace list put in place as separate words (empty ones
    dropped). None when no word holds a brace list; _PROC_SUBST_OVER when a list has too many alternatives or the result
    has too many words."""
    if not any("{" in w for w in words):
        return None
    flat: List[str] = []
    listed = False
    for w in words:
        alts = _brace_alts(w)
        if alts is None:
            return _PROC_SUBST_OVER
        if len(alts) != 1 or alts[0] != w:
            listed = True
        flat.extend(x for x in alts if x != "")
        if len(flat) > _MAX_PROC_SUBST_WORDS:
            return _PROC_SUBST_OVER
    return flat if listed else None


def _proc_subst_brace_hit(text: str) -> Optional[str]:
    """A script read from a process substitution is read after the shell expands its brace lists: sh <(c{u,}rl URL) and
    sh <({curl,-s,URL}) are sh <(curl crl URL) and sh <(curl -s URL). Each substitution body is put back as the words
    the shell makes of it and the line is read again by the two patterns that take a script from a substitution."""
    if "<(" not in text or "{" not in text:
        return None
    start = 0
    reads = 0
    while True:
        at = text.find("<(", start)
        if at < 0:
            return None
        start = at + 2
        depth = 1
        end = start
        while end < len(text) and depth > 0:
            if text[end] == "(":
                depth += 1
            elif text[end] == ")":
                depth -= 1
            end += 1
        body = text[start:end - 1] if depth == 0 else text[start:]
        if "{" not in body:
            continue
        reads += 1
        if reads > _MAX_PROC_SUBST_READS:
            return _OVERFLOW
        flat = _flat_brace_words(body.split())
        if flat is None:
            continue
        if flat is _PROC_SUBST_OVER:
            return _OVERFLOW
        read = text[:at] + "<(" + " ".join(flat) + (")" if depth == 0 else "") + text[end:]
        if _SOURCE_DOWNLOAD_RE.search(read) or _SHELL_STDIN_DOWNLOAD_RE.search(read):
            return "pipe_to_shell"


def _analyze(cmd: str, depth: int = 0, known: Any = None) -> Optional[str]:
    text = str(cmd)
    if len(text) > _MAX_CHARS:
        return _OVERFLOW
    bare = text if len(text) > _QUOTE_SCAN_MAX else _QUOTED_RE.sub("''", text)
    if _FORK_BOMB_RE.search(bare):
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
    brace_subst_hit = _proc_subst_brace_hit(text)
    if brace_subst_hit:
        return brace_subst_hit
    if _PS_DISK_RE.search(bare):
        return "disk_overwrite"
    # A redirect whose target is a command substitution is read whole (the word scanner ends a word at its first parenthesis).
    if ">" in text and ("$(" in text or "`" in text or "${" in text):
        subst_hit = _subst_redirect_hit(text)
        if subst_hit == "block":
            return "disk_overwrite"
        if subst_hit == "overflow":
            return _OVERFLOW
    # Past the nesting limit a backtick substitution is refused, not skipped: its commands would not be checked.
    if depth >= _MAX_DEPTH and "`" in text and _backtick_code(text):
        return _OVERFLOW
    segs, truncated = _segments_of(text)
    hit = _check_segments(segs, depth, known)
    if hit:
        return hit
    # A command substitution in backticks runs its text as commands (echo `rm -rf ~`); read them like a sh -c string.
    if depth < _MAX_DEPTH and "`" in text:
        inner = _backtick_code(text)
        inner_hit = _analyze(inner, depth + 1, known) if inner else None
        if inner_hit:
            return inner_hit
    # A command substitution inside double quotes runs its text as commands ("$(rm ...)"): each one is read like a command of its
    # own, and the same decision applies to the whole line. One that cannot be read (not closed, nested too deep, too many) is refused.
    if "$(" in text or "`" in text:
        q_bodies, q_unread = _quoted_subst_bodies(text)
        if q_unread or (q_bodies and depth >= _MAX_DEPTH):
            return _OVERFLOW
        for q_body in q_bodies:
            q_hit = _analyze(q_body, depth + 1, known)
            if q_hit:
                return q_hit
    # POSIX reading: an unquoted backslash escapes the next character and is removed (r\m, cu\rl, .bash\rc). The Windows
    # reading above keeps it as a path separator and runs first, so this one only adds blocks: any rule it hits counts.
    if "\\" in text:
        posix_hit = _check_segments(_segments_of(text, True)[0], depth, known)
        if posix_hit:
            return posix_hit
    # ANSI-C quoting: bash reads $'\x63url' as curl, and the locale form $"..." as "...". The words are decoded
    # the way bash does, then read again with every rule; as above, this reading only adds a block. A limit hit while
    # reading the decoded text (a long variable expansion before it, too many commands) is a refusal too: it is never
    # dropped, or the text inside the quotes would go unread.
    if "$'" in text or '$"' in text:
        ansi_segs, ansi_truncated = _segments_of(_decode_ansi_c(text), True)
        ansi_hit = _check_segments(ansi_segs, depth, known)
        if ansi_hit:
            return ansi_hit
        if ansi_truncated:
            return _OVERFLOW
    # Fail closed: never allow a line whose tail was not read.
    return _OVERFLOW if truncated else None


# Node and Python must read the same white space. JS \s and Python str.isspace differ beyond ASCII, so both fold this
# one set to a plain space before reading a line (the reading that blocks wins): the no-break, en, em, thin, ideographic
# and other Unicode spaces, the line and paragraph separators and NEL, the byte order mark, the Mongolian vowel
# separator, the information separators U+001C to U+001F and the carriage return.
_UNICODE_SPACES = dict.fromkeys(
    [0x0D, *range(0x1C, 0x20), 0x85, 0xA0, 0x1680, 0x180E, *range(0x2000, 0x200B), 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF], " "
)


def check_command(command: str) -> Assessment:
    """
    Check one shell command (Bash, sh, zsh or PowerShell text) against the destructive-command policy.
    Returns an Assessment: verdict 'block' with rule 'destructive:<name>' for one of the narrow shapes
    listed in this module's docstring, else 'allow'.
    """
    if isinstance(command, str):
        command = command.translate(_UNICODE_SPACES)
    global _qs_budget, _ambient_vars
    hit = None
    if isinstance(command, str):
        _qs_budget = [0, 0]
        try:
            hit = _analyze(command, 0)
        finally:
            _qs_budget = None
            _ambient_vars = None
    if not hit:
        return Assessment(verdict="allow", confidence=1.0, rule="none", reason=None, rules_version=COMMAND_RULES_VERSION)
    return Assessment(
        verdict="block",
        confidence=0.95,
        rule="destructive:" + hit,
        reason="Destructive command: " + (_REASONS.get(hit) or _OVERFLOW_REASON),
        rules_version=COMMAND_RULES_VERSION,
    )
