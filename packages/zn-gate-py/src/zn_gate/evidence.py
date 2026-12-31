"""
Cryptographic Evidence Engine for zn-gate-py.
Maintains a tamper-evident SHA-256 hash-chained audit ledger at ~/.zn/evidence.jsonl (or in the folder ZN_HOME names).
Pure Python stdlib. Zero external dependencies.
"""

from __future__ import annotations

import errno
import hashlib
import json
import math
import os
import random
import re
import secrets
import stat
import sys
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, TextIO, Tuple


def _redact(text: str) -> str:
    from .rules import mask_token_runs, redact_secrets  # local import avoids import cycles
    return mask_token_runs(redact_secrets(text)[0])

_PREVIEW_MAX_DEPTH = 64
# The preview keeps 120 characters, so only the start of the payload is redacted for it (see PREVIEW_REDACT_CHARS
# in lib/evidence.js): 64 KB leaves room for a long secret that starts in the first 120 characters (a private
# key block) to be matched whole, and keeps the work bounded however large the payload is.
_PREVIEW_REDACT_CHARS = 64 * 1024


def _redacted_json_head(value: Any) -> str:
    """The compact JSON of a parsed value with the secrets of its string values redacted one value at a time (a
    value that starts a string is read from its own start), built only as far as the preview needs: the walk goes
    in serialisation order and stops once the text is longer than _PREVIEW_REDACT_CHARS, and a string is cut to
    what is left of that budget before it is redacted. Nesting deeper than 64 levels is cut."""
    from .rules import redact_named_value, redact_secrets  # local import avoids import cycles
    out: List[str] = []
    size = 0

    def push(t: str) -> None:
        nonlocal size
        out.append(t)
        size += len(t)

    def dump(v: Any) -> str:
        return json.dumps(v, separators=(",", ":"), ensure_ascii=False)

    def walk(v: Any, depth: int, name: str = "") -> None:
        if isinstance(v, str):
            room = max(_PREVIEW_REDACT_CHARS - size, 0)
            part = v[:room] if len(v) > room else v
            # A value that its name makes a secret is masked whole, not only the keys inside it.
            push(dump(redact_named_value(name, part) or redact_secrets(part)[0]))
        elif isinstance(v, (list, tuple, dict)):
            if depth >= _PREVIEW_MAX_DEPTH:
                push('"[REDACTED_TOO_DEEP]"')
            elif isinstance(v, dict):
                push("{")
                first = True
                for k, item in v.items():
                    if size > _PREVIEW_REDACT_CHARS:
                        break
                    if not first:
                        push(",")
                    first = False
                    # The key as json.dumps writes it, cut to what is left of the budget first (a longer key
                    # already fills the budget).
                    room = max(_PREVIEW_REDACT_CHARS - size, 0)
                    if isinstance(k, str) and len(k) > room:
                        k = k[:room]
                    push(dump({k: 0})[1:-3] + ":")
                    walk(item, depth + 1, k if isinstance(k, str) else "")
                push("}")
            else:
                push("[")
                for i, item in enumerate(v):
                    if size > _PREVIEW_REDACT_CHARS:
                        break
                    if i:
                        push(",")
                    walk(item, depth + 1)
                push("]")
        else:
            push(dump(v))

    walk(value, 0)
    return "".join(out)


def _preview_of(raw_payload: Any, payload_str: str) -> str:
    """The preview of a payload (see previewForPayload in lib/evidence.js): the values are redacted before the
    payload is written out as JSON (an object payload always, a payload that is JSON text when that finds more),
    and the written text is redacted again as a whole. Only the start of the payload is read (the preview keeps
    120 characters), so a large tool output is not scanned or copied a second time."""
    direct = _redact(payload_str[:_PREVIEW_REDACT_CHARS]) or ""
    source: Optional[str] = None
    is_obj = isinstance(raw_payload, (dict, list))
    try:
        if is_obj:
            source = _redacted_json_head(raw_payload)
        elif (isinstance(raw_payload, str) and len(payload_str) <= _PREVIEW_REDACT_CHARS
              and re.match(r"\s*[{[]", payload_str)):
            source = _redacted_json_head(json.loads(payload_str))
    except (ValueError, TypeError, RecursionError):
        source = None
    if source is None:
        return direct
    walked = _redact(source[:_PREVIEW_REDACT_CHARS]) or ""
    return walked if is_obj or walked.count("[REDACTED_") > direct.count("[REDACTED_") else direct


from ._safe_io import open_regular  # noqa: E402
from .stats import zn_home  # noqa: E402  (one rule for the state folder: ~/.zn or ZN_HOME)

ZN_DIR = zn_home()
EVIDENCE_FILE = os.path.join(ZN_DIR, "evidence.jsonl")
GENESIS_HASH = "0" * 64


def _ensure_dir(file_path: str) -> None:
    # The ledger directory is private to the user (POSIX; the mode is ignored on Windows).
    # mkdir's mode is masked by the umask, and a new folder under a setgid parent (a shared TMPDIR, for one)
    # inherits the setgid bit. chmod sets the exact mode afterwards, and 0700 clears that bit.
    dirname = os.path.dirname(file_path)
    if not dirname or os.path.exists(dirname):
        return
    # Create the missing folders one at a time, top down, so each one this call creates ends 0700.
    # A folder that already existed is never touched.
    missing = []
    cur = dirname
    while cur and not os.path.exists(cur):
        missing.append(cur)
        nxt = os.path.dirname(cur)
        if nxt == cur:
            break
        cur = nxt
    for folder in reversed(missing):
        try:
            os.mkdir(folder, 0o700)
        except FileExistsError:
            continue
        if os.name == "posix":
            os.chmod(folder, 0o700)


