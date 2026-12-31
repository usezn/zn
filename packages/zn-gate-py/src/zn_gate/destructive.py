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
import sys
import threading
from typing import Any, Callable, Dict, FrozenSet, List, NamedTuple, Optional, Pattern, Set, Tuple

from .rules import Assessment
from .win_path import drop_streams_and_dots, normalize_win32_spelling

COMMAND_RULES_VERSION = "2026-12-22.7"

_REASONS = {
    "rm_root_home": "it deletes the home folder, the filesystem root or a system folder, recursively",
    "pipe_to_shell": "it downloads a script and runs it without anyone reading it first",
    "disk_overwrite": "it writes to or formats a disk device",
    "perm_root": "it changes permissions or owners across the whole filesystem or a system folder",
    "fork_bomb": "it is a fork bomb, which freezes the machine",
    "rc_download": "it writes downloaded content into a shell startup file or the SSH authorized_keys file, which run on every login or let a key log in",
    "encoded_command_undecodable": "it is a PowerShell encoded command that could not be decoded, so it is refused rather than guessed at",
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
_SHELLS = {"sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "rbash", "fish", "csh", "tcsh", "nu"}
_POWERSHELLS = {"pwsh", "pwsh-preview", "powershell"}
_DOWNLOADERS = {"curl", "wget", "wget2", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "aria2c", "fetch", "http", "https", "xh", "xhs",
                "lynx", "w3m", "links", "elinks", "axel", "lwp-request"}
_RM_HEADS = {"rm", "remove-item", "ri", "del", "erase", "rd", "rmdir"}
_CMD_HEADS = {"rd", "rmdir", "del", "erase"}
_DISK_TOOLS = re.compile(r"^(?:mkfs(?:\.[a-z0-9]+)?|mke2fs|mkswap|wipefs|shred|blkdiscard|losetup)$")
# Commands that change a disk only in some forms: read below by their options and sub-commands, not by the name alone.
_DISK_HEADS = {"tee", "cp", "ddrescue", "dcfldd", "dc3dd", "sgdisk", "fdisk", "cfdisk", "gdisk", "cgdisk", "sfdisk", "parted", "cryptsetup", "nvme", "diskutil"}
_PERM_HEADS = {"chmod", "chown", "chgrp", "setfacl", "chattr"}
# Options that only read or list (fdisk -l, sfdisk -d, gdisk -l, sgdisk -p): a command with one of them changes nothing.
_PART_READ_RE = {
    "gdisk": re.compile(r"^(?:-l|-V|-h|-\?|--version|--help)\Z", _A),
    "cgdisk": re.compile(r"^(?:-V|-h|--version|--help)\Z", _A),
    "cfdisk": re.compile(r"^(?:-V|-h|--version|--help)\Z", _A),
}
# fdisk and sfdisk are read-only only when every option is one of these exact listing options (no cluster, no attached value:
# fdisk -walways or -Lalways write): any other option, or none at all, can change the disk.
_PART_LIST_OPTS = {
    "fdisk": frozenset(("-l", "--list", "-s", "--getsize", "-V", "--version", "-h", "--help", "-x", "--list-details",)),
    "sfdisk": frozenset(("-l", "--list", "-s", "--show-size", "-d", "--dump", "-J", "--json", "-V", "--version", "-F", "--list-free", "-h", "--help", "--verify", "--list-types", "--show-geometry",)),
}


# Folders whose files are the system: a partition table backup is not written into them.
_SYSTEM_FILE_DIRS = ("/bin", "/boot", "/dev", "/etc", "/lib", "/lib32", "/lib64", "/proc", "/sbin", "/sys", "/usr", "/System", "/Library")


def _sgdisk_backup_hit(rest: List[str]) -> bool:
    """sgdisk -b FILE, -bFILE, --backup=FILE and --backup FILE write the partition table to FILE: a device or a system path as FILE is overwritten."""
    for i, w in enumerate(rest):
        target: Optional[str] = None
        if w in ("-b", "--backup"):
            if i + 1 >= len(rest):
                return True
            target = rest[i + 1]
        elif w.startswith("--backup="):
            target = w[9:]
        elif re.match(r"^-b.", w):
            target = w[2:]
        if target is None:
            continue
        t = target.replace("\\", "/")
        if _is_block_device(t) or _dangerous_path_at(t, 0) or any(t == d or t.startswith(d + "/") for d in _SYSTEM_FILE_DIRS):
            return True
    return False


def _part_list_only(head: str, rest: List[str]) -> bool:
    opts = [w for w in rest if w.startswith("-") and w != "-"]
    return bool(opts) and all(w in _PART_LIST_OPTS[head] for w in opts)


# sgdisk changes the disk with any option that is not one of these (print, info, verify, backup to a file, list types ...).
_SGDISK_READ_RE = re.compile(r"^(?:-(?:[bOpvEFfLVh]|i\d*)|--(?:print|print-mbr|info|verify|backup|end-of-largest|first-in-largest|first-aligned-in-largest|list-types|version|help)(?:=.*)?)\Z", _A)
_PARTED_WRITE = {"mklabel", "mktable", "mkpart", "mkpartfs", "rm", "resizepart", "resize", "mkfs", "set", "name", "toggle", "move", "rescue", "disk_set", "disk_toggle", "cp"}
_CRYPT_WRITE = {"luksformat", "erase", "lukserase", "lukskillslot", "luksremovekey", "luksheaderrestore", "reencrypt", "format"}
_NVME_WRITE = {"format", "sanitize", "delete-ns", "write-zeroes", "write-uncor", "dsm"}
_DISKUTIL_WRITE = {"erasedisk", "erasevolume", "zerodisk", "randomdisk", "secureerase", "partitiondisk", "repartitiondisk", "reformat", "mergepartitions", "splitpartition", "resizevolume", "deletecontainer", "deletevolume"}
_ICACLS_MUTATE_RE = re.compile(r"^/(?:grant(?::r)?|deny|setowner|reset|remove(?::[gd])?|inheritance:[a-z]|restore)\Z", _AI)
_ICACLS_BROAD_RE = re.compile(r"^(?:everyone|users|authenticated users|\*s-1-1-0|\*s-1-5-32-545|builtin\\users):", _AI)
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
    r"^/dev/(?:sd[a-z]+\d*|hd[a-z]+\d*|vd[a-z]+\d*|xvd[a-z]+\d*|nvme\d+(?:n\d+(?:p\d+)?)?|mmcblk\d+(?:p\d+)?|disk\d+(?:s\d+)?|rdisk\d+(?:s\d+)?|md\d+|dm-\d+|mapper/[A-Za-z0-9._-]+"
    r"|disk/by-(?:id|uuid|label|path|partuuid|partlabel|diskseq)/(?!\.+\Z)[A-Za-z0-9._:+@=-]+)\Z",
    _A,
)


_RC_UNIX_RE = re.compile(
    r"/\.(?:bashrc|bash_profile|bash_login|bash_logout|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|zlogout|kshrc|mkshrc|cshrc|tcshrc|login|logout|xprofile|xinitrc|xsession|xsessionrc|inputrc)\Z"
    r"|/\.ssh/authorized_keys2?\Z|/fish/config\.fish\Z|/fish/conf\.d/[^/]+\.fish\Z|/autostart/[^/]+\.desktop\Z|/environment\.d/[^/]+\.conf\Z"
    r"|^/etc/(?:zshenv|zprofile|csh\.cshrc|csh\.login|bash\.bash_logout|zsh/zshenv|zsh/zprofile|zsh/zlogin)\Z"
    r"|^/etc/(?:profile|bash\.bashrc|zshrc|zsh/zshrc|environment)\Z|^/etc/profile\.d/",
    _A,
)
_RC_PS_RE = re.compile(r"^\$profile(?:\.\w+)?\Z|(?:^|[\\/])(?:microsoft\.[a-z0-9.]+_)?profile\.ps1\Z", _AI)

_QUOTED_RE = re.compile(r"'[^']*'|\"(?:[^\"\\]|\\.)*\"")
_FORK_BOMB_RE = re.compile(r"(?<![\w:])([A-Za-z_:][\w:]*)\s*\(\s*\)\s*\{\s*\1\s*\|\s*\1\s*&\s*\}\s*;?\s*\1(?!\w)", _A)
# The downloader inside the substitution may be written \curl, env curl, command -p curl or /usr/bin/curl, and the shell
# /bin/sh or env sh. Every quantifier below is over a class that cannot also match the separator after it, so the scan is linear.
_SUBST_WRAPPER = r"(?:env|command|exec|nohup)\s+"
_SUBST_OPTION = r"(?:-\S*|\w+=\S*)\s+"
_SUBST_NAME = r"\\?(?:[\w.~-]*/)*(?:(?:c\\?u\\?r\\?l|w\\?g\\?e\\?t)\b|(?:xhs?|https?)(?=\s))"
_SUBST_DL = "(?:" + _SUBST_WRAPPER + "(?:" + _SUBST_OPTION + ")*)?" + _SUBST_NAME
_SUBST_SHELL = r"(?:[\w.~-]*/)*(?:(?:ba|z|da|k)?sh|fish|t?csh)"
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
# A PowerShell download piped to iex: iwr URL | iex, (New-Object Net.WebClient).DownloadString(URL) | iex. See _ps_download_to_iex.
_PS_DL_START_RE = re.compile(
    r"\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b|\bdownloadstring\(",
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
_PS_WRITERS = frozenset(("add-content", "set-content", "out-file", "ac", "sc"))
# The stage that runs the download: iex right after the pipe (| iex) or in a later stage (| % { iex $_ }, | Out-String | iex).
# The iex must start a command (after a pipe, brace, parenthesis or &), so a word such as `grep iex` does not count.
_PS_IEX_STAGE_RE = re.compile(r"[|{(&]\s*(?:&\s*)?(?:iex|invoke-expression)\b", _AI)
# A PowerShell download in the same command as the Add-Content / Set-Content / Out-File that writes it.
_PS_DL_WORD_RE = re.compile(
    r"(?:^|[\s(|;{])(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b|\bdownloadstring\s*\(|\bnew-object\s+(?:system\.)?net\.webclient\b",
    _AI,
)
_PS_WRITER_RE = re.compile(r"(?:^|[\s|;(&{])(?:add-content|set-content|out-file|ac|sc|tee-object)\b", _AI)
_PS_PROFILE_RE = re.compile(r"\$profile(?:\.\w+)?(?![\w.])|(?:^|[\s\\/\"'])(?:microsoft\.[a-z0-9.]+_)?profile\.ps1\b", _AI)
# A download in a command substitution or process substitution: echo "$(curl URL)", echo `wget -qO- URL`, cat <(curl URL).
# The same as a search for an opener, \s* and _SUBST_DL, in linear time: a regular expression reads the options after a
# wrapper again from every opener, so here each position in such a run of options is read once for the whole text.
_SUBST_OPEN_RE = re.compile(r"\$\(|`|<\(")
_SUBST_SPACE_RE = re.compile(r"\s*", _A)
_SUBST_WRAPPER_RE = re.compile(_SUBST_WRAPPER, _A)
_SUBST_OPTION_RE = re.compile(_SUBST_OPTION, _A)
_SUBST_NAME_RE = re.compile(_SUBST_NAME, _A)


def _download_subst(text: str) -> bool:
    read: Set[int] = set()
    for opener in _SUBST_OPEN_RE.finditer(text):
        at = _SUBST_SPACE_RE.match(text, opener.end()).end()  # type: ignore[union-attr]
        if _SUBST_NAME_RE.match(text, at):
            return True
        wrapper = _SUBST_WRAPPER_RE.match(text, at)
        if not wrapper:
            continue
        at = wrapper.end()
        while at not in read:
            read.add(at)
            if _SUBST_NAME_RE.match(text, at):
                return True
            option = _SUBST_OPTION_RE.match(text, at)
            if not option:
                break
            at = option.end()
    return False


# A shell that reads its program from stdin and nothing else: | sh, | sudo bash -s, | env zsh.
_PIPE_TO_STDIN_SHELL_RE = re.compile(
    r"\|&?\s*(?:(?:sudo|doas|env|nohup|exec|command)\s+(?:-\S+\s+)*)*(?:[\w.~-]*/)*(?:(?:ba|z|da|k|a|mk|rb)?sh|fish|t?csh|nu)(?:\s+-s)?\s*(?:\Z|[;&|)])", _A
)
# A here-document with an unquoted delimiter whose first line is a download substitution: sh <<EOF, then $(curl URL).
_SHELL_HEREDOC_DOWNLOAD_RE = re.compile(
    r"(?:^|[\s;&|(])" + _SUBST_SHELL + r"\s+(?:-\S*\s+)*<<-?\s*[A-Za-z_]\w*[ \t]*\r?\n\s*(?:\$\(|`)\s*" + _SUBST_DL, _A
)
_RC_REDIRECT_RE = re.compile(r">>?\|?\s*[\"']?([^\s\"';&|()<>]+)")
_RC_TEE_RE = re.compile(r"\btee\s+(?:-\S+\s+)*[\"']?([^\s\"';&|()<>]+)")
# ${IFS}, $IFS, ${IFS:0:1}, ${IFS%?}: the shell's own word separator, written as a variable.
_IFS_REF_RE = re.compile(r"\$\{IFS(?:[:%#/^,][^}\n]{0,32})?\}|\$IFS(?![A-Za-z0-9_])")

# Code an interpreter runs from its command line (python -c, node -e, perl -e, ruby -e) and a download piped into one.
# The option patterns are linear: an option word that may say "no program from stdin" has at most 32 letters on
# each side of its key letter. A longer word is not taken as such an option, so a pipe into it stays blocked.
# A name may carry any version suffix (python4, pypy2, python3.11.2, node22.1.0, nodejs18, perl5.36.0, ruby3.2.2).
_INTERPRETER_RE = re.compile(r"^(?:py|python|pypy|node|nodejs|perl|ruby)(?:\d+(?:\.\d+){0,5})?\Z", _A)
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
_OI_LITERAL_RE = re.compile(r"""^[rRbBuUfF]{0,2}(['"`])((?:[^'"`\\\r\n]|\\.)*)\1""", _A)
# A literal that is still open where the text read ends (no closing quote, quote or line break before it).
_OI_OPEN_LITERAL_RE = re.compile(r"""^[rRbBuUfF]{0,2}['"`](?:[^'"`\\\r\n]|\\.)*\\?\Z""", _A)
# How much code after a delete call is read; a path literal still open past it is refused.
_OI_WINDOW = 8192
# A later keyword argument that names the path: rmtree(ignore_errors=True, path='/etc'). Looked for up to the first ), ; or
# line break and within this many characters.
_OI_KWARG_RE = re.compile(r",\s?(?:path|dirname|dir)\s?=(?!=)", _A)
_OI_KWARG_END_RE = re.compile(r"[);\n]")
_OI_KWARG_SPAN = 512
_OI_WS_RE = re.compile(r"\s+")
_OI_ENV_HOME_RE = re.compile(r"""\$ENV\{['"]?HOME['"]?\}|\$\{?HOME\}?|%USERPROFILE%""", _AI)

_ANSI_C_RE = re.compile(r"\$'((?:[^'\\]|\\[\s\S])*)'")
_ANSI_C_ESC_RE = re.compile(r"\\(x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8}|[0-7]{1,3}|c[\s\S]|[\s\S])")
_ANSI_C_SIMPLE = {
    "a": "\x07", "b": "\b", "e": "\x1b", "E": "\x1b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v",
    "\\": "\\", "'": "'", '"': '"', "?": "?",
}

_ESCAPABLE = set("\\\"'`$ \t;&|()<>\n#*?[]{}~")
_DQ_ESCAPABLE = set('"\\$`\n')


_GLOB_CHARS_RE = re.compile(r"[*?\[]")


_GLOBSTAR_SRC = "(?:[^/]*/)*"


def _glob_regex(pattern: str) -> "Optional[Pattern[str]]":
    """A shell glob as a regular expression (* and ? stay inside one path segment, [..] is a class), or None when it is too long
    or cannot be turned into one. Callers do not read None as "no match": they use _glob_tester, which falls back to a looser test."""
    if len(pattern) > 200:
        return None
    src: List[str] = []
    i = 0
    n = len(pattern)
    while i < n:
        c = pattern[i]
        if c == "*":
            # A bare ** component is a globstar: it stands for zero or more folders, so /**/etc can be /etc and /usr/** can be /usr.
            k = i
            while k < n and pattern[k] == "*":
                k += 1
            if k - i >= 2 and (i == 0 or pattern[i - 1] == "/") and k < n and pattern[k] == "/":
                if not (src and src[-1] == _GLOBSTAR_SRC):
                    src.append(_GLOBSTAR_SRC)
                i = k + 1
                continue
            if k - i >= 2 and i > 0 and pattern[i - 1] == "/" and k == n:
                if src and src[-1] == "/":
                    src[-1] = "(?:/.*)?"
                else:
                    src.append(".*")
                break
        if c == "*":
            if not (src and src[-1] == "[^/]*"):
                src.append("[^/]*")
        elif c == "?":
            src.append("[^/]")
        elif c == "[":
            j = i + 1
            if j < n and pattern[j] in "!^":
                j += 1
            if j < n and pattern[j] == "]":
                j += 1
            while j < n and pattern[j] != "]":
                j += 1
            if j >= n:
                src.append(re.escape("["))
                i += 1
                continue
            body = pattern[i + 1:j].replace("\\", "\\\\").replace("[", "\\[")
            if body[:1] == "!":
                body = "^" + body[1:]
            src.append("[" + body + "]")
            i = j
        else:
            src.append(re.escape(c))
        i += 1
    try:
        return re.compile("^" + "".join(src) + r"\Z")
    except (re.error, RecursionError):
        return None


def _glob_shape(pattern: str) -> "Tuple[int, int]":
    """The slashes a glob can name, and how many of its path components are a bare ** (with globstar such a component
    stands for zero or more folders, so it can also take away slashes). A bracket class never matches a slash (nor does *
    or ?), so only the slashes outside classes count. An unclosed [ is a literal, as in _glob_regex."""
    # Linear: a class that closes is jumped over, and once no ] is left after a [ no later [ can close either, so the
    # position of the last ] decides that without scanning (a word of many unclosed [ costs time in proportion to its length).
    last_close = pattern.rfind("]")
    slashes = 0
    globstars = 0
    stars = 0  # length of the run of * that fills the component so far; -1 once anything else is in it
    i = 0
    while i < len(pattern):
        c = pattern[i]
        if c == "[":
            j = i + 1
            if j < len(pattern) and pattern[j] in "!^":
                j += 1
            if j < len(pattern) and pattern[j] == "]":
                j += 1
            stars = -1
            if j <= last_close:
                i = pattern.find("]", j) + 1
                continue
        elif c == "/":
            slashes += 1
            if stars >= 2:
                globstars += 1
            stars = 0
        elif c == "*":
            if stars >= 0:
                stars += 1
        else:
            stars = -1
        i += 1
    if stars >= 2:
        globstars += 1
    return slashes, globstars


def _glob_tester(pattern: str) -> "Callable[[str], bool]":
    """A test for "the glob could name this text". When the glob has no regular expression (too long, or odd), it fails closed:
    the text only has to start with the literal part before the first glob character and end with the literal part after
    the last one, and have as many slashes (a glob character never stands for a slash). A bare ** component may stand for
    zero or more folders (globstar), so when the glob has some the text only needs at least the slashes of the glob without
    them: with k of them a glob of k ** components and etc can name /etc. A removed component can also make the literal
    start and end overlap (the slash before etc is both), so the length check only applies without them.
    That answers yes wherever the shell could expand the glob to the
    text, and sometimes where it could not, never the other way."""
    rx = _glob_regex(pattern)
    if rx is not None:
        return lambda s: rx.match(s) is not None
    m = _GLOB_CHARS_RE.search(pattern)
    if m is None:
        return lambda s: s == pattern
    k = m.start()
    e = len(pattern)
    while e > k + 1 and pattern[e - 1] not in "*?[]":
        e -= 1
    head = pattern[:k]
    tail = pattern[e:]
    slashes, globstars = _glob_shape(pattern)
    least = slashes - globstars
    def count_ok(n: int) -> bool:
        return n >= least if globstars else n == slashes
    room = 0 if globstars else len(head) + len(tail)
    return lambda s: len(s) >= room and s.startswith(head) and s.endswith(tail) and count_ok(s.count("/"))


def _glob_could_match(pattern: str, samples: List[str]) -> bool:
    """True when the glob could name one of `samples` (the shell expands it to every match, so any of them may be hit)."""
    if not _GLOB_CHARS_RE.search(pattern):
        return False
    test = _glob_tester(pattern)
    return any(test(s) for s in samples)


_BLOCK_SAMPLES = ["/dev/" + n for n in (
    "sda", "sdb", "sdz", "sda1", "hda", "hda1", "vda", "vda1", "xvda", "xvda1", "nvme0n1", "nvme0n1p1", "mmcblk0",
    "mmcblk0p1", "disk0", "disk0s1", "rdisk0", "md0", "dm-0", "mapper/root", "nvme0", "disk/by-id/ata-X", "disk/by-uuid/0000-0000",
    "disk/by-label/X", "disk/by-path/pci-0000:00:1f.2-ata-1", "disk/by-partuuid/0000", "disk/by-partlabel/X", "disk/by-diskseq/1")]
_SYSTEM_SAMPLES = sorted(_SYSTEM_DIRS)


def _is_block_device(w: str) -> bool:
    """A block device, or a glob that can match one (/dev/sd?, /dev/sd[ab], /dev/nvme*)."""
    # Repeated slashes and "." / ".." segments name the same device (/dev/./sda, //dev/sda, /dev/../dev/sda).
    if w.startswith("/"):
        w = _resolve_dots(re.sub(r"/{2,}", "/", w))
    return bool(_BLOCK_DEVICE_RE.match(w)) or (w.startswith("/dev/") and _glob_could_match(w, _BLOCK_SAMPLES))


def _fold_ifs(text: str) -> str:
    """The text with ${IFS}, $IFS and ${IFS:0:1} read as the space they stand for (a command whose words are joined by ${IFS})."""
    return _IFS_REF_RE.sub(" ", str(text))


# cmd.exe is in play: the platform is Windows, or the line itself runs cmd or a batch file. A caret is an escape only
# there; in a POSIX shell r^d is a different program, so it is not read as rd. The platform can be set for a check (tests).
_PLATFORM: Optional[str] = None
_WORD_SPLIT_RE = re.compile(r"""[\s;&|()"'`]+""")


def _runs_cmd(text: str) -> bool:
    """Whether a word of the line is cmd, cmd.exe or a .bat/.cmd file (any folder before it). Checked word by word with
    string operations, so a very long path-like word costs time in proportion to its length."""
    for word in _WORD_SPLIT_RE.split(text):
        base = word[max(word.rfind("/"), word.rfind("\\")) + 1:].lower()
        if base in ("cmd", "cmd.exe") or base.endswith((".bat", ".cmd")):
            return True
    return False


def _cmd_carets_apply(text: str) -> bool:
    return (_PLATFORM or sys.platform) == "win32" or _runs_cmd(text)


def _folded_readings(text: str) -> List[str]:
    """Other readings of a command line that are checked as well as the line itself (they only add blocks)."""
    out: List[str] = []
    if "IFS" in text:
        f = _fold_ifs(text)
        if f != text:
            out.append(f)
    # cmd.exe's escape character: a caret before a letter is dropped (r^d runs rd). Read with each caret removed.
    if "^" in text and _cmd_carets_apply(text):
        f = re.sub(r"\^([^\r\n])", r"\1", text)
        if f != text:
            out.append(f)
    return out


def _program_name(text: str) -> str:
    name = re.sub(r"^\\+", "", str(text))
    name = re.split(r"[\\/]", name)[-1].lower()
    return re.sub(r"\.exe\Z", "", name)


# The names a program word that is a glob in its last segment (cu?l, s[h], ba*) could stand for: the downloaders, shells and
# interpreters these rules read, checked by name only. The disk is never read, so the answer does not depend on what is
# installed. DECISION: a glob in command position that could be a download or a shell next to a pipe-to-shell or startup-file
# download shape is read as that program (fails closed: ask), instead of being expanded against the file system.
_GLOB_PROGRAM_NAMES = sorted(set(_DOWNLOADERS) | set(_SHELLS) | {"python", "python3", "node", "nodejs", "perl", "ruby", "py"})


def _glob_program_names(word: str) -> List[str]:
    last = re.split(r"[\\/]", str(word))[-1]
    if not _GLOB_CHARS_RE.search(last):
        return []
    rx = _glob_regex(last.lower())
    return [] if rx is None else [n for n in _GLOB_PROGRAM_NAMES if rx.match(n)]


# A $( ) that is the whole program word of a command ($(echo curl) -fsSL URL | sh, curl URL | $(echo sh)) is replaced by one
# placeholder word, and the line is read again (see _analyze_text): the scanner reads $( as a group, so the command that
# follows would otherwise have no program. The program is then unknown, so it is read as any program.
_SUBST_PROGRAM = "zn-subst-program"


def _substitution_program(word: str, rest: List[str]) -> bool:
    w = str(word)
    if w == _SUBST_PROGRAM:
        return True
    # A word that opens a backtick substitution (`echo curl` or `date`): it closes in this word or in a later word of the command.
    # A lone backtick before a letter is PowerShell's escape (`ConvertFrom-Json), not a substitution.
    return w.startswith("`") and ((len(w) > 1 and w.endswith("`")) or any("`" in str(x) for x in rest))


# All the substitutions of a line together are read for at most four times its length (a run of unclosed $( would read to the
# end of the line from each one); a line past that is refused.


def _paren_end(text: str, start: int, budget: List[int]) -> int:
    """The index of the ) that closes a $( opened just before `start`, counting parentheses outside quotes; -1 when
    unbalanced."""
    depth = 1
    quote = ""
    i = start
    n = len(text)
    stop = n
    while i < stop:
        budget[0] += 1
        c = text[i]
        if quote:
            if c == quote:
                quote = ""
            elif c == "\\" and quote == '"':
                i += 1
        elif c in "'\"":
            quote = c
        elif c == "\\":
            i += 1
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _fold_command_subst(text: str) -> "Optional[str]":
    budget = [0]
    out: List[str] = []
    last = 0
    idx = text.find("$(")
    while idx >= 0:
        j = idx - 1
        while j >= 0 and text[j] in " \t":
            j -= 1
        end = -1
        if j < 0 or text[j] in ";|&\n({":
            end = _paren_end(text, idx + 2, budget)
            if budget[0] > 4 * len(text) + 1024:
                return None  # too long to read: the caller refuses the line
            if end >= 0 and end + 1 < len(text) and not re.match(r"[\s;|&)]", text[end + 1]):
                end = -1
        if end >= 0:
            out.append(text[last:idx])
            out.append(_SUBST_PROGRAM)
            last = end + 1
            idx = text.find("$(", last)
        else:
            idx = text.find("$(", idx + 2)
    return text if last == 0 else "".join(out) + text[last:]


# ONE normalisation for the program name that starts a command or process substitution ($(...), <(...), `...`): quotes
# ('curl', c"u"rl), ANSI-C quoting ($'curl'), backslashes and line continuations (cu\<newline>rl) are removed, and a glob
# that could name a downloader (/usr/bin/cu?l) becomes that downloader. The patterns for a shell that reads a substitution
# then see the plain name. One pass: a word is read for at most _SUBST_WORD_MAX characters and the scan resumes after it,
# so the cost stays linear in the text.
_SUBST_START_RE = re.compile(r"\$\(|<\(|`")
_SUBST_WORD_MAX = 256
_SUBST_DL_GLOB_NAMES = ["curl", "wget", "xh", "xhs", "http", "https"]
_SUBST_WORD_END = " \t\n\r);|&<>`"


def _subst_word(text: str, start: int) -> "Optional[Tuple[int, str, bool]]":
    i = start
    value: List[str] = []
    glob = False
    lim = min(len(text), start + _SUBST_WORD_MAX)
    while i < lim:
        c = text[i]
        if c in _SUBST_WORD_END:
            break
        if c == "$":
            if text[i + 1:i + 2] != "'":
                return None  # $( ) or a variable: the program is not a plain word
            k = i + 2
            while k < len(text) and text[k] != "'":
                k += 2 if text[k] == "\\" else 1
            if k >= lim:
                return None
            dec = _decode_ansi_c(text[i:k + 1])
            value.append(dec[1:-1].replace("'\\''", "'"))
            i = k + 1
        elif c in "'\"":
            j = text.find(c, i + 1)
            if j < 0 or j >= lim:
                return None
            body = text[i + 1:j]
            if c == '"' and re.search(r"[$`\\]", body):
                return None
            value.append(body)
            i = j + 1
        elif c == "\\":
            if i + 1 >= len(text):
                return None
            if text[i + 1] != "\n":
                value.append(text[i + 1])
            i += 2
        else:
            if c in "*?[":
                glob = True
            value.append(c)
            i += 1
    if i >= lim and i < len(text) and not re.match(r"[\s);|&<>`]", text[i]):
        return None
    return i, "".join(value), glob


def _fold_subst_program(text: str) -> str:
    out: List[str] = []
    last = 0
    pos = 0
    while True:
        m = _SUBST_START_RE.search(text, pos)
        if m is None:
            break
        i = m.end()
        while i < len(text) and text[i] in " \t":
            i += 1
        w = _subst_word(text, i)
        pos = m.end()
        if w is None or w[0] == i:
            continue
        end, v, glob = w
        if glob:
            slash = v.rfind("/")
            rx = _glob_regex(v[slash + 1:].lower())
            hit = None if rx is None else next((n for n in _SUBST_DL_GLOB_NAMES if rx.match(n)), None)
            if hit is None:
                continue
            v = v[:slash + 1] + hit
        if v == text[i:end] or v == "":
            continue
        out.append(text[last:i])
        out.append(v)
        last = end
        pos = end
    return text if last == 0 else "".join(out) + text[last:]


def _subst_download_runs(text: str, bare: str) -> bool:
    """Whether a shell reads a download from a substitution, in the text as written or with the substitution's program name normalised."""
    if (
        _SHELL_RUNS_DOWNLOAD_RE.search(text)
        or _SOURCE_DOWNLOAD_RE.search(bare)
        or _SHELL_STDIN_DOWNLOAD_RE.search(text)
        or _SHELL_HEREDOC_DOWNLOAD_RE.search(text)
    ):
        return True
    if "$(" not in text and "<(" not in text and "`" not in text:
        return False
    f = _fold_subst_program(text)
    if f == text:
        return False
    fb = f if len(f) > _QUOTE_SCAN_MAX else _QUOTED_RE.sub("''", f)
    return bool(
        _SHELL_RUNS_DOWNLOAD_RE.search(f)
        or _SOURCE_DOWNLOAD_RE.search(fb)
        or _SHELL_STDIN_DOWNLOAD_RE.search(f)
        or _SHELL_HEREDOC_DOWNLOAD_RE.search(f)
    )


def _scan_first(
    s: str, posix: bool = False, dollars: Optional[List[Optional[List[int]]]] = None
) -> Tuple[int, List[str], Optional[str]]:
    """The first simple command of s, like scanFirstCommand in lib/hooks/policy.js (backslash read as a Windows path separator).
    When dollars is given, one entry is added per word: the offsets in the word of each unquoted, unescaped $ (None if none)."""
    words: List[str] = []
    cur: Optional[List[str]] = None
    cur_d: Optional[List[int]] = None
    quote: Optional[str] = None
    i = 0
    n = len(s)
    raw_gt = -1  # index of the last unquoted, unescaped '>' that went into the word
    backtick = False  # inside `...`: a > belongs to the inner command and does not split the word
    brace = 0  # inside ${...}: a > is part of the expansion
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
            if ch == "`":
                backtick = not backtick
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
                if dollars is not None:
                    dollars.append(cur_d)
            return i, words, ch
        if ch in " \t":
            if cur is not None:
                words.append("".join(cur))
                if dollars is not None:
                    dollars.append(cur_d)
                cur = None
                cur_d = None
            i += 1
            continue
        if cur is None:
            cur = []
        # An unquoted > after other text starts a redirect of its own (echo x>/dev/sda is the word x and the redirect
        # >/dev/sda). A file descriptor in front (2>) stays with it, and so does a > that follows another > (>>).
        if ch == "}" and brace > 0:
            brace -= 1
        if ch == "$" and s.startswith("${", i):
            brace += 1
        if ch == ">" and not backtick and not brace and not re.match(r"^\d*>*\Z", "".join(cur)) and not s.startswith(">(", i):
            words.append("".join(cur))
            if dollars is not None:
                dollars.append(cur_d)
            cur = []
            cur_d = None
        if ch == "$":
            if cur_d is None:
                cur_d = []
            cur_d.append(len(cur))
        cur.append(ch)
        if ch == ">":
            raw_gt = i
        i += 1
    if cur is not None:
        words.append("".join(cur))
        if dollars is not None:
            dollars.append(cur_d)
    return n, words, None


def _decode_ansi_c(cmd: str) -> str:
    """The command with each bash $'...' word decoded and quoted again as a plain '...' word, and $"..." read as "..."."""

    def esc(m: "re.Match[str]") -> str:
        x = m.group(1)
        if x in ("x", "u", "U"):
            return ""  # no digits: left out, as the Node.js check does, so a word written around it is still read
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
    dollars: List[Optional[List[Optional[List[int]]]]]


def _segments_of(cmd: str, posix: bool = False) -> Tuple[List[Tuple[List[str], Optional[str]]], bool]:
    rest = re.sub(r"(\d*[<>]+)&(\d+|-)", r"\1_\2", str(cmd), flags=_A)
    rest = re.sub(r"&>>?", ">", rest)
    # A drive root C:\ before a space is a path, not an escaped space.
    rest = re.sub(r"(^|[\s\"'])([A-Za-z]:)\\(?=\s|\Z)", r"\1\2/", rest)
    out = _Segs()
    out.raws = []
    out.dqs = []
    out.opens = []
    out.dollars = []
    guard = 0
    while rest and guard < _MAX_SEGMENTS:
        guard += 1
        marks: List[Optional[List[int]]] = []
        end, words, sep = _scan_first(rest, posix, marks)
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
        if len(marks) != len(words):
            # One entry per word: a list out of step would shift every offset, so the line is refused (_analyze_line).
            raise ValueError("dollars list out of step with the words")
        out.dollars.append(marks if any(marks) else None)
        raw = rest[:end]
        out.raws.append(raw if "`" in raw or ("$(" in raw and '"' in raw) else "")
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
# A longer value is not kept; the variable is marked too long, and a command that uses it refuses the line.
_MAX_VALUE = 64 * 1024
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
# The blanks an unquoted expansion is split on (the default IFS).
_IFS_SPLIT_RE = re.compile(r"[ \t\n]+")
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
        "too_long",
        "loop_vars",
        "splits",
    )

    def __init__(self) -> None:
        self.vars: Dict[str, List[Optional[str]]] = {}
        self.assignments = 0
        self.expanded = 0
        self.overflow = False
        self.has_multi = False
        # Whether an unquoted reference was split on a blank of its value: zsh keeps that value as one word, so the caller
        # reads the line again without dollars.
        self.splits = False
        # Variables that may hold a value longer than _MAX_VALUE: any use of one sets overflow (the line is refused).
        self.too_long: Set[str] = set()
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
            elif name == "too_long":
                c.too_long = set(self.too_long)
            elif name == "splits":
                c.splits = False
            else:
                setattr(c, name, getattr(self, name))
        return c

    def substitute(self, word: str, chosen: Optional[Dict[str, Optional[str]]] = None) -> str:
        if (not self.vars and not self.too_long) or "$" not in word:
            return word

        def fill(m: "re.Match[str]") -> str:
            name = m.group(1) or m.group(2)
            if name in self.too_long:
                self.overflow = True
                return m.group(0)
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

    def _fields(self, word: str, dollars: List[int], chosen: Optional[Dict[str, Optional[str]]]) -> List[str]:
        """The words an argument becomes once its variables are filled in. The value of an unquoted reference (its $ is
        in dollars) is split on blanks (space, tab, line break: the default IFS), as the shell does; the literal text of
        the word and a quoted reference ("$X") are not. Empty words are dropped, as an unquoted empty expansion is."""
        unquoted = set(dollars)
        fields: List[str] = []
        cur: List[str] = []  # the pieces of the word being built (joined once: linear in the word)
        pos = 0
        for m in _VAR_REF_RE.finditer(word):
            cur.append(word[pos:m.start()])
            pos = m.end()
            val = self.substitute(m.group(0), chosen)
            if m.start() not in unquoted or val == m.group(0):
                cur.append(val)
                continue
            pieces = _IFS_SPLIT_RE.split(val)
            if len(pieces) > 1:
                self.splits = True
            cur.append(pieces[0])
            for piece in pieces[1:]:
                fields.append("".join(cur))
                cur = [piece]
        cur.append(word[pos:])
        fields.append("".join(cur))
        return [f for f in fields if f]

    @staticmethod
    def _assignment_words(words: List[str]) -> Set[int]:
        """The words that are assignments (X=$Y): the shell does not split their value. They lead the command, or follow
        a declaration builtin (export X=$Y)."""
        out: Set[int] = set()
        i = 0
        while i < len(words) and words[i] in _BEFORE_ASSIGN:
            i += 1
        while i < len(words) and _VAR_ASSIGN_RE.match(words[i]):
            out.add(i)
            i += 1
        if i < len(words) and words[i] in _DECLARERS:
            out.update(j for j in range(i + 1, len(words)) if _VAR_ASSIGN_RE.match(words[j]))
        return out

    def _readings(self, words: List[str], dollars: Optional[List[Optional[List[int]]]] = None) -> List[List[str]]:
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
        active = bool(self.vars or self.too_long)
        no_split = self._assignment_words(words) if active and dollars and any(dollars) else set()
        for _ in range(total):
            chosen = {n: self.vars[n][idx[i]] for i, n in enumerate(names)} if names else None
            out = words
            if active:
                out = []
                for i, w in enumerate(words):
                    d = dollars[i] if dollars and i < len(dollars) else None
                    sole = _VAR_SOLE_REF_RE.match(w) if i == 0 else None
                    if sole and (sole.group(1) or sole.group(2)) in self.vars:
                        # A command word that is just a variable ($X url, | $S, also "$X") is split on blanks.
                        out.extend(self.substitute(w, chosen).split())
                    elif d and i not in no_split:
                        # An unquoted variable in an argument is split on blanks: X="/tmp /etc"; rm -rf $X is two paths.
                        out.extend(self._fields(w, d, chosen))
                    else:
                        out.append(self.substitute(w, chosen))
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
        # A value too long to keep is not dropped silently: the name is marked, and any later use of it refuses the line.
        # An assignment that always runs and keeps every value clears the mark.
        if any(len(v) > _MAX_VALUE for v in values):
            self.too_long.add(name)
        elif not conditional:
            self.too_long.discard(name)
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

    def _read_and_record(
        self, words: List[str], sep: Optional[str], conditional: bool, dollars: Optional[List[Optional[List[int]]]] = None
    ) -> List[List[str]]:
        outs = self._readings(words, dollars)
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

    def apply(
        self, words: List[str], sep: Optional[str], opens: int = 0, dollars: Optional[List[Optional[List[int]]]] = None
    ) -> List[List[str]]:
        """The readings of one simple command with the known variables filled in (one word list for each value its
        variables may hold; the first is the one when every variable has a single value), and any assignment it makes
        recorded. An assignment in a pipe or a background command runs in a subshell and is not recorded."""
        # A group or block opened in this same segment (f() { D=x; }, { D=x; }, then D=x) makes it conditional too.
        opens_here = any(w in ("{", "(") or w in _OPEN_BLOCK or w in _OPENER_WORDS or w.endswith("()") for w in words)
        conditional = (self.after_and_or or self.parens > 0 or self.braces > 0 or self.blocks > 0 or opens_here
                       or sep == "(" or opens > 0)
        try:
            return self._read_and_record(words, sep, conditional, dollars)
        finally:
            self._track(words, sep, opens)


# The wrappers that only run the next command, with the short options of each that take a value. One list for the
# download-and-run rule (here) and the egress check (Node only); it is the same table as the Node policy's.
_WRAPPERS = {
    "sudo": "ugphCDrtUTR", "doas": "uC", "env": "uCS", "command": "", "nohup": "", "time": "fo", "builtin": "", "exec": "a",
    "nice": "n", "timeout": "sk", "xargs": "IinLPdEsa", "setsid": "", "ionice": "cnpPu", "stdbuf": "ioe", "busybox": "",
    "chrt": "TPD", "taskset": "c", "chroot": "ug", "runuser": "ugGsw", "unbuffer": "", "strace": "eopsuEaOSbPIX",
    "ltrace": "eopsunal", "nsenter": "tSG", "flock": "wE",
    "unshare": "RwSG", "setpriv": "", "prlimit": "po", "numactl": "NmiCpw", "systemd-run": "pEHMuD", "pkexec": "", "watch": "n",
    "parallel": "jnNSaILlCdP", "cpulimit": "lpe", "faketime": "", "bwrap": "", "firejail": "", "gosu": "", "su-exec": "",
    "setarch": "", "linux32": "", "linux64": "", "newgrp": "", "xvfb-run": "efnpsw", "torify": "aPup", "torsocks": "aPup",
}
# Wrappers that take positional arguments before the command: chrt <priority>, taskset <mask> (not with -c), chroot <newroot>, flock <lock>.
_WRAPPER_POSITIONAL = {"chrt": 1, "taskset": 1, "chroot": 1, "flock": 1, "faketime": 1, "gosu": 1, "su-exec": 1, "setarch": 1, "newgrp": 1}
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
    "unshare": frozenset(("--root", "--wd", "--setuid", "--setgid", "--propagation", "--map-user", "--map-group", "--map-users", "--map-groups", "--monotonic", "--boottime", "--setgroups",)),
    "setpriv": frozenset(("--reuid", "--regid", "--ruid", "--rgid", "--euid", "--egid", "--groups", "--inh-caps", "--ambient-caps", "--bounding-set", "--securebits", "--pdeathsig", "--selinux-label", "--apparmor-profile", "--landlock-access", "--landlock-rule",)),
    "prlimit": frozenset(("--pid", "--output",)),
    "numactl": frozenset(("--cpunodebind", "--cpubind", "--membind", "--interleave", "--preferred", "--physcpubind", "--preferred-many", "--weighted-interleave",)),
    "systemd-run": frozenset(("--unit", "--description", "--slice", "--property", "--setenv", "--working-directory", "--uid", "--gid", "--nice", "--on-active", "--on-boot", "--on-startup", "--on-unit-active", "--on-unit-inactive", "--on-calendar", "--timer-property", "--service-type", "--host", "--machine", "--root",)),
    "pkexec": frozenset(("--user",)),
    "watch": frozenset(("--interval",)),
    "parallel": frozenset(("--jobs", "--max-args", "--delimiter", "--arg-file", "--sshlogin", "--colsep", "--results", "--joblog", "--delay", "--timeout", "--retries", "--halt", "--workdir", "--wd", "--tmpdir", "--header", "--sshloginfile", "--slf", "--rpl",)),
    "cpulimit": frozenset(("--limit", "--pid", "--exe",)),
    "bwrap": frozenset(("--tmpfs", "--proc", "--dev", "--dir", "--chdir", "--unsetenv", "--uid", "--gid", "--hostname", "--perms", "--size", "--seccomp", "--args", "--sync-fd", "--userns", "--userns2", "--pidns", "--cap-add", "--cap-drop", "--lock-file", "--exec-label", "--file-label", "--block-fd", "--info-fd", "--json-status-fd", "--mqueue", "--remount-ro", "--userns-block-fd", "--add-seccomp-fd", "--tmp-overlay", "--ro-overlay", "--overlay-src",)),
    "xvfb-run": frozenset(("--error-file", "--server-num", "--auth-file", "--server-args", "--xauth-protocol", "--wait",)),
    "flock": frozenset(("--timeout", "--wait", "--conflict-exit-code", "--command",)),
    "nsenter": frozenset(("--target", "--setuid", "--setgid",)),
}
# Long options that take more than one following word (bwrap --bind SRC DEST): the number of words each takes.
_WRAPPER_LONG_MULTI = {
    "bwrap": {"--bind": 2, "--bind-try": 2, "--ro-bind": 2, "--ro-bind-try": 2, "--dev-bind": 2, "--dev-bind-try": 2, "--symlink": 2,
              "--file": 2, "--bind-data": 2, "--ro-bind-data": 2, "--setenv": 2, "--chmod": 2, "--overlay": 3},
}
# A word taken as an option's value that names a program zn reads (rm, sh, find, curl ...) may really be the program, if the
# option was guessed wrong: the chain is then unsure, so that word and the later ones are read as commands too.
_SKIPPED_PROGRAM_RE = re.compile(r"^(?:rm|rmdir|del|erase|rd|ri|remove-item|shred|mkfs[a-z0-9.]*|mke2fs|mkswap|wipefs|blkdiscard|dd|find|chmod|chown|chgrp|setfacl|chattr|icacls|takeown|sgdisk|fdisk|cfdisk|gdisk|cgdisk|sfdisk|parted|cryptsetup|nvme|diskutil|sh|bash|zsh|dash|ksh|ash|mksh|rbash|fish|csh|tcsh|nu|su|eval|cmd|pwsh|powershell|python[0-9.]*|perl|ruby|node|curl|wget|wget2|iwr|irm|aria2c|fetch|http|https|xh|xhs|lynx|w3m|links|elinks|axel|lwp-request)\Z", re.ASCII | re.IGNORECASE)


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
            multi = _WRAPPER_LONG_MULTI.get(name, {}).get(t, 0)
            valued = "=" not in t and (multi > 0 or t in _WRAPPER_LONG_VALUE.get(name, ()))
            if not valued and "=" not in t:
                unsure = True
            if valued and k + 1 < len(words) and _skipped_is_program(words[k + 1]):
                unsure = True
            k += 1 + (multi or 1) if valued else 1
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
        # A positional that is a program zn reads (setarch rm -rf DIR: no architecture given) may be the command itself.
        if _skipped_is_program(words[k]):
            unsure = True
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


