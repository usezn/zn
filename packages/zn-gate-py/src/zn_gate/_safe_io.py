"""Safe reads of zn's own state files (Python twin of lib/safe-write.js in the npm package).

open_regular opens a file for reading without blocking and checks, once it is open, that it is a regular file. A named
pipe (FIFO), a socket or a device is never read: opening a pipe with no writer blocks for as long as nobody writes to it,
and a command that waits blocks the agent. A link to a regular file is still read (a relocated log is fine).
"""

from __future__ import annotations

import os
import stat
from typing import BinaryIO


class NotRegularFileError(OSError):
    """The path is not a regular file (a pipe, a socket or a device)."""

    def __init__(self) -> None:
        super().__init__(0, "it is not a regular file")


def _open_nonblocking(path: str, flags: int) -> int:
    return os.open(path, flags | getattr(os, "O_NONBLOCK", 0))


def open_regular(path: str) -> BinaryIO:
    """Opens `path` for binary reading. Raises FileNotFoundError like open(), IsADirectoryError for a folder and
    NotRegularFileError for anything else that is not a regular file."""
    f = open(path, "rb", opener=_open_nonblocking)
    try:
        if not stat.S_ISREG(os.stat(f.fileno()).st_mode):  # fstat of the open file
            raise NotRegularFileError()
    except BaseException:
        f.close()
        raise
    return f
