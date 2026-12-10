"""Progress for a long scan, shown only when stderr is a terminal that can overwrite a line (not TERM=dumb).

Nothing is written anywhere else, and never to stdout, so JSON, github and piped output stay as they were.
The npm package prints the same wording (lib/scan-progress.js).
"""
import os
import sys
import time
from typing import Any, Callable, Optional

_INTERVAL_S = 0.2


def _enabled(stream: Any) -> bool:
    isatty = getattr(stream, "isatty", None)
    try:
        tty = bool(isatty and isatty())
    except (OSError, ValueError):
        tty = False
    return tty and os.environ.get("TERM") != "dumb"


class ScanProgress:
    """Progress writer for one scan. Every method does nothing when stderr is not a terminal."""

    def __init__(self, stream: Any = None, clock: Optional[Callable[[], float]] = None) -> None:
        self._stream = stream if stream is not None else sys.stderr
        self._clock = clock or time.monotonic
        self._on = _enabled(self._stream)
        self._started = self._clock()
        self._last = float("-inf")
        self._width = 0

    def _write(self, text: str) -> None:
        try:
            self._stream.write(text)
            self._stream.flush()
        except (OSError, ValueError):
            self._on = False

    def _show(self, text: str) -> None:
        pad = " " * (self._width - len(text)) if self._width > len(text) else ""
        self._width = len(text)
        self._write("\r" + text + pad)

    def searching(self) -> None:
        if self._on:
            self._show("Looking for files to scan...")

    def update(self, done: int, total: int, findings: int) -> None:
        if not self._on:
            return
        now = self._clock()
        if now - self._last < _INTERVAL_S:
            return
        self._last = now
        self._show(f"Scanning: {done} of {total} files, {findings} finding(s)")

    def finish(self, scanned: int, findings: int) -> None:
        if not self._on:
            return
        if self._width:
            self._write("\r" + " " * self._width + "\r")
        self._width = 0
        self._write(f"Scanned {scanned} file(s), {findings} finding(s) in {self._clock() - self._started:.1f} s\n")