_QS_MAX_BODIES = 200  # the same limit as _MAX_TICK_READS (backtick bodies read after a changed folder)
_QS_MAX_TEXT = 256 * 1024  # the same limit as the text a variable substitution may add (_MAX_EXPANDED)
# Per-line state, one per thread so concurrent checks do not share it (set and cleared by _analyze_line):
# _LINE.qs is the quoted substitution budget of the line, [bodies, characters] (None = a fresh one per reading);
# _LINE.ambient is the scope a child shell string starts with (see _prefix_scope).
_LINE = threading.local()


def _qs_take(n: int) -> bool:
    budget: Optional[List[int]] = getattr(_LINE, "qs", None)
    if budget is None:
        budget = [0, 0]
        _LINE.qs = budget
    budget[0] += 1
    budget[1] += n
    return budget[0] <= _QS_MAX_BODIES and budget[1] <= _QS_MAX_TEXT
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
# Programs that run a command given as a string, the way sh -c does: runuser -c, flock -c, script -c, su --command=, sg GROUP CMD.
_CMD_STRING_LAUNCHERS = frozenset(("runuser", "flock", "script", "sg", "su"))
_CMD_CLUSTER_RE = re.compile(r"^-[A-Za-z]*c[A-Za-z]*\Z")
# Programs that run the words after their options as a command line (watch, parallel up to its ::: list).
_CMD_JOIN_LAUNCHERS = frozenset(("watch", "parallel"))
# Programs that print their words or only look at them: a later word that names rm here is text, not a command.
_TEXT_HEADS = frozenset((
    "echo", "printf", "cat", "grep", "egrep", "fgrep", "rg", "ag", "man", "which", "whereis", "type", "ls", "head", "tail",
    "less", "more", "wc", "diff", "sort", "uniq", "tee", "touch", "mkdir", "cp", "mv", "ln", "git", "npm", "npx", "yarn", "pnpm",
    "pip", "pip3", "cargo", "make", "apt", "apt-get", "dpkg", "brew", "sed", "awk", "test", "[", "read", "alias", "stat", "file",
    "realpath", "basename", "dirname",
))


