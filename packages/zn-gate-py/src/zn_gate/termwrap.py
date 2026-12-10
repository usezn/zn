"""Wrap long human-readable lines to the terminal width, only on a terminal.

Same rules as wrapText in the npm package (lib/term.js): lines that fit, and
everything written to a pipe or file, are left exactly as they are; words are
never split; text between backticks, a command that follows "run" and anything
passed through keep() stay on one line. Never use it on JSON.
"""

from __future__ import annotations

import re
import shutil
from typing import Any, List

KEEP = "\ue000"  # stands for a space that wrap_text must not break at
MIN_WIDTH = 40
_ANSI = re.compile(r"\x1b\[[0-9;]*m")
_BACKTICKS = re.compile(r"`[^`]*`")
_COMMAND = re.compile(
    r"(?<=\brun )(?:npx|npm|uvx|pipx|pip3?|python3?|zn-gate)(?: [^ ]+)*?(?= to | and | or | in | then |[.,;:](?: |$)|$)"
)
_GAP = re.compile(r"^ *\S+(?: \S+)*? {2,}(?=\S)")


def keep(text: str) -> str:
    """Keep a path or command on one line: wrap_text never breaks at the spaces in it."""
    return str(text).replace(" ", KEEP)


def _width_of(text: str) -> int:
    return len(_ANSI.sub("", text))


def _wrap_line(line: str, width: int) -> str:
    plain = line.replace(KEEP, " ")
    if _width_of(plain) <= width:
        return plain
    text = _BACKTICKS.sub(lambda m: m.group(0).replace(" ", KEEP), line)
    text = _COMMAND.sub(lambda m: m.group(0).replace(" ", KEEP), text)
    indent = len(text) - len(text.lstrip(" "))
    gap = _GAP.match(text)
    head = len(gap.group(0)) if gap and len(gap.group(0)) <= width // 2 else indent
    words = [w for w in text[head:].split(" ") if w != ""]
    lines: List[str] = []
    cur = text[:head]
    empty = True
    for w in words:
        word = w.replace(KEEP, " ")
        # A word that cannot fit even on a fresh line (a long path) stays where it is.
        if not empty and _width_of(cur) + 1 + _width_of(word) > width and head + _width_of(word) <= width:
            lines.append(cur)
            cur = " " * head
            empty = True
        cur += ("" if empty else " ") + word
        empty = False
    lines.append(cur)
    return "\n".join(lines)


def terminal_columns(stream: Any) -> int:
    """The width of the terminal behind `stream` (COLUMNS or the terminal itself), 0 when it is not one."""
    try:
        if not (getattr(stream, "isatty", None) and stream.isatty()):
            return 0
        return shutil.get_terminal_size(fallback=(0, 0)).columns
    except (OSError, ValueError):
        return 0


def wrap_text(text: str, stream: Any) -> str:
    cols = terminal_columns(stream)
    if cols <= 0:
        return text.replace(KEEP, " ")
    width = max(MIN_WIDTH, cols)
    return "\n".join(_wrap_line(l, width) for l in text.split("\n"))
