"""
Timesketch exports of the evidence ledger: 'timesketch' (JSON Lines) and 'timesketch-csv'.

Timesketch needs message, datetime and timestamp_desc on every event (the CSV also takes timestamp
in microseconds); every other key becomes a searchable attribute. The message is built only from
the verdict, tool, agent and rule id; payload_preview (text the agent wrote) is exported only with include_preview.
The output is byte-for-byte what the Node package (lib/evidence_export.js) writes for the same
ledger: the value rendering below follows JavaScript's String() and JSON.stringify().
"""

from __future__ import annotations

import codecs
import errno
import hashlib
import json
import math
import os
import re
import shutil
import stat
import tempfile
import time
from contextlib import ExitStack, contextmanager
from typing import Any, Dict, Iterator, List, Optional, Tuple

from ._safe_io import open_regular
from .evidence import (
    GENESIS_HASH,
    _RECORD_START,
    _WS,
    EvidenceLedgerError,
    _canonical_forms,
    _corrupt_result,
    _ends_with_newline,
    _js_number,
    _truncated_tail_result,
)

TIMESKETCH_FORMATS = ("timesketch", "timesketch-csv")
TIMESKETCH_DESC = "zn-gate hook decision"
TIMESKETCH_DATA_TYPE = "zn:gate:decision"
TIMESKETCH_RECORD_FIELDS = (
    ("zn_id", "id"),
    ("zn_agent", "agent_environment"),
    ("zn_phase", "phase"),
    ("zn_tool", "tool_name"),
    ("zn_verdict", "verdict"),
    ("zn_rule", "rule"),
    ("zn_reason", "reason"),
    ("zn_confidence", "confidence"),
    ("zn_engine", "engine"),
    ("zn_latency_us", "latency_us"),
    ("zn_payload_sha256", "payload_sha256"),
    ("zn_record_hash", "record_hash"),
    ("zn_prev_hash", "prev_hash"),
)
TIMESKETCH_CSV_HEADERS = (
    ["message", "datetime", "timestamp", "timestamp_desc", "data_type"]
    + [key for key, _ in TIMESKETCH_RECORD_FIELDS]
    + ["zn_chain_index", "zn_chain_verified"]
)
TIMESKETCH_CSV_HEADER_LINE = ",".join(TIMESKETCH_CSV_HEADERS)