def _launcher_strings(args: List[str], i: int, name: str) -> List[str]:
    """The command strings that the launcher at args[i] runs (name = its program name)."""
    out: List[str] = []

    def add(s: Optional[str]) -> None:
        if isinstance(s, str) and s.strip() != "":
            out.append(s)

    if name == "sg":
        # sg [-] GROUP [[-c] COMMAND]
        j = i + 1
        if j < len(args) and args[j] == "-":
            j += 1
        j += 1
        if j < len(args) and args[j] == "-c":
            j += 1
        if j < len(args):
            add(" ".join(args[j:]))
        return out
    positional = 0
    j = i + 1
    while j < len(args):
        t = args[j]
        if t == "--":
            break
        if t.startswith("--command="):
            add(t[10:])
        elif t.startswith("--session-command="):
            add(t[18:])
        elif t in ("--command", "--session-command"):
            add(args[j + 1] if j + 1 < len(args) else None)
            j += 1
        elif t.startswith("--"):
            if name == "flock" and t in ("--timeout", "--wait", "--conflict-exit-code"):
                j += 1
        elif len(t) > 1 and t.startswith("-"):
            if _CMD_CLUSTER_RE.match(t):
                add(args[j + 1] if j + 1 < len(args) else None)
                j += 1
            elif name == "flock" and t in ("-w", "-E"):
                j += 1
        elif name == "flock":
            positional += 1
            if positional >= 2:
                break
        j += 1
    return out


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
    # Where the words after the last -S value start: the string is read in place of the option, so what follows it
    # (options env had taken, such as the -rf of env -S "-S rm" -rf DIR) belongs to the command the string names.
    split_end = -1
    overflow = False
    chain = {"unsure": False}
    # Command strings of launchers (runuser -c, flock -c, script -c, su --command=, sg GROUP CMD, watch CMD): read as sh -c strings.
    strings: List[str] = []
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
        if name in _CMD_STRING_LAUNCHERS:
            strings.extend(_launcher_strings(args, i, name))
        if name in _WRAPPERS:
            i = _skip_wrapper(args, i, name, chain)
            if name in _CMD_JOIN_LAUNCHERS and i < len(args):
                end = len(args)
                if name == "parallel":
                    end = next((x for x in range(i, len(args)) if re.match(r"^:::?:?\Z", args[x])), len(args))
                if end > i:
                    strings.append(" ".join(args[i:end]))
            continue
        break
    return (args[i:], chdir, overflow, splits, chain["unsure"], (args[first:] if first >= 0 else args),
            (args[split_end:] if split_end >= 0 else []), strings)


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