def _open_ledger_fd(file_path: str, create: bool = True) -> int:
    """Opens the ledger once for reading and appending (O_APPEND: every write lands at the end) and
    returns the descriptor. New files are created 0600 and an existing file that is readable by
    others is restricted to 0600 (POSIX only), through the descriptor. A pipe or a device at the
    path is refused, not written. With create=False the file is never created (FileNotFoundError if
    it is missing). With create=True it is created exclusively. The caller closes the descriptor."""
    # O_BINARY (Windows only): no \n -> \r\n translation, so the ledger and its exports are the same bytes everywhere.
    # O_NONBLOCK, then a check: a pipe or a device at the log path is refused, not written.
    # O_NOFOLLOW (Linux, macOS): a symlink planted at the log path is refused, not followed. Windows has no
    # such flag (getattr gives 0 there), so the open stays as it was. (O_CREAT | O_EXCL never follows one either.)
    flags = (os.O_RDWR | os.O_APPEND | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
             | getattr(os, "O_NOFOLLOW", 0))
    if create:
        flags |= os.O_CREAT | os.O_EXCL
    try:
        fd = os.open(file_path, flags, 0o600)
    except OSError as e:
        if e.errno in (errno.ELOOP, getattr(errno, "EMLINK", -1)):
            raise _symlink_error(file_path) from None
        raise
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise EvidenceLedgerError("Cannot write the evidence log: it is not a regular file")
        if os.name == "posix" and st.st_mode & 0o077:
            os.fchmod(fd, 0o600)
        return fd
    except BaseException:
        os.close(fd)
        raise


def _symlink_error(file_path: str) -> OSError:
    return OSError(
        errno.ELOOP,
        f"{file_path} is a symbolic link, and zn does not write the evidence log through a link. "
        "Remove the link and zn creates a regular log there",
    )


def _refuse_symlinked_log(file_path: str) -> None:
    """Early, friendly check; the O_NOFOLLOW open in _open_ledger_fd is what enforces it."""
    if os.path.islink(file_path):
        raise _symlink_error(file_path)


def _open_for_append(file_path: str) -> TextIO:
    """Opens the ledger for appending. New files are created 0600 and an existing
    file that is readable by others is restricted to 0600 (POSIX only). If the file is
    not empty and its last byte is not a newline, a newline is written first so the next
    record starts its own line (the caller holds the write lock)."""
    try:
        fd = _open_ledger_fd(file_path, create=False)
    except FileNotFoundError:
        try:
            fd = _open_ledger_fd(file_path)
        except FileExistsError:
            # The file appeared between the two opens: open it as it is, without creating.
            fd = _open_ledger_fd(file_path, create=False)
    try:
        st = os.fstat(fd)
        if st.st_size > 0:
            os.lseek(fd, st.st_size - 1, os.SEEK_SET)
            if os.read(fd, 1) != b"\n":
                os.write(fd, b"\n")  # O_APPEND: always lands at the end of the file
        return os.fdopen(fd, "a", encoding="utf-8", newline="")  # "\n" stays "\n"
    except BaseException:
        os.close(fd)
        raise


class EvidenceLedgerError(Exception):
    """The ledger exists but cannot be trusted or read (invalid bytes, a broken last line, an I/O error)."""


# A damaged log makes log_evidence skip its writes. The warning is shown on the first skipped
# write and again at most every WARN_INTERVAL seconds, so a long-running process (an MCP proxy
# that runs for a whole session) does not go quiet after one line.
WARN_INTERVAL = 300.0
_last_warn: Optional[float] = None
_WS = b" \t\r"  # the only whitespace trimmed around a line (the Node package does the same)


def recovery_hint(file_path: str = EVIDENCE_FILE) -> str:
    """Tells the user how to get logging going again after damage."""
    damaged = os.path.join(os.path.dirname(file_path), "evidence.damaged.jsonl")
    if os.name == "nt":
        cmd = f'move "{file_path}" "{damaged}"'
    else:
        cmd = f'mv "{file_path}" "{damaged}"'
    return (f"To start a new log and keep the old file for review, move it aside ({cmd}); "
            "the next event starts a new chain.")


def _read_ledger(file_path: str) -> Tuple[List[str], Dict[int, str]]:
    """Reads the ledger as raw bytes and decodes it line by line.
    Returns (lines, bad) where lines are the non-empty lines (undecodable bytes replaced) and
    bad maps a 0-based line index to the reason that line is not valid UTF-8.
    Raises EvidenceLedgerError when the file cannot be read."""
    try:
        with open_regular(file_path) as f:
            raw = f.read()
    except OSError as e:
        raise EvidenceLedgerError(f"Cannot read the evidence log: {e.strerror or e}") from e
    lines: List[str] = []
    bad: Dict[int, str] = {}
    for chunk in raw.split(b"\n"):
        chunk = chunk.strip(_WS)
        if not chunk:
            continue
        try:
            lines.append(chunk.decode("utf-8"))
        except UnicodeDecodeError as e:
            bad[len(lines)] = f"Invalid UTF-8 bytes at line {len(lines) + 1} (byte {e.start}): the log was corrupted or modified."
            lines.append(chunk.decode("utf-8", errors="replace"))
    return lines, bad