_UTC_ISO_RE = re.compile(
    r"([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,6}))?Z"
)
_MONTH_DAYS = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
_MAX_SAFE_INTEGER = 2 ** 53
_ARRAY_INDEX_RE = re.compile(r"(?:0|[1-9][0-9]*)")
_LONE_SURROGATE_RE = re.compile("[\ud800-\udfff]")
_JSON_ESCAPES = {'"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t"}


# --------------------------------------------------------------------------- JavaScript values

def _number_text(x: float) -> str:
    """String(x) for a JavaScript number that came from a parsed JSON value."""
    if math.isnan(x):
        return "NaN"
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    if x == 0:
        return "0"
    return _js_number(x)


def _json_string(s: str) -> str:
    """JSON.stringify of a string: lone surrogates escaped, U+007F and non-ASCII left as they are."""
    out = ['"']
    for ch in s:
        esc = _JSON_ESCAPES.get(ch)
        if esc is not None:
            out.append(esc)
        elif ord(ch) < 0x20 or 0xD800 <= ord(ch) <= 0xDFFF:
            out.append("\\u%04x" % ord(ch))
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def _js_key_order(obj: Dict[str, Any]) -> List[str]:
    """Own keys in the order JavaScript enumerates them: array-index keys ascending, then the rest."""
    index_keys = [k for k in obj if _ARRAY_INDEX_RE.fullmatch(k) and int(k) < 2 ** 32 - 1]
    index_keys.sort(key=int)
    other = [k for k in obj if not (_ARRAY_INDEX_RE.fullmatch(k) and int(k) < 2 ** 32 - 1)]
    return index_keys + other


def _json_js(value: Any) -> str:
    """JSON.stringify(value) for a value that came from json.loads with the JavaScript number rules."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return "null" if not math.isfinite(value) else _number_text(value)
    if isinstance(value, str):
        return _json_string(value)
    if isinstance(value, list):
        return "[" + ",".join(_json_js(v) for v in value) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(_json_string(k) + ":" + _json_js(value[k]) for k in _js_key_order(value)) + "}"
    raise TypeError(f"not a JSON value: {type(value).__name__}")


def _scalar_text(value: Any) -> str:
    """String(value) for a scalar; a lone surrogate becomes U+FFFD, as TextEncoder writes it."""
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return _number_text(value)
    return _LONE_SURROGATE_RE.sub("�", value)


def _plain(value: Any) -> str:
    """The Node package's plainText: '' for null or missing, JSON for objects, String() otherwise."""
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return _json_js(value)
    return _scalar_text(value)


def _parse_int(text: str) -> Any:
    # JSON.parse gives every number a double: integers past 2^53 are rounded as a double is.
    value = int(text)
    return value if abs(value) <= _MAX_SAFE_INTEGER else float(text)


def _reject_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def _parse_record(text: str) -> Tuple[Any, Optional[Exception]]:
    try:
        return json.loads(text, parse_int=_parse_int, parse_constant=_reject_constant), None
    except (ValueError, RecursionError) as e:
        return None, e


# --------------------------------------------------------------------------- timestamps

def _is_leap(year: int) -> bool:
    return (year % 4 == 0 and year % 100 != 0) or year % 400 == 0


def _days_from_civil(year: int, month: int, day: int) -> int:
    """Days from 1970-01-01 to a proleptic Gregorian date (integer arithmetic, any 4-digit year)."""
    yy = year - 1 if month <= 2 else year
    era = yy // 400
    yoe = yy - era * 400
    doy = (153 * (month + (-3 if month > 2 else 9)) + 2) // 5 + day - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    return era * 146097 + doe - 719468


def timesketch_micros(ts: Any) -> str:
    """A UTC ISO 8601 time (the form the hook writes) as integer microseconds since the epoch, else ''.
    The date must exist (no 30 February, no hour 24, no leap second); years 0000-0099 stay as written."""
    m = _UTC_ISO_RE.fullmatch(ts) if isinstance(ts, str) else None
    if m is None:
        return ""
    year, month, day, hour, minute, second = (int(m.group(i)) for i in range(1, 7))
    if month < 1 or month > 12 or hour > 23 or minute > 59 or second > 59:
        return ""
    month_days = 29 if month == 2 and _is_leap(year) else _MONTH_DAYS[month - 1]
    if day < 1 or day > month_days:
        return ""
    secs = _days_from_civil(year, month, day) * 86400 + hour * 3600 + minute * 60 + second
    frac = int(m.group(7).ljust(6, "0")) if m.group(7) else 0
    return str(secs * 1000000 + frac)


# --------------------------------------------------------------------------- chain check and events

def _check_line(i: int, rec: Any, parse_error: Optional[Exception], expected_prev: str,
                total: int, is_cut_tail: bool, bad_reason: Optional[str]) -> Optional[Dict[str, Any]]:
    """The failure of line i, or None. Same checks, in the same order, as verify_evidence_ledger."""
    if bad_reason is not None:
        return _corrupt_result(total, i, f"Invalid UTF-8 bytes at line {i + 1}: the log was corrupted or modified.")
    if parse_error is not None:
        if is_cut_tail:
            return _truncated_tail_result(total, i)
        return {"valid": False, "total": total, "verified": i, "broken_index": i,
                "error": f"Malformed JSON at line {i + 1}: {parse_error}"}
    if not isinstance(rec, dict):
        return _corrupt_result(total, i, f"Malformed record at line {i + 1}: not a JSON object.")
    rec_prev = rec.get("prev_hash")
    if rec_prev != expected_prev:
        found = rec_prev[:8] if isinstance(rec_prev, str) else "undefined"
        return {"valid": False, "total": total, "verified": i, "broken_index": i,
                "error": f"Broken chain link at line {i + 1} (record {_template_text(rec, 'id')}): "
                         f"expected prev_hash {expected_prev[:8]}... but found {found}..."}
    recorded_hash = rec.get("record_hash")
    base = {k: v for k, v in rec.items() if k != "record_hash"}
    # Same as verify_evidence_ledger: a whole-number confidence is hashed as an integer.
    conf = base.get("confidence")
    if isinstance(conf, (int, float)) and float(conf).is_integer():
        base["confidence"] = int(conf)
    accepted = {
        hashlib.sha256(f"{expected_prev}:{t}".encode("utf-8", errors="replace")).hexdigest()
        for t in _canonical_forms(base)
    }
    if not isinstance(recorded_hash, str) or recorded_hash not in accepted:
        return {"valid": False, "total": total, "verified": i, "broken_index": i,
                "error": f"Tamper detected at line {i + 1} (record {_template_text(rec, 'id')}): "
                         "hash mismatch. The content of this log was altered!"}
    return None


def timesketch_csv_headers(include_preview: bool = False) -> List[str]:
    """The CSV header. include_preview adds zn_payload_preview just before zn_chain_index."""
    if not include_preview:
        return list(TIMESKETCH_CSV_HEADERS)
    return TIMESKETCH_CSV_HEADERS[:-2] + ["zn_payload_preview"] + TIMESKETCH_CSV_HEADERS[-2:]


def _template_text(rec: Dict[str, Any], key: str) -> str:
    """${rec[key]} in a JavaScript template: undefined when missing, null when null."""
    if key not in rec:
        return "undefined"
    if rec[key] is None:
        return "null"
    return _js_string(rec[key])


def _event(rec: Dict[str, Any], index: int, verified: bool, include_preview: bool = False) -> Dict[str, Any]:
    rule = _plain(rec.get("rule"))
    ev: Dict[str, Any] = {
        "message": f"{_plain(rec.get('verdict'))} {_plain(rec.get('tool_name'))} by "
                   f"{_plain(rec.get('agent_environment'))}" + (f" (rule {rule})" if rule else ""),
        "datetime": _plain(rec.get("timestamp")),
        "timestamp_desc": TIMESKETCH_DESC,
        "data_type": TIMESKETCH_DATA_TYPE,
    }
    for key, field in TIMESKETCH_RECORD_FIELDS:
        ev[key] = rec.get(field)
    # The preview is added only when the record has one (an empty preview is not written).
    preview = rec.get("payload_preview")
    if include_preview and preview is not None and preview != "":
        ev["zn_payload_preview"] = preview
    ev["zn_chain_index"] = index
    ev["zn_chain_verified"] = verified
    return ev


EVENT_FORMATS = ("timesketch", "timesketch-csv", "ocsf")
# OCSF schema version the ocsf format targets.
OCSF_VERSION = "1.7.0"
# Verdict -> (action_id, disposition_id, severity_id) of the OCSF Detection Finding. deny is read as block (the hooks write allow and block). Other verdicts are Unknown (0).
_OCSF_VERDICTS = {"allow": (1, 1, 1), "block": (2, 2, 3), "deny": (2, 2, 3)}


def ocsf_event(rec: Dict[str, Any], index: int, verified: bool, include_preview: bool = False) -> Dict[str, Any]:
    """The ocsf event for one record, same as the Node package's ocsfEvent. Class: Detection Finding (2004)
    in the Findings category (2), activity Create (1), so type_uid is 200401. A Detection Finding is the OCSF
    record of a policy decision on a detected action; the verdict goes to action_id and disposition_id
    (allowed or blocked). The zn_ fields go under unmapped, because OCSF has no field for them. A record whose
    timestamp is not a valid UTC time keeps its place: time is 0 and unmapped.zn_time_unmapped is true
    (zn_timestamp keeps the raw value)."""
    from . import __version__  # local import: keeps the package __init__ out of the import cycle
    ev = _event(rec, index, verified, include_preview)
    verdict = rec.get("verdict")
    action_id, disposition_id, severity_id = (
        _OCSF_VERDICTS.get(verdict, (0, 0, 0)) if isinstance(verdict, str) else (0, 0, 0)
    )
    micros = timesketch_micros(rec.get("timestamp"))
    unmapped = {k: v for k, v in ev.items() if k.startswith("zn_")}
    unmapped["zn_timestamp"] = rec.get("timestamp")
    if micros == "":
        time_ms = 0
        unmapped["zn_time_unmapped"] = True
    else:
        # Whole milliseconds, rounded down (also before 1970), as an integer.
        time_ms = int(micros) // 1000
    return {
        "activity_id": 1,
        "category_uid": 2,
        "category_name": "Findings",
        "class_uid": 2004,
        "class_name": "Detection Finding",
        "type_uid": 200401,
        "action_id": action_id,
        "disposition_id": disposition_id,
        "severity_id": severity_id,
        "time": time_ms,
        "message": ev["message"],
        "finding_info": {"uid": _plain(rec.get("id")), "title": ev["message"]},
        "metadata": {
            "version": OCSF_VERSION,
            "product": {"name": "zn-gate", "vendor_name": "zn", "version": __version__},
        },
        "cloud": {"provider": "local"},
        "osint": [],
        "unmapped": unmapped,
    }


def csv_cell(val: str) -> str:
    """A quoted csv cell. One that starts with = + - @ (or a tab or carriage return) is read as a
    formula by spreadsheet programs: a single quote in front keeps it as text (csvCell in the Node package)."""
    if val[:1] in ("=", "+", "-", "@", "\t", "\r"):
        val = "'" + val
    return '"' + val.replace('"', '""') + '"'


def _event_line(fmt: str, rec: Dict[str, Any], index: int, verified: bool, include_preview: bool = False) -> str:
    if fmt == "ocsf":
        return _json_js(ocsf_event(rec, index, verified, include_preview))
    ev = _event(rec, index, verified, include_preview)
    if fmt == "timesketch":
        return _json_js(ev)
    cells = []
    for h in timesketch_csv_headers(include_preview):
        val = timesketch_micros(rec.get("timestamp")) if h == "timestamp" else _plain(ev.get(h))
        cells.append(csv_cell(val))
    return ",".join(cells)


def _read_error_check(message: str) -> Dict[str, Any]:
    """The check result for a log that could not be read to the end: not valid, read_error set."""
    return {"valid": False, "error": message, "broken_index": None, "truncated_tail": False, "total": 0,
            "tip_hash": GENESIS_HASH, "tip_record_hash": None, "first_timestamp": None,
            "last_timestamp": None, "read_error": True}


def _same_file(src_fd: int, file_path: str) -> bool:
    """False when the path now names another file than the one that is open (log replaced meanwhile)."""
    try:
        a = os.fstat(src_fd)
        b = os.stat(file_path)
    except OSError:
        return False  # fail closed: the path vanished or cannot be checked, so the copy is not known to be the log
    if not (a.st_ino and b.st_ino):
        return True  # no usable identity on this platform
    return (a.st_dev, a.st_ino) == (b.st_dev, b.st_ino)


_STALE_COPY_SECONDS = 60 * 60


def _work_base(file_path: str) -> str:
    """zn's own folder for private copies of the log: <folder of the log>/tmp."""
    return os.path.join(os.path.dirname(os.path.abspath(file_path)), "tmp")


def reap_stale_work_copies(file_path: str, now: Optional[float] = None) -> int:
    """Removes pack-* and zn-export-* folders in <folder of the log>/tmp that are older than an hour (a full-size
    copy of the log left by a process that was killed). Never raises: a folder that cannot be removed stays.
    Returns how many were removed."""
    base = _work_base(file_path)
    cutoff = (time.time() if now is None else now) - _STALE_COPY_SECONDS
    removed = 0
    try:
        names = os.listdir(base)
    except OSError:
        return 0
    for name in names:
        if not (name.startswith("pack-") or name.startswith("zn-export-")):
            continue
        p = os.path.join(base, name)
        try:
            s = os.lstat(p)
            if stat.S_ISDIR(s.st_mode) and s.st_mtime < cutoff:
                shutil.rmtree(p, ignore_errors=True)
                removed += 0 if os.path.lexists(p) else 1
        except OSError:
            pass
    return removed


def reap_stale_export_temps(folder: str, now: Optional[float] = None) -> int:
    """Removes .zn-export-*.tmp files in the folder of an export that are older than an hour (the partial output of
    an export that was killed). Only plain files that are ours and not links; a fresh one belongs to an export
    that is still running and stays. Never raises. Returns how many were removed."""
    cutoff = (time.time() if now is None else now) - _STALE_COPY_SECONDS
    removed = 0
    try:
        names = os.listdir(folder)
    except OSError:
        return 0
    for name in names:
        if not (name.startswith(".zn-export-") and name.endswith(".tmp")):
            continue
        p = os.path.join(folder, name)
        try:
            s = os.lstat(p)
            if not stat.S_ISREG(s.st_mode) or s.st_mtime >= cutoff:
                continue
            if os.name != "nt" and s.st_uid != os.getuid():
                continue
            os.unlink(p)
            removed += 1
        except OSError:
            pass
    return removed


class NotEnoughSpace(Exception):
    """The disk has too little free space for the copy and the output; the message is one plain line."""


def free_space_bytes(path: str) -> int:
    return shutil.disk_usage(path).free


def _nearest_existing(path: str) -> str:
    p = os.path.abspath(path)
    while not os.path.exists(p):
        parent = os.path.dirname(p)
        if parent == p:
            break
        p = parent
    return p


def _mb(n: int) -> str:
    return f"{-(-n // (1024 * 1024))} MB"


def check_free_space(file_path: str, out_folder: Optional[str] = None, work_copy: bool = True,
                     free_space: Any = None, what: str = "export") -> None:
    """Refuses to start when the disk cannot hold what is about to be written: a private copy of the log (in zn's
    own folder) and an output about as big as the log (in out_folder). Both on one disk need twice the log.
    free_space(path) gives the free bytes of the disk of path (injectable for tests). When the space cannot be
    read, nothing is refused here: the write itself still fails closed. Raises NotEnoughSpace."""
    fn = free_space if free_space is not None else free_space_bytes
    try:
        size = os.stat(file_path).st_size
    except OSError:
        return
    if size <= 0:
        return
    targets = []
    if work_copy:
        targets.append(_nearest_existing(_work_base(file_path)))
    if out_folder is not None:
        targets.append(_nearest_existing(out_folder))
    groups: Dict[Any, List[str]] = {}
    for t in targets:
        try:
            key: Any = os.stat(t).st_dev
        except OSError:
            key = t
        groups.setdefault(key, []).append(t)
    for folders in groups.values():
        need = size * len(folders) + 1024 * 1024
        try:
            free = fn(folders[0])
        except OSError:
            continue
        if free < need:
            raise NotEnoughSpace(
                f"Not enough free disk space for the {what}: about {_mb(need)} needed in {folders[0]}, "
                f"{_mb(free)} free. Free some space or use another folder")


def private_work_dir(file_path: str, prefix: str = "pack-", now: Optional[float] = None) -> str:
    """A new private folder (0700) for a copy of the log, in <folder of the log>/tmp: zn's own folder, never
    next to a pack folder (which may be synced, shared or in a git tree) and never the system temporary
    folder. pack-* and zn-export-* folders there that are older than an hour (left by a killed process)
    are removed first. On Windows the folder is under the user's profile and inherits its permissions."""
    base = _work_base(file_path)
    os.makedirs(base, mode=0o700, exist_ok=True)
    st = os.lstat(base)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        raise OSError(errno.ENOTDIR, "not a folder", base)
    if os.name != "nt" and st.st_mode & 0o077:
        os.chmod(base, 0o700)
    reap_stale_work_copies(file_path, now)
    return tempfile.mkdtemp(prefix=prefix, dir=base)


@contextmanager
def ledger_snapshot(file_path: str, tmp_dir: Optional[str] = None, prefix: str = "pack-",
                    in_place_ok: bool = False) -> Iterator[str]:
    """Yields the path of a private copy of the log (up to its size when it was opened), so that the
    chain check and everything built from it read the same bytes even if the log changes meanwhile.
    A log that does not exist is yielded as it is: the check then reports it as empty. Any other
    failure (cannot open or copy, the log got shorter while it was copied, the log was replaced)
    raises EvidenceLedgerError: the live file is never read instead, as in the npm package.
    The copy goes in a new private folder (0700) in zn's own folder (<folder of the log>/tmp), or inside
    tmp_dir when one is given; see private_work_dir. A failure to make or write the copy is reported as a
    write failure ("Cannot make a private copy ..."), not as a read failure. With in_place_ok (the exports),
    a folder that cannot be made (for example a read-only zn folder) is not an error: the log is then read
    where it is, as the npm package does for its exports, and the read fails closed if the log changed
    or was replaced meanwhile."""
    try:
        src = open_regular(file_path)
    except FileNotFoundError:
        yield file_path
        return
    except OSError as e:
        raise EvidenceLedgerError(f"Cannot read the evidence log: {e.strerror or e}") from e
    with src:
        try:
            work_dir = tempfile.mkdtemp(prefix=prefix, dir=tmp_dir) if tmp_dir else private_work_dir(file_path, prefix)
        except OSError as e:
            if not in_place_ok:
                raise EvidenceLedgerError(f"Cannot make a private copy of the evidence log: {e.strerror or e}") from e
            try:
                size = os.fstat(src.fileno()).st_size
            except OSError as e2:
                raise EvidenceLedgerError(f"Cannot read the evidence log: {e2.strerror or e2}") from e2
            yield file_path
            try:
                unchanged = os.fstat(src.fileno()).st_size == size
            except OSError:
                unchanged = False
            if not unchanged:
                raise EvidenceLedgerError("Cannot read the evidence log: the log changed while it was read")
            if not _same_file(src.fileno(), file_path):
                raise EvidenceLedgerError(
                    "Cannot read the evidence log: the log was replaced while it was read")
            return
        try:
            copy = os.path.join(work_dir, "evidence.jsonl")
            try:
                size = os.fstat(src.fileno()).st_size
                with open(copy, "xb") as dst:
                    left = size
                    while left > 0:
                        try:
                            data = src.read(min(256 * 1024, left))
                        except OSError as e:
                            raise EvidenceLedgerError(f"Cannot read the evidence log: {e.strerror or e}") from e
                        if not data:
                            raise EvidenceLedgerError(
                                "Cannot read the evidence log: the log got shorter while it was read")
                        dst.write(data)
                        left -= len(data)
                if os.fstat(src.fileno()).st_size < size:
                    raise EvidenceLedgerError(
                        "Cannot read the evidence log: the log got shorter while it was read")
            except OSError as e:
                # Reading the log has its own handler above, so what is left is the copy: opening or writing it.
                raise EvidenceLedgerError(f"Cannot make a private copy of the evidence log: {e.strerror or e}") from e
            if not _same_file(src.fileno(), file_path):
                raise EvidenceLedgerError(
                    "Cannot read the evidence log: the log was replaced while it was read")
            yield copy
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)