_TILDE_USER_RE = re.compile(r"^~([A-Za-z_][A-Za-z0-9_.-]*)(?=/|\Z)")


def _dangerous_path(word: str) -> str:
    # MSYS, Cygwin, WSL, extended-length and admin-share spellings name the drive path; a device path that names no
    # drive could be any volume's root, so it counts as the root (fail closed). Same as the Node gate.
    if (_PLATFORM or sys.platform) == "win32":
        spelled, unresolved = normalize_win32_spelling(str(word))
        if unresolved:
            return "root"
        mapped = drop_streams_and_dots(spelled)
        # The word as typed is judged as well: /c/../etc is /etc in Git Bash, and C:/../etc is not.
        hit = "" if mapped == word else _dangerous_path_at(mapped, 2) or _dangerous_path_at(mapped, 1)
        if hit:
            return hit
    return _dangerous_path_at(word, 2) or _dangerous_path_at(word, 1)


def _dangerous_path_at(word: str, depth: int) -> str:
    """'root', 'home' or 'system' for a path this policy protects, else ''."""
    t = re.sub(r"/{2,}", "/", str(word).replace("\\", "/"))
    if not t:
        return ""
    # ~user is that user's home folder (~root is /root), as ~ is the home folder.
    tilde = _TILDE_USER_RE.match(t)
    if tilde:
        t = ("/root" if tilde.group(1) == "root" else "/home/" + tilde.group(1)) + t[tilde.end():]
    t = _resolve_dots(t, depth)
    written = t
    # The same path without its trailing "/", "/*" and "/.", for the glob check below (/us*/ and /us*/* name /us*).
    bare = t
    for _ in range(4):
        s = re.sub(r"/(?:\*|\.\*|\.|\{\*,\.\*\})?\Z", "", bare, count=1)
        if s == bare:
            break
        bare = s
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
    # A glob that can name a top-level system folder (/us*, /ho?e, /[eu]*): the shell expands it to every match.
    if (written.startswith("/") and _glob_could_match(written, _SYSTEM_SAMPLES)) or (
        bare.startswith("/") and _glob_could_match(bare, _SYSTEM_SAMPLES)
    ):
        return "system"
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
    return head in _CMD_HEADS and re.match(r"^/[sqfa]\Z", w, re.I | re.ASCII) is not None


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
    # A target made by a backtick substitution is not known: every word from it to the end of the command is read with its
    # backticks removed, so `echo /dev/sda` is the device it names.
    def substituted(start: int) -> None:
        if "`" not in words[start]:
            return
        for k in range(start, len(words)):
            out.append(words[k].replace("`", ""))

    for i, w in enumerate(words):
        if re.match(r"^\d*>>?\|?\Z", w, _A):
            if i + 1 < len(words):
                out.append(words[i + 1])
                substituted(i + 1)
            continue
        m = re.match(r"^\d*>>?\|?(.+)\Z", w, _A | re.S)
        if m:
            out.append(m.group(1))
            substituted(i)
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
    for kind in ("node", "perl", "ruby"):
        if head.startswith(kind):
            return kind
    return head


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
            # Python takes one -c; whatever follows is the argument list of that code. Node and the others read every code argument.
            if kind == "py":
                break
            continue
        m = _NODE_EVAL_EQ_RE.match(w) if kind == "node" else None
        if m:
            out.append(m.group(1))
            i += 1
            continue
        if w in spec.skip:
            i += 1
        i += 1
    return out