def _read_last_line(file_path: str) -> Optional[bytes]:
    """Returns the last non-empty line as bytes (None for an empty or whitespace-only file),
    reading only the end of the file."""
    try:
        with open_regular(file_path) as f:
            return _last_line_of_fd(f.fileno())
    except OSError as e:
        raise EvidenceLedgerError(f"Cannot read the evidence log: {e.strerror or e}") from e


def _read_exact(fd: int, offset: int, length: int) -> bytes:
    os.lseek(fd, offset, os.SEEK_SET)
    chunks: List[bytes] = []
    while length > 0:
        part = os.read(fd, length)
        if not part:
            break
        chunks.append(part)
        length -= len(part)
    return b"".join(chunks)


def _last_line_of_fd(fd: int) -> Optional[bytes]:
    """The last non-empty line of the file behind an open descriptor (None for an empty or
    whitespace-only file). Raises OSError."""
    size = os.fstat(fd).st_size
    window = 65536
    while True:
        start = max(0, size - window)
        buf = _read_exact(fd, start, size - start).rstrip(b" \t\r\n")
        if buf:
            nl = buf.rfind(b"\n")
            if nl >= 0 or start == 0:
                return buf[nl + 1:].strip(_WS)
        elif start == 0:
            return None
        window *= 2


def _corrupt_result(total: int, index: int, error: str) -> Dict[str, Any]:
    return {"valid": False, "total": total, "verified": index, "broken_index": index, "error": error}


def get_last_hash(file_path: str = EVIDENCE_FILE) -> str:
    """Reads the record_hash of the last line in the ledger (only the end of the file is read).
    A missing or empty file is the start of a new chain (genesis). If the last line cannot be
    read or trusted this raises EvidenceLedgerError: it never falls back to genesis, which would
    silently restart the chain. Damage earlier in the file is for verify_evidence_ledger to find."""
    if not os.path.exists(file_path):
        return GENESIS_HASH
    return _hash_of_last_line(_read_last_line(file_path))


def _last_hash_of_fd(fd: int) -> str:
    """get_last_hash for a ledger that is already open: reads through the same descriptor the
    record is then appended to, so the file read and the file written cannot be two different
    files (a path swapped in between)."""
    try:
        last = _last_line_of_fd(fd)
    except OSError as e:
        raise EvidenceLedgerError(f"Cannot read the evidence log: {e.strerror or e}") from e
    return _hash_of_last_line(last)


def _append_line_fd(fd: int, line: str) -> None:
    """Appends one line through the open descriptor. If the file is not empty and its last byte is
    not a newline, the newline goes out in the same write, so the record starts its own line."""
    size = os.fstat(fd).st_size
    prefix = b""
    if size > 0:
        os.lseek(fd, size - 1, os.SEEK_SET)
        if os.read(fd, 1) != b"\n":
            prefix = b"\n"
    view = memoryview(prefix + line.encode("utf-8"))
    while view:  # O_APPEND: every write lands at the end of the file
        view = view[os.write(fd, view):]


def _hash_of_last_line(last: Optional[bytes]) -> str:
    if last is None:
        return GENESIS_HASH
    try:
        last_rec = json.loads(last.decode("utf-8"))
    except UnicodeDecodeError as e:
        raise EvidenceLedgerError(f"Invalid UTF-8 bytes in the last line (byte {e.start}): the log was corrupted or modified.") from e
    except ValueError as e:
        raise EvidenceLedgerError(f"Malformed JSON in the last line: {e}") from e
    last_hash = last_rec.get("record_hash") if isinstance(last_rec, dict) else None
    if not isinstance(last_hash, str) or not _HASH_RE.fullmatch(last_hash):
        raise EvidenceLedgerError("The last record has no valid record_hash.")
    return last_hash


class EvidenceLockError(Exception):
    """The write lock stayed busy for LOCK_WAIT seconds."""


# Writers take an exclusive lock around "read the last hash + append", so two processes (for
# example two agents in the same project) cannot both chain onto the same record and fork the
# log. The lock is a sidecar file `<log>.lock` created with O_EXCL; the Node package uses the
# same file and the same rules, so the two exclude each other. A writer waits at most LOCK_WAIT
# seconds; if it cannot get the lock it skips the write (fail closed: the log is never written
# without the lock) and the caller goes on. A lock file older than LOCK_STALE seconds belongs to
# a process that died (or was suspended) and is broken. The lock holds its owner's token: a writer
# only deletes the lock while it is still its own, and checks that again just before it appends,
# so a writer that lost its lock to a takeover writes nothing.
LOCK_WAIT = 2.0
LOCK_STALE = 10.0
_WIN_BUSY = (errno.EACCES, errno.EPERM, errno.EBUSY)


def _read_lock_token(lock_path: str) -> Optional[str]:
    try:
        with open(lock_path, "r", encoding="utf-8") as f:
            return f.read()
    except OSError:
        return None