def _ledger_chunks(file_path: str) -> Iterator[bytes]:
    """The lines of the log as raw bytes without their newline (empty ones included), one at a time: the log is
    never held whole in memory. Raises EvidenceLedgerError when the file cannot be read."""
    try:
        f = open_regular(file_path)
    except OSError as e:
        raise EvidenceLedgerError(f"Cannot read the evidence log: {e.strerror or e}") from e
    with f:
        try:
            for line in f:
                yield line[:-1] if line.endswith(b"\n") else line
        except OSError as e:
            raise EvidenceLedgerError(f"Cannot read the evidence log: {e.strerror or e}") from e


def _ledger_lines(file_path: str) -> Iterator[bytes]:
    """The non-empty lines of the log, trimmed of spaces, tabs and carriage returns, one at a time."""
    for chunk in _ledger_chunks(file_path):
        chunk = chunk.strip(_WS)
        if chunk:
            yield chunk


def _decode_line(chunk: bytes) -> Tuple[str, Optional[str]]:
    """The text of a line (undecodable bytes replaced) and, when it is not valid UTF-8, why."""
    try:
        return chunk.decode("utf-8"), None
    except UnicodeDecodeError as e:
        return chunk.decode("utf-8", errors="replace"), f"Invalid UTF-8 bytes (byte {e.start})"