def _protected_argument(tail: str, cut: bool = False) -> Optional[str]:
    """rm_root_home when the first argument of a delete call names the home folder, the root or a system folder; the
    overflow refusal when it is a literal still open where the text read ends (cut: the code goes on past the tail)."""
    t = re.sub(r"^\s{0,20}", "", tail, count=1, flags=_A)
    wrap = _OI_PATH_WRAP_RE.match(t)
    if wrap:
        t = t[wrap.end():]
    home = _OI_HOME_RE.match(t)
    if home:
        return "rm_root_home" if _OI_AFTER_HOME_RE.match(t[home.end():]) else None
    lit = _OI_LITERAL_RE.match(t)
    if lit is None:
        return _OVERFLOW if cut and _OI_OPEN_LITERAL_RE.match(t) else None
    return "rm_root_home" if _dangerous_path(_OI_ENV_HOME_RE.sub("~", lit.group(2))) else None


def _delete_target(tail: str, cut: bool) -> Optional[str]:
    """The first argument of a delete call, then a path= keyword argument after other keyword arguments."""
    hit = _protected_argument(tail, cut)
    if hit:
        return hit
    span = tail[:_OI_KWARG_SPAN]
    end = _OI_KWARG_END_RE.search(span)
    for k in _OI_KWARG_RE.finditer(span, 0, end.start() if end else len(span)):
        hit = _protected_argument(tail[k.end():], cut)
        if hit:
            return hit
    return None


def _one_space(m: "re.Match[str]") -> str:
    return "\n" if "\n" in m.group(0) or "\r" in m.group(0) else " "


def _code_deletes_protected(code: str) -> Optional[str]:
    """rm_root_home when interpreter code calls a recursive delete on the home folder, the root or a system folder; the
    overflow refusal when its path literal is longer than the text read."""
    # Each run of whitespace reads as one space (or one line break), so no amount of padding moves the path out of reach.
    code = _OI_WS_RE.sub(_one_space, code)
    for m in _OI_CALL_RE.finditer(code):
        name = m.group(1)
        if name in _OI_NEEDS_PAREN and not m.group(2):
            continue
        tail = code[m.end():m.end() + _OI_WINDOW]
        hit = _delete_target(tail, m.end() + _OI_WINDOW < len(code))
        if hit == _OVERFLOW:
            return hit
        if hit and (name not in _OI_NEEDS_RECURSIVE or ("recursive" in tail and _OI_RECURSIVE_RE.search(tail))):
            return hit
    for m in _OI_GLOB_RE.finditer(code):
        hit = _protected_argument(code[m.end():m.end() + _OI_WINDOW], m.end() + _OI_WINDOW < len(code))
        if hit:
            return hit
    return None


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
    # The folder and the word joined are read lexically, so cd /opt && curl -o ../etc/profile names /etc/profile.
    # A ".." out of a home folder stays in the text: _dangerous_path and _is_rc_path read it at both home depths.
    return _resolve_dots((_folder_text(cwd, ups + 4) + "/" + word).replace("\\", "/"), 0)


def _rc_from_cwd(cwd: Any, word: str) -> str:
    """A startup-file name written from a folder the line lost track of: it may be in the home folder, so it is read from
    the root (a name that is not anchored still ends in the same file name). Used for rc targets only; rm keeps _from_cwd."""
    if cwd is _CWD_LOST and not _ANCHORED_RE.match(str(word)):
        return "/" + str(word)
    return _from_cwd(cwd, word)


# Most word lists one brace-expanded command is read as; more is refused when a word of it is a program these rules read.
_MAX_BRACE_LISTS = 64
_MAX_BRACE_WORDS = 256


def _brace_words_read(words: List[str]) -> bool:
    """Whether some word of the command, in any of its brace alternatives, is a program these rules read (the head word may itself be a brace list)."""
    for w in words:
        alts = _brace_alts_wide(w)
        if alts is not None and any(_head_is_read(_program_name(a)) for a in alts):
            return True
    return False


def _unlisted_words_read(words: List[str], alts: List[Optional[List[str]]]) -> bool:
    """Whether a command with a word that has too many brace alternatives to list may run a program these rules read. Such a
    word may be any word: it may name the program when it stands where the program goes (first, after assignments and
    keywords only, or anywhere after a wrapper such as sudo or env), and it may name any target. So the command is read when
    a listed word names a program these rules read, or when an unlisted word may be the program itself."""
    if _brace_words_read(words):
        return True
    lead = True  # no word that runs as the program has been seen yet
    wrapped = False  # a wrapper came earlier: a later word may be the program it runs
    for a in alts:
        if a is None:
            if lead or wrapped:
                return True
            continue
        if any(_is_wrapper_name(_program_name(x)) for x in a):
            wrapped = True
        if not all(_ASSIGN_RE.match(x) or x in _SHELL_KEYWORDS or x in ("function", "coproc") for x in a):
            lead = False
    return False


def _is_wrapper_name(name: str) -> bool:
    return name in _WRAPPER_CAP_NAMES or name in _WRAPPERS


def _brace_alts_wide(w: str) -> Optional[List[str]]:
    """The alternatives of a word with brace lists. A word with more alternatives than the usual limit is expanded again with a
    wider one, because most of them are the same word (sh{,,,,,,} is sh); None when it still cannot be listed (the pipeline
    rules read such a word as a match)."""
    if "{" not in w:
        return [w]
    # A word is listed once per line, however many rules look at it, and spends the budget once.
    seen: Optional[Dict[str, Optional[List[str]]]] = getattr(_BRACE, "seen", None)
    if seen is not None and w in seen:
        return seen[w]
    alts = _brace_alts(w) or _expand_braces(_SEQ_RE.sub(_expand_seq, str(w)), _WIDE_BRACE_ALTS)
    # The wide limit bounds one word; this shared budget bounds the whole line, so many brace words cannot add up to unbounded work.
    _BRACE.work = getattr(_BRACE, "work", 0) + (_MAX_BRACE_WORDS if alts is None else len(alts))
    if _BRACE.work > _MAX_BRACE_WORK:
        raise _BraceBudget()
    if seen is not None:
        seen[w] = alts
    return alts


# One word may list up to 4096 alternatives, because a word such as sh{,,,,,,} has many that are all the same word (sh) and
# is read once; a word past that is read by the pipeline rules as a match. Across one command line the alternatives listed
# for all its words may not exceed _MAX_BRACE_WORK: a line past it is refused, not read.
_WIDE_BRACE_ALTS = 4096
_MAX_BRACE_WORK = 4096
_BRACE = threading.local()  # one count per thread: concurrent checks do not share it


class _BraceBudget(Exception):
    pass


# The program of an -exec is read more than once (on its own, then from the folder it runs in), so every -exec inside
# another one multiplies the work. The readings of one line and the text they cover are counted, and past either limit the
# line is refused: the number alone would still let a long last command be read a thousand times.
_MAX_EXEC_READS = 1024
_MAX_EXEC_TEXT = 1 << 21


def _count_exec_read(words: List[str]) -> None:
    _BRACE.execs = getattr(_BRACE, "execs", 0) + 1
    _BRACE.exec_text = getattr(_BRACE, "exec_text", 0) + sum(len(w) + 1 for w in words)
    if _BRACE.execs > _MAX_EXEC_READS or _BRACE.exec_text > _MAX_EXEC_TEXT:
        raise _BraceBudget()


def _analyze_line(command: str) -> Optional[str]:
    """_analyze() for one whole command line, with the brace budget fresh; a line that spends it is refused."""
    _BRACE.work = 0
    _BRACE.execs = 0
    _BRACE.exec_text = 0
    _BRACE.seen = {}
    # Set when a command of the line has a word that cannot be listed and may run a program these rules read: a line no
    # rule names is then refused instead of allowed.
    _BRACE.unlisted = False
    _BRACE.shell = {}
    # One quoted substitution budget for the whole line, nested readings included; no child-shell scope yet.
    _LINE.qs = [0, 0]
    _LINE.ambient = None
    _LINE.qs_skip = 0
    try:
        hit = _analyze(command, 0)
        return hit if hit or not _BRACE.unlisted else _OVERFLOW
    except Exception:  # _BraceBudget, or any other failure: the line was not fully read, so it is refused, never allowed
        return _OVERFLOW
    finally:
        _BRACE.seen = None
        _BRACE.shell = None
        _LINE.qs = None
        _LINE.ambient = None
        _LINE.qs_skip = 0


# _flat_brace_words() when the words the shell makes of a command are too many to list.
_BRACE_OVER: List[str] = []