def _acquire_lock(lock_path: str, wait: float = LOCK_WAIT, stale_after: Optional[float] = None) -> str:
    """Takes the lock and returns this writer's token (pid + random bytes), which is written into
    the lock file. The token lets a writer tell its own lock from one taken over after it was
    considered stale: it only releases, and only appends, while the file still holds its token.
    stale_after: seconds after which a lock counts as stale (default LOCK_STALE); the checkpoint
    sidecar lock uses a longer window because its holder does more work."""
    # NaN, infinity or a negative wait would never time out (or time out at once): use the default.
    if not (isinstance(wait, (int, float)) and not isinstance(wait, bool)
            and math.isfinite(wait) and wait >= 0):
        wait = LOCK_WAIT
    deadline = time.monotonic() + wait
    token = f"{os.getpid()}:{secrets.token_hex(8)}"
    delay = 0.002
    missing = 0
    while True:
        try:
            fd = os.open(lock_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            try:
                os.write(fd, token.encode("ascii"))
            except BaseException:
                # The lock is ours: we created it a moment ago with O_EXCL. If the token cannot be
                # written (a full disk, ENOSPC), remove the empty lock again. Left behind, it makes
                # every later writer wait for it and report that another process is writing.
                try:
                    os.close(fd)
                finally:
                    _unlink_lock(lock_path)
                raise
            os.close(fd)
            return token
        except FileExistsError:
            pass
        except OSError as e:
            # On Windows a lock that is being deleted answers EPERM/EACCES instead of EEXIST. If the
            # lock is not there, the real problem is permissions: report it at once, do not wait.
            if not (os.name == "nt" and e.errno in _WIN_BUSY):
                raise
            if not os.path.exists(lock_path):
                # The lock may have been deleted a moment after the error; only a repeat means a
                # real permission problem.
                missing += 1
                if missing >= 5:
                    raise
                time.sleep(0.005)
                continue
            missing = 0
        if time.monotonic() >= deadline:
            raise EvidenceLockError("another process is writing to the log")
        stale = False
        try:
            # abs(): a lock dated in the future (clock moved back) is stale too.
            stale = abs(time.time() - os.stat(lock_path).st_mtime) > _stale_window(stale_after)
        except OSError:
            pass  # gone or unreadable: wait a moment and try again
        if stale and _break_stale_lock(lock_path, token, stale_after):
            continue
        time.sleep(delay + random.random() * delay)
        delay = min(delay * 2, 0.05)


def _stale_window(stale_after: Optional[float]) -> float:
    return LOCK_STALE if stale_after is None else stale_after


# Test seams: they let a test run code between two steps of the break protocol.
_test_hooks: Dict[str, Any] = {}


def _release_mutex(mutex: str, token: str) -> None:
    """The break mutex holds its owner's token, like the lock: a breaker only deletes the mutex
    while it is still its own. If it took longer than the stale window, another breaker may have
    reclaimed it and created a new one, and deleting by path would remove that one."""
    if _read_lock_token(mutex) == token:
        try:
            os.unlink(mutex)
        except OSError:
            pass


def _reclaim_stale_mutex(mutex: str, token: str, stale_after: Optional[float] = None) -> None:
    """A mutex older than the stale window belongs to a breaker that died. Move it aside first
    (never delete by the shared path: a new mutex may have been created since we looked), and put
    it back with link() if what we moved turns out to be fresh."""
    try:
        if abs(time.time() - os.stat(mutex).st_mtime) <= _stale_window(stale_after):
            return
        if _test_hooks.get("before_mutex_reclaim"):
            _test_hooks["before_mutex_reclaim"](mutex)
        aside = f"{mutex}-reclaim-{token.replace(':', '-')}"
        os.rename(mutex, aside)
        try:
            fresh = abs(time.time() - os.stat(aside).st_mtime) <= _stale_window(stale_after)
        except OSError:
            fresh = False
        if fresh:
            try:
                os.link(aside, mutex)
            except OSError:
                pass  # another mutex exists again: its owner checks its token
        try:
            os.unlink(aside)
        except OSError:
            pass
    except OSError:
        pass  # gone or busy: wait and retry


def _break_stale_lock(lock_path: str, token: str, stale_after: Optional[float] = None) -> bool:
    """Breaks a stale lock. Breakers take a short-lived `<log>.lock.break` mutex first and judge the
    lock stale again inside it: without it, a breaker that judged the old lock stale could rename
    away a fresh lock another writer had just created, and that writer would then see its lock
    "taken over" and drop its record. Returns True when the caller should retry at once."""
    mutex = lock_path + ".break"
    try:
        fd = os.open(mutex, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except OSError:
        # Another breaker is working. A mutex left by a dead process is removed after a while.
        _reclaim_stale_mutex(mutex, token, stale_after)
        return False
    try:
        os.write(fd, token.encode("utf-8"))
    except OSError:
        # Without the token this process cannot release the mutex. The mutex is ours (just created
        # with O_EXCL), so remove it and report the error instead of leaving an empty mutex behind.
        try:
            os.close(fd)
        finally:
            _unlink_lock(mutex)
        raise
    try:
        try:
            os.close(fd)
        except OSError:
            pass
        if _test_hooks.get("after_mutex_create"):
            _test_hooks["after_mutex_create"](mutex)
        # Inside the mutex only breakers touch a stale lock, and a fresh one cannot appear while
        # the stale file still exists, so what is judged stale here is still the stale file.
        stale = False
        try:
            stale = abs(time.time() - os.stat(lock_path).st_mtime) > _stale_window(stale_after)
        except OSError:
            pass  # gone
        if not stale:
            return True
        # Break it by renaming it away, then delete the renamed file. Never delete by the shared path.
        aside = f"{lock_path}.stale-{token.replace(':', '-')}"
        try:
            os.rename(lock_path, aside)
        except OSError:
            return False  # already gone, or busy on Windows: retry
        # Defense in depth: if what we moved is not stale after all, put it back with link()
        # (atomic, fails if a lock exists again) before deleting our copy.
        try:
            fresh = abs(time.time() - os.stat(aside).st_mtime) <= _stale_window(stale_after)
        except OSError:
            fresh = False
        if fresh:
            try:
                os.link(aside, lock_path)
            except OSError:
                pass  # a new lock exists: its owner checks its token
        try:
            os.unlink(aside)
        except OSError:
            pass
        _sweep_stale_leftovers(lock_path, stale_after)
        return True
    finally:
        if _test_hooks.get("before_mutex_release"):
            _test_hooks["before_mutex_release"](mutex)
        _release_mutex(mutex, token)


def _sweep_stale_leftovers(lock_path: str, stale_after: Optional[float] = None) -> None:
    """Leftovers `<log>.lock.stale-*` only exist when a process died between renaming a stale lock
    and deleting it. Remove a few old ones after a stale lock was broken; errors are ignored."""
    try:
        directory = os.path.dirname(lock_path) or "."
        prefix = os.path.basename(lock_path) + ".stale-"
        n = 0
        for name in os.listdir(directory):
            if not name.startswith(prefix):
                continue
            n += 1
            if n > 5:
                break
            try:
                p = os.path.join(directory, name)
                if abs(time.time() - os.stat(p).st_mtime) > _stale_window(stale_after):
                    os.unlink(p)
            except OSError:
                pass
    except OSError:
        pass


def _owns_lock(lock_path: str, token: str) -> bool:
    return _read_lock_token(lock_path) == token


def _unlink_lock(lock_path: str) -> None:
    # On Windows, deleting a file can fail for a moment while another process (a virus scanner, an
    # indexer) has it open. A lock that stays behind blocks every other writer until it goes stale,
    # so try again briefly before giving up. A missing file is fine.
    for i in range(40):
        try:
            os.unlink(lock_path)
            return
        except FileNotFoundError:
            return
        except OSError as e:
            if not (os.name == "nt" and e.errno in _WIN_BUSY) or i == 39:
                return
        time.sleep(0.005)


def _release_lock(lock_path: str, token: str) -> None:
    # Only remove the lock if it is still ours; after a takeover it belongs to someone else.
    # If the file is missing it may be renamed aside by a breaker that is about to put it back
    # (link-back): look again a few times, and delete it if it reappears with our token.
    for i in range(4):
        current = _read_lock_token(lock_path)
        if current == token:
            _unlink_lock(lock_path)
            return
        if current is not None:
            return
        if i < 3:
            time.sleep(0.005)


_LONE_SURROGATE = re.compile("[\ud800-\udfff]")
_HASH_RE = re.compile(r"[0-9a-f]{64}")


def _js_number(x: float) -> str:
    """The text JavaScript's Number toString gives for a finite non-integer float."""
    from decimal import Decimal

    sign, digit_tuple, exp = Decimal(repr(x)).as_tuple()
    assert isinstance(exp, int)  # a finite float, so never 'n', 'N' or 'F'
    all_digits = "".join(map(str, digit_tuple))
    digits = all_digits.rstrip("0") or "0"
    # Decimal point position: value = 0.<digits> * 10**n
    n = len(all_digits) + exp
    k = len(digits)
    if 0 < n <= 21:
        out = digits.ljust(n, "0") if k <= n else digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        out = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        out = digits[0] + ("." + digits[1:] if k > 1 else "") + "e" + ("-" if e < 0 else "+") + str(abs(e))
    return ("-" if sign else "") + out


def _serialize(record: Dict[str, Any], ascii_only: bool = False, js_numbers: bool = False) -> str:
    conf = record.get("confidence")
    swap = js_numbers and isinstance(conf, float) and math.isfinite(conf) and not conf.is_integer()
    if swap and isinstance(conf, float):
        # Serialize the confidence on its own and join the parts, so no text elsewhere in the
        # record (a preview that holds a marker, say) can be rewritten as the number.
        rest = {k: v for k, v in record.items() if k != "confidence"}
        keys = list(record.keys())
        at = keys.index("confidence")
        before = {k: rest[k] for k in keys[:at]}
        after = {k: rest[k] for k in keys[at + 1:]}
        def dump(d: Dict[str, Any]) -> str:
            return json.dumps(d, separators=(",", ":"), ensure_ascii=ascii_only)

        parts = [dump(before)[1:-1], '"confidence":' + _js_number(conf), dump(after)[1:-1]]
        text = "{" + ",".join(x for x in parts if x) + "}"
    else:
        text = json.dumps(record, separators=(",", ":"), ensure_ascii=ascii_only)
    return text if ascii_only else _LONE_SURROGATE.sub(lambda m: "\\u%04x" % ord(m.group()), text)


def _canonical(record: Dict[str, Any]) -> str:
    """Canonical serialization of a record for hashing: compact JSON with UTF-8 left as is, lone
    surrogates escaped and numbers written as JavaScript writes them (0.00001, not 1e-05), byte
    for byte what JSON.stringify gives in the Node package."""
    return _serialize(record, js_numbers=True)


def _canonical_ascii(record: Dict[str, Any]) -> str:
    """The older Python form (non-ASCII escaped as \\uXXXX) that earlier versions hashed.
    Verification accepts it so existing logs stay valid; new records use _canonical."""
    return _serialize(record, ascii_only=True)


def _canonical_forms(record: Dict[str, Any]) -> List[str]:
    """Every form a record may have been hashed in: the current one, the older Python forms
    (non-ASCII escaped as \\uXXXX; small numbers as Python writes them, 1e-05) and their mix.
    Verification accepts all of them so existing logs stay valid."""
    return [
        _serialize(record, js_numbers=True),
        _serialize(record),
        _serialize(record, ascii_only=True),
        _serialize(record, ascii_only=True, js_numbers=True),
    ]


_last_write_warn: Optional[float] = None


def log_evidence(event: Dict[str, Any], file_path: str = EVIDENCE_FILE,
                 lock_wait: float = LOCK_WAIT) -> Optional[Dict[str, Any]]:
    """
    Appends a cryptographically hash-chained evidence record to the ledger.
    Formula: record_hash = sha256(prev_hash + ":" + json(base_record))

    If the existing ledger is corrupt or unreadable, nothing is appended (the chain is never
    restarted), a warning is printed to stderr (first time, then at most every 5 minutes) and
    None is returned. It also returns None (with a warning) when the log cannot be written
    (permissions, disk) or the write lock stays busy for 2 seconds. This never raises for a log
    problem, so it does not block the user's command; run `zn-gate evidence --verify` for
    details. To recover from damage, move the damaged file aside (see recovery_hint): the next
    event starts a new chain.
    """
    global _last_warn, _last_write_warn
    lock_path = file_path + ".lock"
    token: Optional[str] = None
    try:
        _ensure_dir(file_path)
        token = _acquire_lock(lock_path, lock_wait)
        _refuse_symlinked_log(file_path)
        # One descriptor for the whole step: the last hash is read from it and the record is
        # appended to it. With two opens of the path, a file swapped in between would take the
        # record while the hash came from the other file, and verify would report a broken chain.
        # An existing ledger is opened without O_CREAT. A missing one is not created until the
        # lock is confirmed ours and the event is ready to be written, so a rejected event or a
        # lost lock leaves no file behind (a missing ledger is not a damaged one: genesis).
        fd: Optional[int] = None
        try:
            try:
                try:
                    fd = _open_ledger_fd(file_path, create=False)
                except FileNotFoundError:
                    fd = None
                prev_hash = GENESIS_HASH if fd is None else _last_hash_of_fd(fd)
            except EvidenceLedgerError as e:
                now = time.monotonic()
                if _last_warn is None or now - _last_warn >= WARN_INTERVAL:
                    _last_warn = now
                    sys.stderr.write(
                        f"zn-gate: the evidence log {file_path} is damaged ({e}). "
                        "Events are not being recorded. Run 'zn-gate evidence --verify' for details. "
                        f"{recovery_hint(file_path)}\n"
                    )
                return None
            final_record = _build_record(event, prev_hash)
            # Still our lock? If it was taken over (this process was stalled for over 10 s) the last
            # hash read above may be out of date: write nothing rather than fork the chain.
            if not _owns_lock(lock_path, token):
                raise EvidenceLockError("the write lock was taken over")
            if fd is None:
                fd = _open_ledger_fd(file_path)  # first record: create the ledger now, exclusively
            _append_line_fd(fd, _canonical(final_record) + "\n")
        finally:
            if fd is not None:
                os.close(fd)
        return final_record
    except (OSError, EvidenceLockError) as e:
        # A log problem (no permission, a full disk, a busy lock) must never break the caller.
        now = time.monotonic()
        if _last_write_warn is None or now - _last_write_warn >= WARN_INTERVAL:
            _last_write_warn = now
            if isinstance(e, EvidenceLockError):
                why, nxt = str(e), ""
            else:
                why, nxt = write_failure(e.errno, e.strerror or str(e))
            sys.stderr.write(
                f"zn-gate: cannot write to the evidence log {file_path} ({why}). "
                f"Events are not being recorded; the log is left as it is.{' ' + nxt if nxt else ''}\n"
            )
        return None
    finally:
        if token is not None:
            _release_lock(lock_path, token)


_WRITE_FAILURES = {
    errno.EFBIG: (
        "the file is larger than this system allows",
        "Raise the file size limit for your account (ulimit -f), then run the command again.",
    ),
    errno.ENOSPC: ("the disk is full", "Free some space, then run the command again."),
    getattr(errno, "EDQUOT", -1): ("the disk is full", "Free some space, then run the command again."),
    errno.EACCES: ("permission denied", "Give your user write access to the folder, then run the command again."),
    errno.EPERM: ("permission denied", "Give your user write access to the folder, then run the command again."),
    errno.EROFS: ("the disk is read-only", "Use a folder on a disk you can write to, then run the command again."),
}


_WINDOWS_EFBIG_NEXT = (
    "The drive or its file system has reached a file size limit. Free space on the drive, "
    "or keep the zn folder on another drive with ZN_HOME, then run the command again."
)


def write_failure(code: Optional[int], fallback: str = "", platform: Optional[str] = None) -> "tuple[str, str]":
    """A failed write in plain words: (why, next step). The npm package says the same
    (writeFailure in lib/errors.js). Any other error keeps its system text and has no next step.
    ulimit does not exist on Windows, so there a file size limit gets advice that fits the drive."""
    known = _WRITE_FAILURES.get(code) if code is not None else None
    if known:
        if code == errno.EFBIG and (platform or sys.platform) == "win32":
            return (known[0], _WINDOWS_EFBIG_NEXT)
        return known
    return (fallback or "unknown error", "")


def _build_record(event: Dict[str, Any], prev_hash: str) -> Dict[str, Any]:
    timestamp = datetime.now(timezone.utc).isoformat()
    record_id = f"ev_{int(time.time() * 1000):x}_{secrets.token_hex(4)}"

    # Note: a payload with a lone surrogate hashes as "?" here and as U+FFFD in the Node package,
    # so payload_sha256 differs between the two for such text; record_hash and verification are
    # not affected.
    # A missing or None payload is the empty string; any other non-string payload is its compact
    # JSON (so 0 is "0" and False is "false"), as in the Node package.
    payload_raw = event.get("payload")
    if isinstance(payload_raw, str):
        payload_str = payload_raw
    elif payload_raw is None:
        payload_str = ""
    else:
        payload_str = json.dumps(payload_raw, separators=(",", ":"), ensure_ascii=False)
    payload_sha256 = hashlib.sha256(payload_str.encode("utf-8", errors="replace")).hexdigest()

    # A confidence of 0 is kept as 0; only a missing or non-numeric one defaults to 1.
    raw_conf = event.get("confidence")
    if isinstance(raw_conf, bool) or not isinstance(raw_conf, (int, float)) or not math.isfinite(raw_conf):
        raw_conf = 1.0
    conf_val = int(raw_conf) if float(raw_conf).is_integer() else float(raw_conf)
    raw_lat = event.get("latency_us")
    latency = int(raw_lat) if isinstance(raw_lat, (int, float)) and not isinstance(raw_lat, bool) and math.isfinite(raw_lat) else 0

    base_record = {
        "id": record_id,
        "timestamp": timestamp,
        "agent_environment": event.get("agent") or event.get("agent_environment") or "python-agent",
        "phase": event.get("phase") or "tool-call",
        "tool_name": event.get("tool_name") or event.get("tool") or "unknown",
        "payload_sha256": payload_sha256,
        # Redact the full payload first, then cut, so a secret straddling the cut is not leaked.
        "payload_preview": _preview_of(payload_raw, payload_str)[:120],
        "verdict": event.get("verdict") or "allow",
        "rule": event.get("rule") or None,
        "reason": event.get("reason") or None,
        "confidence": conf_val,
        "latency_us": latency,
        "engine": event.get("engine") or "python-deterministic",
        "prev_hash": prev_hash,
    }

    hash_input = f"{prev_hash}:{_canonical(base_record)}".encode("utf-8")
    final_record = dict(base_record)
    final_record["record_hash"] = hashlib.sha256(hash_input).hexdigest()
    return final_record


# The last line of a ledger that is not JSON is most likely a write cut off by a crash or a full
# disk. It is still reported as not verified (valid: False), but with truncated_tail: True so the
# output can say so and explain how to continue. Any other problem stays a tamper report.
TRUNCATED_TAIL_MESSAGE = "Last record is incomplete: the write was cut off (for example by a crash or a full disk) or the end of the file was removed, so it cannot be verified"


# A last line that is not JSON counts as a write cut off by a crash or a full disk only if it is
# the last line, the file does not end with a newline (every complete write does), and the line
# starts like a written record. Anything else stays a tamper report.
_RECORD_START = '{"id":"ev_'


def _ends_with_newline(file_path: str) -> bool:
    try:
        with open_regular(file_path) as f:
            size = f.seek(0, os.SEEK_END)
            if size == 0:
                return True
            f.seek(size - 1)
            return f.read(1) == b"\n"
    except OSError:
        return True


def _is_cut_tail(file_path: str, line: str) -> bool:
    return line.startswith(_RECORD_START) and not _ends_with_newline(file_path)


def _truncated_tail_result(total: int, index: int) -> Dict[str, Any]:
    return {
        "valid": False,
        "total": total,
        "verified": index,
        "broken_index": index,
        "error": f"{TRUNCATED_TAIL_MESSAGE} at line {index+1}: the line is not valid JSON.",
        "truncated_tail": True,
    }


def verify_evidence_ledger(file_path: str = EVIDENCE_FILE) -> Dict[str, Any]:
    """
    Verifies the cryptographic integrity of the entire ledger chain from genesis.
    Returns { "valid": bool, "total": int, "verified": int, "broken_index": Optional[int], "error": Optional[str] }
    and, when the chain is intact, "tip_record_hash" (the last record's hash, None for an empty log). The chain
    has no key: intact means no record was changed or removed in the middle, not that the log was not cut
    short or rewritten as a whole.
    """
    if not os.path.exists(file_path):
        return {"valid": True, "total": 0, "verified": 0, "broken_index": None, "error": None, "tip_record_hash": None}

    try:
        lines, bad = _read_ledger(file_path)
    except EvidenceLedgerError as e:
        return _corrupt_result(0, 0, str(e))

    expected_prev = GENESIS_HASH

    for i, line in enumerate(lines):
        if i in bad:
            return _corrupt_result(len(lines), i, bad[i])
        try:
            rec = json.loads(line)
        except Exception as e:
            if i == len(lines) - 1 and _is_cut_tail(file_path, line):
                return _truncated_tail_result(len(lines), i)
            return {
                "valid": False,
                "total": len(lines),
                "verified": i,
                "broken_index": i,
                "error": f"Malformed JSON at line {i+1}: {e}",
            }
        if not isinstance(rec, dict):
            return _corrupt_result(len(lines), i, f"Malformed record at line {i+1}: not a JSON object.")

        rec_prev = rec.get("prev_hash")
        if rec_prev != expected_prev:
            return {
                "valid": False,
                "total": len(lines),
                "verified": i,
                "broken_index": i,
                "error": f"Broken chain link at line {i+1} (record {rec.get('id')}): expected {expected_prev[:8]}... found {str(rec_prev)[:8]}...",
            }

        recorded_hash = rec.get("record_hash")
        base_record = {k: v for k, v in rec.items() if k != "record_hash"}
        # Ensure confidence preserves whole number integer representation if whole
        if "confidence" in base_record and isinstance(base_record["confidence"], (int, float)) and float(base_record["confidence"]).is_integer():
            base_record["confidence"] = int(base_record["confidence"])
            
        # Records written by the Node package or an older version may differ in how non-ASCII
        # text is written: accept both canonical forms.
        # Called only within this iteration, before expected_prev is reassigned.
        def _hash_of(text: str) -> str:
            return hashlib.sha256(f"{expected_prev}:{text}".encode("utf-8", errors="replace")).hexdigest()  # noqa: B023

        if recorded_hash not in {_hash_of(text) for text in _canonical_forms(base_record)}:
            return {
                "valid": False,
                "total": len(lines),
                "verified": i,
                "broken_index": i,
                "error": f"Tamper detected at line {i+1} (record {rec.get('id')}): hash mismatch! Log contents were modified.",
            }

        expected_prev = recorded_hash

    return {"valid": True, "total": len(lines), "verified": len(lines), "broken_index": None, "error": None,
            "tip_record_hash": expected_prev if lines else None}


def get_evidence_stats(file_path: str = EVIDENCE_FILE, limit: int = 50) -> Dict[str, Any]:
    """Generates aggregated stats from the evidence ledger."""
    if not os.path.exists(file_path):
        return {
            "total": 0,
            "blocks": 0,
            "allows": 0,
            "shadows": 0,
            "valid": True,
            "top_rules": {},
            "top_tools": {},
            "recent": [],
        }

    try:
        lines, bad = _read_ledger(file_path)
    except EvidenceLedgerError as e:
        return {"total": 0, "blocks": 0, "allows": 0, "shadows": 0, "valid": False, "error": str(e),
                "top_rules": {}, "top_tools": {}, "recent": []}

    blocks = 0
    allows = 0
    shadows = 0
    top_rules: Dict[str, int] = {}
    top_tools: Dict[str, int] = {}
    recent: List[Dict[str, Any]] = []

    for line in reversed(lines):
        try:
            rec = json.loads(line)
            if not isinstance(rec, dict):
                continue
            v = rec.get("verdict")
            if v == "block":
                blocks += 1
                r = rec.get("rule")
                if r:
                    top_rules[r] = top_rules.get(r, 0) + 1
            elif v == "shadow":
                shadows += 1
            else:
                allows += 1

            t = rec.get("tool_name")
            if t:
                top_tools[t] = top_tools.get(t, 0) + 1

            if len(recent) < limit:
                recent.append(rec)
        except Exception:
            continue

    check = verify_evidence_ledger(file_path)

    return {
        "total": len(lines),
        "blocks": blocks,
        "allows": allows,
        "shadows": shadows,
        "valid": check["valid"],
        "error": check.get("error"),
        "top_rules": top_rules,
        "top_tools": top_tools,
        "recent": recent,
    }


def export_evidence_ledger(file_path: Optional[str] = None, format: str = "jsonl",
                           include_preview: bool = False) -> Dict[str, Any]:
    """
    Exports the evidence ledger into JSONL or CSV with cryptographic verification.
    Suitable for enterprise compliance audits (SOC 2, ISO 27001, EU AI Act Art. 12).
    format 'timesketch' (JSON Lines) and 'timesketch-csv' give Timesketch events, see evidence_timesketch.
    """
    target_path = file_path if file_path else EVIDENCE_FILE
    asked = (format or "jsonl").lower()
    if asked in ("timesketch", "timesketch-csv", "ocsf"):
        from .evidence_timesketch import export_timesketch  # local import: that module imports this one
        return export_timesketch(target_path, asked, include_preview)
    norm_format = "csv" if asked == "csv" else "jsonl"
    # Same rendering and chain check as the npm package (lib/evidence_export.js).
    from .evidence_timesketch import export_plain  # local import: that module imports this one
    return export_plain(target_path, norm_format)