def _verified_at(check: Dict[str, Any], index: int) -> bool:
    """A record is verified when the chain verified up to and including it."""
    return check["valid"] is True or (check["broken_index"] is not None and index < check["broken_index"])


def inspect_ledger(file_path: str) -> Dict[str, Any]:
    """Checks the chain line by line, once, for the exports and the manifest, reading the log as a stream (memory
    does not grow with the log). Returns valid, error, broken_index, truncated_tail, total (non-empty lines),
    tip_hash (the file's last record_hash), tip_record_hash (the last record that verified, or None),
    first_timestamp and last_timestamp (of the first and last line that is a JSON object) and read_error."""
    empty: Dict[str, Any] = {"valid": True, "error": None, "broken_index": None, "truncated_tail": False, "total": 0,
             "tip_hash": GENESIS_HASH, "tip_record_hash": None, "first_timestamp": None,
             "last_timestamp": None, "read_error": False}
    if not os.path.exists(file_path):
        return empty
    ends_with_newline = _ends_with_newline(file_path)
    state: Dict[str, Any] = {"prev": GENESIS_HASH, "failure": None, "rows": 0, "first": None, "last": None,
                             "tip": GENESIS_HASH}

    def scan(index: int, chunk: bytes, is_last: bool) -> None:
        text, bad = _decode_line(chunk)
        rec, parse_error = _parse_record(text)
        is_cut_tail = is_last and text.startswith(_RECORD_START) and not ends_with_newline
        if state["failure"] is None:
            state["failure"] = _check_line(index, rec, parse_error, state["prev"], 0, is_cut_tail, bad)
            if state["failure"] is None:
                state["prev"] = rec["record_hash"]
        if parse_error is None and isinstance(rec, dict):
            ts = rec.get("timestamp") if isinstance(rec.get("timestamp"), str) else None
            state["rows"] += 1
            if state["rows"] == 1:
                state["first"] = ts
            state["last"] = ts
        if is_last and parse_error is None and isinstance(rec, dict) and rec.get("record_hash"):
            state["tip"] = rec["record_hash"]

    total = 0
    try:
        pending: Optional[bytes] = None
        for chunk in _ledger_lines(file_path):
            if pending is not None:
                scan(total - 1, pending, False)
            pending = chunk
            total += 1
        if pending is not None:
            scan(total - 1, pending, True)
    except EvidenceLedgerError as e:
        return {**empty, "valid": False, "error": str(e), "read_error": True}

    failure = state["failure"]
    return {
        "valid": failure is None,
        "error": None if failure is None else failure["error"],
        "broken_index": None if failure is None else failure["broken_index"],
        "truncated_tail": bool(failure and failure.get("truncated_tail")),
        "total": total,
        "tip_hash": state["tip"],
        "tip_record_hash": None if state["prev"] == GENESIS_HASH else state["prev"],
        "first_timestamp": state["first"],
        "last_timestamp": state["last"],
        "read_error": False,
    }


