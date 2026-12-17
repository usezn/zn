"""Safe reads of zn's own state files (Python twin of lib/safe-write.js in the npm package).

open_regular opens a file for reading without blocking and checks, once it is open, that it is a regular file. A named
pipe (FIFO), a socket or a device is never read: opening a pipe with no writer blocks for as long as nobody writes to it,
and a command that waits blocks the agent. A link to a regular file is still read (a relocated log is fine).
"""

from __future__ import annotations

import errno
import os
import stat
from typing import BinaryIO, Union


class NotRegularFileError(OSError):
    """The path is not a regular file (a pipe, a socket or a device)."""

    def __init__(self) -> None:
        super().__init__(0, "it is not a regular file")


class LinkError(OSError):
    """The path is a symlink or has more than one name (a hard link)."""

    def __init__(self, message: str) -> None:
        super().__init__(0, message)


class ForeignOwnerError(OSError):
    """The file belongs to another user."""

    def __init__(self, message: str) -> None:
        super().__init__(0, message)


def check_append_target(st: os.stat_result, path: str) -> None:
    """Checks an open file's fstat result before appending: must be a regular file with a single
    directory entry (not hard-linked) and owned by the current effective user on POSIX."""
    if not stat.S_ISREG(st.st_mode):
        raise NotRegularFileError()
    # Windows NTFS reports hard-link counts on fstat as well.
    if st.st_nlink > 1:
        raise LinkError(f"{path} has more than one name (a hard link), so zn-gate did not write it.")
    geteuid = getattr(os, "geteuid", None)
    if callable(geteuid) and st.st_uid != geteuid():
        raise ForeignOwnerError(f"{path} belongs to another user, so zn-gate did not write it.")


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


def append_line_safe(path: Union[str, os.PathLike[str]], text: str, *, mode: int = 0o600) -> None:
    """Appends `text` to `path` (created `mode`) only when it is a regular file owned by the
    current user with a single name. Follows no symlink and never blocks on a FIFO."""
    path_str = os.fspath(path)
    flags = (
        os.O_WRONLY
        | os.O_APPEND
        | os.O_CREAT
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_BINARY", 0)
    )
    try:
        fd = os.open(path_str, flags, mode)
    except OSError as e:
        if e.errno == errno.ELOOP:
            raise LinkError(f"{path_str} is a link, so zn-gate did not write it.") from e
        if e.errno == getattr(errno, "ENXIO", -1):
            raise NotRegularFileError() from e
        raise
    try:
        st = os.fstat(fd)
        check_append_target(st, path_str)
        data = text.encode("utf-8")
        view = memoryview(data)
        while view:
            n = os.write(fd, view)
            view = view[n:]
    finally:
        os.close(fd)