def _flat_brace_words(words: List[str]) -> Optional[List[str]]:
    """The words of a command as the shell runs it: every brace list put in place as separate words, in the shell's order
    and with repeats ({curl,-o,F,URL} is curl -o F URL, rm{,} -rf / is rm rm -rf /, env{,} rm is env env rm). None when it
    has none or when that changes nothing; _BRACE_OVER when a word holds a brace list and there are too many."""
    if not any("{" in w for w in words):
        return None
    flat: List[str] = []
    listed = False  # some word holds a brace list (a plain "{" keyword does not)
    for w in words:
        lst = _shell_brace_words(w)
        if lst is None:
            return _BRACE_OVER
        if lst != [w]:
            listed = True
        if len(flat) <= _MAX_BRACE_WORDS:
            flat.extend(lst)
    if not listed:
        return None
    return _BRACE_OVER if len(flat) > _MAX_BRACE_WORDS else flat


def _shell_brace_words(w: str) -> Optional[List[str]]:
    """The words the shell makes of one word (an empty one is dropped), listed once per line and counted in the line's budget."""
    if "{" not in w:
        return [w]
    cache: Optional[Dict[str, Optional[List[str]]]] = getattr(_BRACE, "shell", None)
    if cache is not None and w in cache:
        return cache[w]
    # The empty words the shell drops are left out before the limit is applied ({,}{,}{,}{,}{,}{,}{,} rm is rm).
    out = _brace_words(_SEQ_RE.sub(_expand_seq, str(w)), _MAX_BRACE_WORDS, drop_empty=True)
    _BRACE.work = getattr(_BRACE, "work", 0) + (len(out) if out is not None else 0)
    if _BRACE.work > _MAX_BRACE_WORK:
        raise _BraceBudget()
    if cache is not None:
        cache[w] = out
    return out


def _check_simple(words: List[str], depth: int, known: Any = None, rc: int = 0) -> Optional[str]:
    """A command with brace lists in its head or its targets is read once for every word list the shell expands it to, as well as written."""
    if any("{" in w for w in words):
        alts = [_brace_alts_wide(w) for w in words]
        # A word that cannot be listed is not read only as written: when the command may run a program these rules read, the
        # line is refused (unless a rule names it first), because that word may be the program or a protected target.
        if None in alts and _unlisted_words_read(words, alts):
            _BRACE.unlisted = True
        total = 1
        over = False
        for a in alts:
            if a is None:
                continue
            total *= len(a)
            if total > _MAX_BRACE_LISTS:
                over = True
                break
        if over:
            if _brace_words_read(words):
                return _OVERFLOW
        elif total > 1 and None not in alts:
            # The shell puts every alternative of a word in its place as a word of its own: {a,b,c} is three words. Read that
            # list first, then each alternative of each word on its own (the reading the pipeline rules use for a head).
            flat = [x for a in alts for x in a]  # type: ignore[union-attr]
            if len(flat) <= _MAX_BRACE_WORDS:
                hit_flat = _check_simple_words(flat, depth, known, rc)
                if hit_flat:
                    return hit_flat
            elif _brace_words_read(words):
                return _OVERFLOW
            idx = [0] * len(alts)
            for _ in range(total):
                hit = _check_simple_words([a[idx[i]] for i, a in enumerate(alts)], depth, known, rc)  # type: ignore[index]
                if hit:
                    return hit
                for i in range(len(idx) - 1, -1, -1):
                    idx[i] += 1
                    if idx[i] < len(alts[i]):  # type: ignore[arg-type]
                        break
                    idx[i] = 0
    return _check_simple_words(words, depth, known, rc)


def _check_simple_words(words: List[str], depth: int, known: Any = None, rc: int = 0) -> Optional[str]:
    args, chdir, overflow, splits, unsure, chain_words, split_tail, strings = _unwrap_dir(words)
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
    # runuser -c "CMD", flock LOCK -c "CMD", script -c "CMD", su --command=CMD, sg GROUP "CMD", watch "CMD": read like sh -c strings.
    if strings and depth >= _MAX_DEPTH:
        return _OVERFLOW
    for s in strings:
        sh = _analyze(s, depth + 1, known, rc=rc)
        if sh:
            return sh
    if not args:
        return None
    hit = _check_head(args, depth, known, rc)
    if hit:
        return hit
    # A program zn does not know, followed by a program it reads: it may be a wrapper that is not in the tables, so the later
    # words are read as commands too (unless the leading program only prints or looks at its words, like echo or grep).
    lead = _program_name(args[0])
    if not unsure and len(args) > 1 and not re.search(r"[{}]", args[0]) and not _head_is_read(lead) and lead not in _TEXT_HEADS:
        return _check_later_heads(args, depth, known, rc)
    if not unsure:
        return hit
    # From the first wrapper on, so a word skipped as an option's value is read as a possible command as well.
    return _check_later_heads(chain_words, depth, known, rc)


def _here_string_text(rest: List[str]) -> Optional[str]:
    """The text of a here-string (sh <<< 'CMD'), or None when the shell has none or reads a script file instead."""
    k = next((j for j, w in enumerate(rest) if w.startswith("<<<")), -1)
    if k < 0 or any(not w.startswith("-") for w in rest[:k]):
        return None
    if rest[k] == "<<<":
        return rest[k + 1] if k + 1 < len(rest) else None
    return rest[k][3:]


def _is_encoded_command_flag(w: str) -> bool:
    """-EncodedCommand as PowerShell accepts it: - or / and then -ec or any prefix of the name, in any case."""
    if not re.match(r"^[-/][A-Za-z]+\Z", w):
        return False
    f = w[1:].lower()
    return f == "ec" or "encodedcommand".startswith(f)


# The longest -EncodedCommand value that is decoded; a longer one is refused (pwsh on Linux or macOS takes about 128 KB).
_ENCODED_MAX = 100000


def _decode_encoded_command(b64: str) -> Optional[str]:
    """The PowerShell text of an -EncodedCommand value (base64 of UTF-16LE), or None when it cannot be decoded: not base64,
    a length no base64 text has, an empty value, or bytes that are not valid UTF-16LE."""
    if not re.match(r"^[A-Za-z0-9+/]{4,}={0,2}\Z", b64) or len(b64) > _ENCODED_MAX:
        return None
    s = b64.rstrip("=")
    try:
        raw = base64.b64decode(s + "=" * (-len(s) % 4))
        # An incomplete trailing UTF-16 unit is dropped (PowerShell does the same); a lone surrogate is not text.
        return raw[: len(raw) - len(raw) % 2].decode("utf-16-le")
    except ValueError:
        return None


def _head_is_read(name: str) -> bool:
    """Whether the rules of _check_head read a command with this program name as its head."""
    return (name in _RM_HEADS or bool(_DISK_TOOLS.match(name)) or name in _SHELLS or name in _POWERSHELLS
            or name in ("su", "eval", "cmd", "find", "dd", "icacls", "takeown") or name in _PERM_HEADS or name in _DISK_HEADS
            or bool(_interpreter_kind(name)))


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


def _disk_tool_hit(head: str, rest: List[str]) -> bool:
    """A disk tool whose command changes a device: tee or cp to it, a partition editor, cryptsetup, nvme or diskutil. A
    read-only form (fdisk -l, parted DEV print, sgdisk -p, cryptsetup luksDump, nvme list, diskutil list) and a plain file
    instead of a device are allowed."""
    ops = _operands(rest, head)
    dev = any(_is_block_device(w) for w in ops)
    low = [w.lower() for w in ops]
    if head == "tee":
        return dev
    if head == "cp":
        return len(ops) >= 2 and _is_block_device(ops[-1])
    if head == "ddrescue":
        return len(ops) >= 2 and _is_block_device(ops[1])
    if head in ("dcfldd", "dc3dd"):
        return any(w.startswith("of=") and _is_block_device(w[3:]) for w in rest)
    if head in _PART_LIST_OPTS:
        return dev and not _part_list_only(head, rest)
    if head in _PART_READ_RE:
        return dev and not any(_PART_READ_RE[head].match(w) for w in rest)
    if head == "sgdisk":
        return _sgdisk_backup_hit(rest) or (dev and any(w.startswith("-") and not _SGDISK_READ_RE.match(w) for w in rest))
    if head == "parted":
        return dev and any(w in _PARTED_WRITE for w in low)
    if head == "cryptsetup":
        return dev and any(w in _CRYPT_WRITE for w in low)
    if head == "nvme":
        return dev and any(w in _NVME_WRITE for w in low)
    if head == "diskutil":
        return any(w in _DISKUTIL_WRITE for w in low) and any(_is_block_device(w) or re.match(r"^r?disk\d+(?:s\d+)*\Z", w, _AI) for w in ops)
    return False


def _find_perm_hit(child: List[str], paths: List[str], known: Any, filtered: bool, from_root: bool) -> bool:
    """find ... -exec chmod / chown / chgrp / setfacl / chattr {} over the root, a system folder or (a world-writable chmod) the home folder."""
    a = _unwrap(child)
    prog = _program_name(a[0] if a else "")
    if prog not in _PERM_HEADS:
        return False
    kinds = [_dangerous_path(_from_cwd(known, w)) for w in paths]
    if any(k in ("root", "system") for k in kinds) and (not filtered or from_root):
        return True
    ops = _operands(a[1:], prog)
    return prog == "chmod" and "home" in kinds and _world_writable(ops[0] if ops else "")


def _win_perm_hit(head: str, rest: List[str], known: Any) -> bool:
    """icacls and takeown on the root of a drive, a system folder or (a grant to everyone) the user folder, over everything below it."""
    if head == "takeown":
        f = next((i for i, w in enumerate(rest) if re.match(r"^/f\Z", w, _AI)), -1)
        kind = _dangerous_path(_from_cwd(known, rest[f + 1])) if 0 <= f and f + 1 < len(rest) else ""
        return kind in ("root", "system") and any(re.match(r"^/r\Z", w, _AI) for w in rest)
    if not rest or not any(_ICACLS_MUTATE_RE.match(w) for w in rest):
        return False
    kind = _dangerous_path(_from_cwd(known, rest[0]))
    deep = any(re.match(r"^/t\Z", w, _AI) for w in rest)
    if kind in ("root", "system"):
        return deep or any(re.search(r"\((?:OI|CI)\)", w, _AI) for w in rest)
    return kind == "home" and deep and any(_ICACLS_BROAD_RE.match(w) for w in rest)


def _check_head(args: List[str], depth: int, known: Any, rc: int = 0) -> Optional[str]:
    """The rules for one simple command whose head is args[0]."""
    head = _program_name(args[0])
    rest = args[1:]

    code: Optional[str] = None
    if head in _SHELLS or head == "su":
        k = next((j for j, w in enumerate(rest) if re.match(r"^-[A-Za-z]*c[A-Za-z]*\Z", w)), -1)
        if k >= 0 and k + 1 < len(rest):
            code = rest[k + 1]
        # sh <<< 'CMD': a here-string is the program the shell reads from stdin, like a here-document.
        elif k < 0 and head in _SHELLS:
            code = _here_string_text(rest)
    elif head == "eval":
        code = " ".join(rest)
    elif head in ("iex", "invoke-expression"):
        # iex "CMD": the string is PowerShell code.
        code = " ".join(w for w in rest if not re.match(r"^-command\Z", w, re.I))
    elif head in _POWERSHELLS:
        k = next((j for j, w in enumerate(rest) if re.match(r"^-c(?:ommand)?\Z", w, re.I)), -1)
        if k >= 0:
            code = " ".join(rest[k + 1:])
        else:
            # -EncodedCommand, any prefix of it from -e (-en, -enc...) and -ec, also with a slash: the program is base64 of UTF-16LE text.
            e = next((j for j, w in enumerate(rest) if _is_encoded_command_flag(w)), -1)
            if e >= 0 and e + 1 < len(rest):
                # A value too long to decode is refused, not skipped: its program would not be read.
                if len(rest[e + 1]) > _ENCODED_MAX:
                    return _OVERFLOW
                code = _decode_encoded_command(rest[e + 1])
                # A value that cannot be decoded is refused, not skipped: its program would not be read.
                if code is None:
                    return "encoded_command_undecodable"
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
    # The code is a download in a substitution: python3 -c "$(curl URL)" runs what was downloaded.
    if kind and any(re.match(r"^\s*(?:\$\(|`)", c) and _download_subst(c) for c in _interpreter_code(kind, rest)):
        return "pipe_to_shell"
    for c in _interpreter_code(kind, rest) if kind else []:
        hit = _code_deletes_protected(c)
        if hit:
            return hit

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
            # At the same depth as the reading below: a shell -c inside -exec counts toward the nesting limit like any other.
            _count_exec_read(sub)
            hit = _check_simple(sub, depth, None if action.endswith("dir") else known, rc)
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
                if j > i + 1 and _find_perm_hit(rest[i + 1:j], paths or ["."], known, filtered, from_root):
                    return "perm_root"
                if j > i + 1:
                    if re.match(r"^-(?:execdir|okdir)\Z", rest[i]):
                        exec_hit = _check_execdir(rest[i + 1:j], depth, known, paths or ["."], rc)
                    else:
                        exec_hit = _check_child(rest[i + 1:j], depth, known, rc)
                if exec_hit:
                    return exec_hit
                i = j
            i += 1
    if head in _PERM_HEADS:
        if any(re.match(r"^-[A-Za-z]*R[A-Za-z]*\Z", w) or w == "--recursive" for w in rest):
            ops = _operands(rest, head)
            mode = ops[0] if ops else ""
            # setfacl and chattr take their spec (u:x:rwx, +i) among the operands, so every operand is a possible target.
            targets = [d for d in (_dangerous_path(_from_cwd(known, w)) for w in (ops if head in ("setfacl", "chattr") else ops[1:])) if d]
            if "root" in targets or "system" in targets:
                return "perm_root"
            if head == "chmod" and "home" in targets and _world_writable(mode):
                return "perm_root"
    if head == "dd":
        if any(w.startswith("of=") and _is_block_device(w[3:]) for w in rest):
            return "disk_overwrite"
    if head in _DISK_HEADS and _disk_tool_hit(head, rest):
        return "disk_overwrite"
    if head in ("icacls", "takeown") and _win_perm_hit(head, rest, known):
        return "perm_root"
    if _DISK_TOOLS.match(head) and any(_is_block_device(w) for w in rest):
        return "disk_overwrite"
    return None