def _manifest_fields(check: Dict[str, Any]) -> Dict[str, Any]:
    """What the manifest needs from the chain check that made the export, so it never reads the log again."""
    return {"broken_index": check["broken_index"], "tip_record_hash": check["tip_record_hash"],
            "first_timestamp": check["first_timestamp"], "last_timestamp": check["last_timestamp"]}


class ExportStream:
    """The export as a sequence of text pieces, read from the private copy of the log one line at a time, so an
    export of any size needs bounded memory. chunks() gives the pieces; close() ends the read and removes the
    copy, and raises EvidenceLedgerError when the log changed or was replaced meanwhile (the output must then
    be thrown away). abort() closes without raising, for a caller that already failed."""

    def __init__(self, stack: ExitStack, pieces: Iterator[str]) -> None:
        self._stack = stack
        self._pieces = pieces

    def chunks(self) -> Iterator[str]:
        return self._pieces

    def close(self) -> None:
        self._stack.close()

    def abort(self) -> None:
        try:
            self._stack.close()
        except Exception:
            pass


def _timesketch_pieces(snapshot: str, check: Dict[str, Any], fmt: str, include_preview: bool) -> Iterator[str]:
    if fmt == "timesketch-csv":
        yield ",".join(timesketch_csv_headers(include_preview)) + "\n"
    if check["read_error"] or not os.path.exists(snapshot):
        return
    for i, chunk in enumerate(_ledger_lines(snapshot)):
        rec, parse_error = _parse_record(_decode_line(chunk)[0])
        if parse_error is None and isinstance(rec, dict):
            yield _event_line(fmt, rec, i, _verified_at(check, i), include_preview) + "\n"


def _export(file_path: str, fmt: str, include_preview: bool, stream: bool, plain: bool) -> Dict[str, Any]:
    stack = ExitStack()
    handle: Optional[ExportStream] = None
    content = ""
    try:
        try:
            snapshot = stack.enter_context(ledger_snapshot(file_path, in_place_ok=True))
            check = inspect_ledger(snapshot)
            pieces = _plain_pieces(snapshot, check, fmt) if plain else _timesketch_pieces(snapshot, check, fmt, include_preview)
            if stream and not check["read_error"]:
                handle = ExportStream(stack.pop_all(), pieces)
            else:
                content = "".join(pieces)
        finally:
            stack.close()
    except EvidenceLedgerError as e:
        check = _read_error_check(str(e))
        content = "" if plain or fmt != "timesketch-csv" else ",".join(timesketch_csv_headers(include_preview)) + "\n"
        handle = None
    result = {
        "content": content, "format": fmt, "tip_hash": check["tip_hash"], "total": check["total"],
        "valid": check["valid"], "error": check["error"], **_manifest_fields(check),
    }
    if check["truncated_tail"] and not plain:  # the plain exports never carried this key
        result["truncated_tail"] = True
    if check["read_error"]:
        result["read_error"] = True
    if handle is not None:
        result["stream"] = handle
    return result