def _check_child(words: List[str], depth: int, cwd: Any, rc: int = 0) -> Optional[str]:
    """The command an -exec runs, read from the folder cwd: as a command, and as a one-command pipeline (its downloads)."""
    _count_exec_read(words)
    return _check_simple(words, depth, cwd, rc) or _check_pipeline([(words, None)], cwd, rc)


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
    r"^(?:\.(?:bashrc|bash_profile|bash_login|bash_logout|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|zlogout|kshrc|mkshrc|cshrc|tcshrc|login|logout|xprofile|xinitrc|xsession|xsessionrc|inputrc)"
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


_RC_GLOB_NAMES = (".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".bash_aliases", ".profile", ".zshrc", ".zprofile", ".zshenv", ".zlogin",
                  ".zlogout", ".kshrc", ".mkshrc", ".cshrc", ".tcshrc", ".login", ".logout", ".xprofile", ".xinitrc", ".xsession", ".xsessionrc", ".inputrc")


def _rc_glob_matches(w: str) -> bool:
    """A glob in the last name of a path that can stand for a startup file (~/.bash*, ~/.bash?c, ~/.z[s]hrc). A name that
    starts with a dot is matched only by a pattern that starts with a dot, as the shell does."""
    last = str(w).replace("\\", "/").split("/")[-1]
    if not _GLOB_CHARS_RE.search(last) or len(re.sub(r"[*?\[\]]", "", last)) < 1:
        return False
    test = _glob_tester(last)
    if last[0] == "." and any(test(n) for n in _RC_GLOB_NAMES):
        return True
    # The key file of ssh is a startup file only in a .ssh folder.
    return bool(re.search(r"(?:^|/)\.ssh/[^/]*\Z", str(w).replace("\\", "/"))) and (test("authorized_keys") or test("authorized_keys2"))


def _out_flag(w: str) -> bool:
    return bool(
        re.match(r"^-[A-Za-z]*[oO]\Z", w)
        or re.match(r"^--output(?:-document)?\Z", w)
        or re.match(r"^-out(?:f(?:i(?:l(?:e)?)?)?)?\Z", w, re.I)
    )


def _download_targets(words: List[str]) -> List[str]:
    """The files a downloader saves to: the word after an output flag, or the value glued to it (-o/tmp/x, -so/tmp/x, --output=/tmp/x)."""
    out: List[str] = []
    for i, w in enumerate(words):
        if i > 0 and _out_flag(words[i - 1]):
            out.append(w)
            continue
        m = re.match(r"^(?:--output(?:-document)?|-outf?(?:i(?:l(?:e)?)?)?)[=:](.*)\Z", w, _A | re.S | re.I) or re.match(
            r"^-[A-Za-z]*?[oO](.+)\Z", w, _A | re.S
        )
        if m:
            out.append(m.group(1))
    return out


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


def _brace_group(s: str) -> Optional[Tuple[int, int, List[int]]]:
    """The brace list the shell expands first in a word: the leftmost "{" whose matching "}" holds a comma at its own level
    ({a,b{c,d}} is one list of a and b{c,d}; the "{" of x{y is a plain character). None when there is none. One pass."""
    opened: List[Tuple[int, List[int]]] = []
    best: Optional[Tuple[int, int, List[int]]] = None
    for k, c in enumerate(s):
        if c == "{":
            opened.append((k, []))
        elif c == "," and opened:
            opened[-1][1].append(k)
        elif c == "}" and opened:
            at, commas = opened.pop()
            if commas and (best is None or at < best[0]):
                best = (at, k, commas)
            # Every list still to come starts after this one.
            if best is not None and not opened:
                break
    return best


def _brace_words(s: str, limit: int = 64, depth: int = 0, drop_empty: bool = False,
                 steps: Optional[List[int]] = None) -> Optional[List[str]]:
    """The words the shell makes of a word with brace lists, in its order and with repeats (curl{,} -> curl, curl;
    {a,b{c,d}} -> a, bc, bd; {,x} -> '', x). _expand_braces lists each alternative once, which is right for a path a rule
    matches but not for the words a command runs. None when there are more than `limit` words. With `drop_empty`, the
    empty words the shell drops are left out before the limit is applied ({,}{,}{,}{,}{,}{,}{,} is no word at all)."""
    if steps is None:
        steps = [0]
    if drop_empty and depth == 0 and _brace_all_empty(s):
        return []
    g = _brace_group(s)
    if g is None:
        # Every word made counts, kept or dropped, so lists of empty words cannot add up to unbounded work.
        steps[0] += 1
        if steps[0] > _BRACE_WORD_STEPS:
            return None
        return [] if drop_empty and s == "" else [s]
    if depth >= _BRACE_MAX_DEPTH:
        return None
    at, end, commas = g
    cuts = [at] + commas + [end]
    out: List[str] = []
    for n in range(len(cuts) - 1):
        alt = s[cuts[n] + 1:cuts[n + 1]]
        rest = _brace_words(s[:at] + alt + s[end + 1:], limit, depth + 1, drop_empty, steps)
        if rest is None or len(out) + len(rest) > limit:
            return None
        out.extend(rest)
    return out


# Most words _brace_words() makes of one word, the dropped empty ones included.
_BRACE_WORD_STEPS = 4096
_BRACE_EMPTY_LIST_RE = re.compile(r"\{,+\}")
_BRACE_ONLY_RE = re.compile(r"[{},]+")


def _brace_all_empty(s: str) -> bool:
    """Whether every word the shell makes of this one is empty: it is only brace lists of nothing ({,}, {,,}, {{,},}), at
    any depth. Such a word is dropped whole, however many lists it has."""
    if not _BRACE_ONLY_RE.fullmatch(s):
        return False
    prev = None
    while prev != s:
        prev = s
        s = _BRACE_EMPTY_LIST_RE.sub("", s)
    return s == ""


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


def _check_pipeline(
    pipe: List[Tuple[List[str], Optional[str]]], known: Optional[str] = None, rc: int = 0
) -> Optional[str]:
    heads = []
    for words, _sep in pipe:
        a, d, _ovf, _spl, unsure, _all, _tail, _strs = _unwrap_dir(_strip_redirects(words))
        a = _pipe_args(a, unsure)
        alts = _brace_alts(a[0]) if a else [""]
        words_alt = alts if alts is not None else [str(a[0])]
        names = [_program_name(x) for x in words_alt]
        # A glob in the program word may name a downloader or a shell (see _glob_program_names); a substitution makes it unknown.
        for x in words_alt:
            for g in _glob_program_names(x):
                if g not in names:
                    names.append(g)
        unknown = alts is None or (len(a) > 0 and _substitution_program(a[0], a[1:]))
        heads.append((a, names[0], names, unknown, _segment_dir(known, d)))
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
                # PowerShell writers: Add-Content $PROFILE, Set-Content -Path $PROFILE, Out-File -Append $PROFILE.
                elif heads[j][1] in _PS_WRITERS and not w.startswith("-") and i > 0:
                    target = w
                if target is not None:
                    # A relative file is read from the folder an earlier cd, pushd or env -C moved to.
                    alts = _brace_alts(_rc_from_cwd(heads[j][4], target))
                    if alts is None or any(_is_rc_path(t) or _rc_glob_matches(t) for t in alts):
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
            if _is_block_device(t):
                return "disk_overwrite"
    # A download saved straight onto a block device: curl -o /dev/sda, curl -o/dev/sda, wget -O/dev/sda, --output=/dev/sda.
    for (words, _sep), h in zip(pipe, heads, strict=True):
        if any(n in _DOWNLOADERS for n in h[2]):
            for t in _download_targets(words):
                if _is_block_device(t):
                    return "disk_overwrite"
    return None


# Most backtick substitutions read from a changed folder in one command line; past it the line is refused.
_MAX_TICK_READS = 200


class _PrintedTooLong(Exception):
    """The text a printf prints is longer than the checks read: the line is refused."""


def _printed_text(words: List[str]) -> Optional[str]:
    """The text an echo or printf prints, or None when the words are not one of them."""
    a = _unwrap_dir(_strip_redirects(words))[0]
    if not a:
        return None
    name = _program_name(a[0])
    rest = a[1:]

    def unescape(s: str) -> str:
        return s.replace("\\n", "\n").replace("\\t", " ").replace("\\r", "")

    if name == "echo":
        while rest and re.match(r"^-[neE]+\Z", rest[0]):
            rest = rest[1:]
        return unescape(" ".join(rest))
    if name != "printf":
        return None
    if rest and rest[0] == "--":
        rest = rest[1:]
    if not rest:
        return None
    fmt = rest[0]
    args = rest[1:]
    if "%" not in fmt:
        return unescape(fmt)
    # The format is used again until the arguments are used up, as printf does. No argument is dropped: past _MAX_CHARS of
    # printed text the line is refused (_PrintedTooLong), not cut.
    out: List[str] = []
    size = 0
    n = 0

    def take(_m: "re.Match[str]") -> str:
        nonlocal n
        if n < len(args):
            n += 1
            return args[n - 1]
        return ""

    while True:
        before = n
        piece = re.sub(r"%[-+ #0-9.]*[sbqdi]", take, fmt).replace("%%", "%")
        size += len(piece)
        if size > _MAX_CHARS:
            raise _PrintedTooLong()
        out.append(piece)
        # A format with no conversion uses no argument: printf prints it once.
        if n >= len(args) or n == before:
            break
    return unescape("".join(out))


def _reads_program_from_stdin(words: List[str]) -> bool:
    """A shell that reads its program from stdin (no -c, -n or script file; -s or - given, or no operand)."""
    a = _unwrap_dir(_strip_redirects(words))[0]
    if not a or _program_name(a[0]) not in _SHELLS:
        return False
    rest = a[1:]
    if any(re.match(r"^-[A-Za-z]*[cn][A-Za-z]*\Z", w) for w in rest):
        return False
    files = [w for w in rest if not w.startswith("-")]
    return not files or "-s" in rest or "-" in rest


def _check_printed_to_shell(pipe: List[List[Tuple[List[str], Optional[str]]]], depth: int, known: Any, rc: int) -> Optional[str]:
    """echo 'CMD' | sh, printf '...' | bash -s: the text printed is the program the shell reads, so it is read like a sh -c string."""
    for j in range(1, len(pipe)):
        if not _reads_program_from_stdin(pipe[j][0][0]):
            continue
        try:
            text = _printed_text(pipe[j - 1][0][0])
        except _PrintedTooLong:
            return _OVERFLOW
        if text is None or text.strip() == "":
            continue
        if _download_subst(text):
            return "pipe_to_shell"
        if depth >= _MAX_DEPTH:
            return _OVERFLOW
        hit = _analyze(text, depth + 1, known, rc=rc)
        if hit:
            return hit
    return None