def export_timesketch(file_path: str, fmt: str, include_preview: bool = False, stream: bool = False) -> Dict[str, Any]:
    """The Timesketch export, with the chain check result (same fields as export_evidence_ledger). Lines that
    are not JSON objects give no event; a record after a break is written with zn_chain_verified false.
    The text is in result["content"], or with stream=True in result["stream"] (see ExportStream), piece by
    piece, so that a large log does not have to fit in memory."""
    return _export(file_path, fmt, include_preview, stream, False)


PLAIN_CSV_HEADERS = [
    "timestamp", "verdict", "phase", "tool_name", "agent_environment", "rule", "reason",
    "payload_sha256", "record_hash", "prev_hash", "latency_us",
]


def _js_string(value: Any) -> str:
    """String(value) for a value taken from JSON, as the csv row of the Node package writes it:
    null gives '', an object gives [object Object], and an array is joined with commas."""
    if value is None:
        return ""
    if isinstance(value, dict):
        return "[object Object]"
    if isinstance(value, list):
        return ",".join(_js_string(v) for v in value)
    return _scalar_text(value)


def _csv_row(rec: Any) -> str:
    """One csv row (csvRow in the Node package). A line that is not a JSON object gives empty cells."""
    cells = []
    for header in PLAIN_CSV_HEADERS:
        val = _js_string(rec.get(header)) if isinstance(rec, dict) else ""
        cells.append(csv_cell(val))
    return ",".join(cells)


def _raw_jsonl_pieces(file_path: str) -> Iterator[str]:
    """The log as it is, decoded (undecodable bytes replaced), with a final newline. Line endings
    are kept, as the Node package keeps them. Read in blocks."""
    decoder = codecs.getincrementaldecoder("utf-8")("replace")
    last = b""
    try:
        f = open_regular(file_path)
    except OSError as e:
        raise EvidenceLedgerError(f"Cannot read the evidence log: {e.strerror or e}") from e
    with f:
        while True:
            try:
                block = f.read(1 << 20)
            except OSError as e:
                raise EvidenceLedgerError(f"Cannot read the evidence log: {e.strerror or e}") from e
            if not block:
                break
            last = block[-1:]
            text = decoder.decode(block)
            if text:
                yield text
    tail = decoder.decode(b"", final=True)
    if tail:
        yield tail
    if last != b"\n":
        yield "\n"


def _plain_pieces(snapshot: str, check: Dict[str, Any], fmt: str) -> Iterator[str]:
    if fmt == "csv":
        yield ",".join(PLAIN_CSV_HEADERS) + "\n"
        if check["read_error"] or not os.path.exists(snapshot):
            return
        for chunk in _ledger_lines(snapshot):
            rec, parse_error = _parse_record(_decode_line(chunk)[0])
            if parse_error is None and rec is not None:
                yield _csv_row(rec) + "\n"
        return
    if check["read_error"] or not os.path.exists(snapshot):
        return
    yield from _raw_jsonl_pieces(snapshot)


def export_plain(file_path: str, fmt: str, stream: bool = False) -> Dict[str, Any]:
    """The jsonl or csv export, byte for byte what the Node package writes for the same log, with
    the chain check result. csv gives one row for every line that is a JSON value other than null.
    The text is in result["content"], or with stream=True in result["stream"] (see ExportStream)."""
    # One copy of the log: the chain check and the text read the same bytes.
    return _export(file_path, fmt, False, stream, True)


def sha256_file(file_path: str) -> str:
    """sha256 (hex) of a file, read in pieces."""
    digest = hashlib.sha256()
    with open(file_path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def manifest_text(*, fmt: str, source: str, check: Dict[str, Any], export_sha256: str, generator: str) -> str:
    """The manifest written next to an export (--manifest). Same bytes as the Node package for the
    same log; generator is the only field that may differ when the versions differ."""
    manifest = {
        "format": fmt,
        "source": source,
        "records": check["total"],
        "first_timestamp": check["first_timestamp"],
        "last_timestamp": check["last_timestamp"],
        "chain_verified": check["valid"] is True,
        "chain_break_index": None if check["valid"] else check["broken_index"],
        "tip_record_hash": check["tip_record_hash"],
        "export_sha256": export_sha256,
        "generator": generator,
    }
    return _json_js(manifest) + "\n"