def _check_download_content(text: str) -> Optional[str]:
    """A download used as the content of a command: echo "$(curl URL)" >> ~/.bashrc, echo "$(curl URL)" | tee -a ~/.zshrc,
    echo "$(curl URL)" | sh, cat <(curl URL) >> ~/.bashrc, Add-Content $PROFILE (iwr URL).Content. Read one command at a time
    (the line is cut at ; && || and line breaks)."""
    has_subst = _download_subst(text)
    has_ps_writer = bool(_PS_WRITER_RE.search(text) and _PS_PROFILE_RE.search(text))
    if not has_subst and not has_ps_writer:
        return None
    for piece in re.split(r";|\r?\n|&&|\|\|", text):
        if has_subst and _download_subst(piece):
            if _PIPE_TO_STDIN_SHELL_RE.search(piece):
                return "pipe_to_shell"
            for rx in (_RC_REDIRECT_RE, _RC_TEE_RE):
                for m in rx.finditer(piece):
                    alts = _brace_alts(m.group(1))
                    if alts is None or any(_is_rc_path(a) or _rc_glob_matches(a) for a in alts):
                        return "rc_download"
        if has_ps_writer and _PS_WRITER_RE.search(piece) and _PS_PROFILE_RE.search(piece) and _PS_DL_WORD_RE.search(piece):
            return "rc_download"
    return None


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


# The variables a child shell string starts with while it is read (X=~ sh -c 'rm -rf $X') are _LINE.ambient: set only
# around the _check_simple call of a command that has assignments in front of it, and copied by the _check_segments of
# that string.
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
    segs: List[Tuple[List[str], Optional[str]]], depth: int, cwd0: Any = None, rc: int = 0
) -> Optional[str]:
    """The commands of a line, in order. bash and sh split the value of an unquoted variable on blanks (X="/tmp /etc"; rm -rf $X
    is two paths); zsh keeps it as one word (X="C:/Program Files"; rm -rf $X is one folder). The text does not say which shell
    runs it, so a line where this makes a difference is read once each way, and either reading can refuse it."""
    line = {"splits": False}
    hit = _check_segments_as(segs, depth, cwd0, rc, True, line)
    return hit if hit or not line["splits"] else _check_segments_as(segs, depth, cwd0, rc, False, line)


def _check_segments_as(
    segs: List[Tuple[List[str], Optional[str]]], depth: int, cwd0: Any, rc: int, split: bool, line: Dict[str, bool]
) -> Optional[str]:
    """One reading of the line: with split, an unquoted variable is split on blanks, and line["splits"] is set when a value was.
    cwd0 is the folder a cd or pushd earlier in the same command line moved to (None = unknown). A cd inside a pipeline or a background command runs in a subshell and does not count."""
    pipe: List[List[Tuple[List[str], Optional[str]]]] = []  # for each command of the pipeline, its readings
    known = cwd0  # the folder reached so far: a _Folder, _CWD_LOST, or None when unknown
    # A ( group runs in a subshell: a cd inside it does not move the folder of what follows the ). Each "(" saves the folder.
    groups: List[Any] = []
    raws = getattr(segs, "raws", None)
    opens = getattr(segs, "opens", None)
    dollars = getattr(segs, "dollars", None)
    ticks = 0
    dqs = getattr(segs, "dqs", None)
    ambient: Optional[_Vars] = getattr(_LINE, "ambient", None)
    var_scope = ambient.copy() if ambient is not None else _Vars()
    for idx, (words0, sep) in enumerate(segs):
        # Literal variables assigned earlier on the line are filled in (X=curl; $X url | sh). A variable an assignment may
        # not have changed (after &&, in an if, ...) holds each of its values, and every reading is checked.
        readings = var_scope.apply(words0, sep, opens[idx] if opens else 0, dollars[idx] if split and dollars else None)
        if var_scope.splits:
            line["splits"] = True
        if var_scope.overflow:
            return _OVERFLOW
        # A brace list in a word is also read the way the shell expands it: each alternative a word of its own ({curl,-o,F,URL}).
        # When there are too many words to list, a command that may run a program these rules read is refused (unless a rule
        # names it first), not read only as written.
        unlisted = False
        flats = []
        for w in readings:
            f = _flat_brace_words(w)
            if f is _BRACE_OVER:
                unlisted = unlisted or _brace_words_read(w)
            elif f is not None:
                flats.append(f)
        if flats:
            readings = list(readings) + flats
        if sep == "(" and len(groups) < _MAX_SEGMENTS:
            groups.append(known)
        for w1 in readings:
            # An assignment in front of the command is part of what a child shell it starts reads.
            pre = _prefix_scope(var_scope, w1, dqs[idx] if dqs and idx < len(dqs) else "")
            if isinstance(pre, str):  # _OVERFLOW
                return _OVERFLOW
            outer = getattr(_LINE, "ambient", None)
            if pre is not None:
                _LINE.ambient = pre
            try:
                hit = _check_simple(w1, depth, known, rc)
            finally:
                _LINE.ambient = outer
            if hit:
                return hit
        if unlisted:
            return _OVERFLOW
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
                body_hit = _shadow_read(body, depth, known, False, rc) if body.strip() else None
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
            hit_text = _check_printed_to_shell(pipe, depth, known, rc) if len(pipe) > 1 else None
            if hit_text:
                return hit_text
            hit2 = _check_pipeline_readings(pipe, known, rc)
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
    return _check_pipeline_readings(pipe, known, rc) if pipe else None


# The most process substitutions with a brace list that one line may hold; past it the line is refused, not read.
_MAX_PROC_SUBST_READS = 16
_MAX_PROC_SUBST_WORDS = 256
_PROC_SUBST_OVER: List[str] = []


def _proc_subst_flat_words(words: List[str]) -> Optional[List[str]]:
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
        flat = _proc_subst_flat_words(body.split())
        if flat is None:
            continue
        if flat is _PROC_SUBST_OVER:
            return _OVERFLOW
        read = text[:at] + "<(" + " ".join(flat) + (")" if depth == 0 else "") + text[end:]
        if _SOURCE_DOWNLOAD_RE.search(read) or _SHELL_STDIN_DOWNLOAD_RE.search(read):
            return "pipe_to_shell"


def _ps_statements(text: str) -> List[str]:
    """Cut at ; and line breaks, but not inside quotes or parentheses (a URL such as ?x=1;y=2 in DownloadString('...')).
    An unbalanced quote or parenthesis only merges statements, which can block more, never less."""
    out: List[str] = []
    depth = 0
    quote = ""
    start = 0
    for i, c in enumerate(text):
        if quote:
            if c == quote:
                quote = ""
            continue
        if c in ("'", '"'):
            quote = c
        elif c == "(":
            depth += 1
        elif c == ")":
            if depth > 0:
                depth -= 1
        elif c in (";", "\n") and depth == 0:
            # A line break right after a pipe (spaces, tabs or \r in between) continues the pipeline: PowerShell reads the next line as its next stage.
            if c == "\n":
                j = i - 1
                while j >= start and text[j] in " \t\r":
                    j -= 1
                if j >= start and text[j] == "|":
                    continue
            out.append(text[start:i])
            start = i + 1
    out.append(text[start:])
    return out


def _ps_download_to_iex(text: str) -> bool:
    """A PowerShell download whose output a later stage of the same pipeline runs with iex (iwr URL | iex,
    irm URL | Out-String | iex, iwr URL | % { iex $_ }). Read one statement at a time (the text is cut at ; and line
    breaks outside quotes and parentheses): the first download of the statement, then its first pipe, then an iex that starts a command after it. There
    is no limit on how far apart they are, and every step is one linear scan."""
    for stmt in _ps_statements(text):
        m = _PS_DL_START_RE.search(stmt)
        if not m:
            continue
        p = stmt.find("|", m.end())
        if p >= 0 and _PS_IEX_STAGE_RE.search(stmt, p):
            return True
    return False


def _analyze(cmd: str, depth: int = 0, known: Any = None, requoted: bool = False, rc: int = 0) -> Optional[str]:
    """The line, then each other reading of it (${IFS} as a space, cmd carets removed): a reading only adds blocks."""
    hit = _analyze_text(cmd, depth, known, requoted, rc)
    if hit or requoted:
        return hit
    text = str(cmd)
    if len(text) > _MAX_CHARS:
        return hit
    for reading in _folded_readings(text):
        h = _analyze_text(reading, depth, known, False, rc)
        if h:
            return h
    return hit


def _shadow_read(cmd: str, depth: int, known: Any, requoted: bool, rc: int) -> Optional[str]:
    """_analyze() for a reading of the quoted substitutions that another reader also covers: the requoted line and the
    same-level bodies of "$( )" (_requote_substitutions, _dq_subst_bodies). _quoted_subst_bodies does not run inside it:
    it reads those bodies from the original line (with the assignments and folder changes before them), so each body is
    read by it, and counted against the line's budget, once."""
    _LINE.qs_skip = getattr(_LINE, "qs_skip", 0) + 1
    try:
        return _analyze(cmd, depth, known, requoted, rc)
    finally:
        _LINE.qs_skip -= 1


def _analyze_text(cmd: str, depth: int = 0, known: Any = None, requoted: bool = False, rc: int = 0) -> Optional[str]:
    text = str(cmd)
    if len(text) > _MAX_CHARS:
        return _OVERFLOW
    # Command substitutions inside double quotes, with the assignments and folder changes before them (read further
    # below). One that cannot be read (not closed, past the line's budget) refuses the line before any other reading.
    q_scan: Optional[Tuple[List[str], bool]] = None
    if ("$(" in text or "`" in text) and not getattr(_LINE, "qs_skip", 0):
        q_scan = _quoted_subst_bodies(text)
        if q_scan[1]:
            return _OVERFLOW
    # A requote too deep to rewrite: the line is refused at the end unless another reading names a rule first.
    deferred = False
    # The same command with the quotes of its substitutions escaped (see _requote_substitutions), read at the same depth.
    if not requoted and "$(" in text and '"' in text:
        fixed = _requote_substitutions(text)
        if fixed is None:
            deferred = True
        elif fixed != text:
            fixed_hit = _shadow_read(fixed, depth, known, True, rc)
            if fixed_hit:
                return fixed_hit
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
        _subst_download_runs(text, bare)
        or _ps_download_to_iex(ps_bare)
        or _PS_CALL_RE.search(ps_bare)
    ):
        return "pipe_to_shell"
    content_hit = _check_download_content(text)
    if content_hit:
        return content_hit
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
            body_hit = _shadow_read(body, depth, known, False, rc) if body.strip() else None
            if body_hit:
                return body_hit
    # A command substitution inside double quotes runs its text as commands ("$(rm ...)"): each one is read like a command of its
    # own, and the same decision applies to the whole line. One that cannot be read (not closed, nested too deep, too many) is refused.
    if q_scan is not None:
        q_bodies = q_scan[0]
        if q_bodies and depth >= _MAX_DEPTH:
            return _OVERFLOW
        for q_body in q_bodies:
            q_hit = _analyze(q_body, depth + 1, known, rc=rc)
            if q_hit:
                return q_hit
    # POSIX reading: an unquoted backslash escapes the next character and is removed (r\m, cu\rl, .bash\rc). The Windows
    # reading above keeps it as a path separator and runs first, so this one only adds blocks: any rule it hits counts.
    if "\\" in text:
        posix_hit = _check_segments(_segments_of(text, True)[0], depth, known, rc)
        if posix_hit:
            return posix_hit
    # A command substitution as the program of a command ($(echo curl) URL | sh): read again with the program as a placeholder
    # that stands for any program. Like the readings below, this one only adds blocks, for the two download rules.
    if "$(" in text:
        subst_folded = _fold_command_subst(text)
        if subst_folded is None:
            return _OVERFLOW
        if subst_folded != text:
            program_hit = _analyze(subst_folded, depth, known, True, rc)
            if program_hit in ("pipe_to_shell", "rc_download"):
                return program_hit
    # ANSI-C quoting: bash reads $'\x63url' as curl, and the locale form $"..." as "...". The words are decoded
    # the way bash does, then read again with every rule; as above, this reading only adds a block. A limit hit while
    # reading the decoded text (a long variable expansion before it, too many commands) is a refusal too: it is never
    # dropped, or the text inside the quotes would go unread.
    if "$'" in text or '$"' in text:
        ansi_segs, ansi_truncated = _segments_of(_decode_ansi_c(text), True)
        ansi_hit = _check_segments(ansi_segs, depth, known, rc)
        if ansi_hit:
            return ansi_hit
        if ansi_truncated:
            return _OVERFLOW
    # Fail closed: never allow a line whose tail was not read, or one whose substitutions were too deep to rewrite.
    return _OVERFLOW if truncated or deferred else None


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
    # A command that is not text (None, bytes, a number, a list...) was never read, so it is refused, not allowed.
    # The real type decides, never isinstance(), which asks the object for __class__ (a spoofed one passes as str).
    # A subclass of str is read through its built-in storage, so no code of its own runs.
    # Unicode white space is folded to a plain space first, as the Node.js check does.
    if type(command) is str:
        hit = _analyze_line(command.translate(_UNICODE_SPACES))
    elif issubclass(type(command), str):
        hit = _analyze_line(str.translate(str.__str__(command), _UNICODE_SPACES))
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
