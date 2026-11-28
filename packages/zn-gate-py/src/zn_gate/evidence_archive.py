"""
Archive segments of the evidence log. `zn-gate evidence archive` closes the live log in a file under
<log folder>/evidence-archive/ with a manifest next to it, and the new live log starts with a
`segment-open` record whose prev_hash is the archived tip, so the hash chain stays one chain.
The npm package writes and reads the same files (lib/evidence_archive.js).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import datetime, timezone
from typing import Any, BinaryIO, Dict, List, Optional

ARCHIVE_DIR_NAME = "evidence-archive"
MANIFEST_SUFFIX = ".manifest.json"
MANIFEST_FORMAT_VERSION = 1
SEGMENT_OPEN_PHASE = "segment-open"
GENESIS = "0" * 64
_HASH_RE = re.compile(r"[0-9a-f]{64}")
_READ_CHUNK = 1024 * 1024
_MAX_LINE = 16 * 1024 * 1024
NOTICE_MAX_BYTES = 100 * 1024 * 1024
NOTICE_MAX_DAYS = 90
_WS = b" \t\r"


class ArchiveError(Exception):
    """The archive was refused or an archived file is not what its manifest says."""


def archive_dir(file_path: str) -> str:
    return os.path.join(os.path.dirname(file_path), ARCHIVE_DIR_NAME)


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            data = f.read(_READ_CHUNK)
            if not data:
                break
            h.update(data)
    return h.hexdigest()


def _scan_file(path: str) -> Dict[str, Any]:
    """One pass over a log: sha256, size, the number of non-empty lines, and the first and last of them."""
    h = hashlib.sha256()
    count = 0
    first: Optional[bytes] = None
    last: Optional[bytes] = None
    pending = b""
    size = 0
    with open(path, "rb") as f:
        while True:
            data = f.read(_READ_CHUNK)
            if not data:
                break
            h.update(data)
            size += len(data)
            pieces = (pending + data).split(b"\n")
            pending = pieces.pop()
            if len(pending) > _MAX_LINE:
                raise ArchiveError("a line of the log is too long")
            for piece in pieces:
                line = piece.strip(_WS)
                if line:
                    count += 1
                    if first is None:
                        first = line
                    last = line
    line = pending.strip(_WS)
    if line:
        count += 1
        if first is None:
            first = line
        last = line
    return {"size": size, "sha256": h.hexdigest(), "count": count, "first": first, "last": last}


def _parse_object(raw: Optional[bytes]) -> Optional[Dict[str, Any]]:
    if raw is None:
        return None
    try:
        value = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    return value if isinstance(value, dict) else None


def _read_first_line(path: str) -> Optional[bytes]:
    try:
        with open(path, "rb") as f:
            acc = b""
            while True:
                data = f.read(_READ_CHUNK)
                if not data:
                    line = acc.strip(_WS)
                    return line or None
                acc += data
                pieces = acc.split(b"\n")
                for piece in pieces[:-1]:
                    line = piece.strip(_WS)
                    if line:
                        return line
                acc = pieces[-1]
                if len(acc) > _MAX_LINE:
                    return None
    except OSError:
        return None


def list_manifests(file_path: str) -> List[Dict[str, Any]]:
    """The manifests in the archive folder, oldest first: {name, data, dir}. Raises ArchiveError for one that cannot be read."""
    d = archive_dir(file_path)
    try:
        names = sorted(n for n in os.listdir(d) if n.endswith(MANIFEST_SUFFIX))
    except FileNotFoundError:
        return []
    except OSError as e:
        raise ArchiveError(f"Cannot read the archive folder {d}: {e.strerror or e}") from e
    out: List[Dict[str, Any]] = []
    for name in names:
        try:
            with open(os.path.join(d, name), "r", encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError) as e:
            raise ArchiveError(f"The archive manifest {name} cannot be read: {e}") from e
        ok = (
            isinstance(data, dict)
            and data.get("format_version") == MANIFEST_FORMAT_VERSION
            and isinstance(data.get("file"), str) and os.path.basename(data["file"]) == data["file"]
            and all(isinstance(data.get(k), str) and _HASH_RE.fullmatch(data[k]) for k in ("tip_hash", "first_prev_hash", "sha256"))
            and isinstance(data.get("count"), int) and not isinstance(data.get("count"), bool)
        )
        if not ok:
            raise ArchiveError(f"The archive manifest {name} is not valid (format version {MANIFEST_FORMAT_VERSION} expected).")
        out.append({"name": name, "data": data, "dir": d})
    return _chain_order(out)


def _chain_order(all_manifests: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Oldest first by the chain itself (each segment starts at the tip of the one before), not by file name: two
    archives in the same millisecond differ only by a suffix. A segment that does not link in is put last, so the
    check that walks them reports it."""
    by_prev: Dict[str, Dict[str, Any]] = {}
    for m in all_manifests:
        by_prev.setdefault(m["data"]["first_prev_hash"], m)
    ordered: List[Dict[str, Any]] = []
    cur = GENESIS
    while cur in by_prev and not any(by_prev[cur] is o for o in ordered):
        m = by_prev[cur]
        ordered.append(m)
        cur = m["data"]["tip_hash"]
    rest = [m for m in all_manifests if not any(m is o for o in ordered)]
    rest.sort(key=lambda m: (str(m["data"].get("archived_at") or ""), m["name"]))
    return ordered + rest


def segment_start(file_path: str) -> Dict[str, Any]:
    """Where the chain of a log starts: {"hash"} (genesis for a normal log), or the tip of the archived segment a
    `segment-open` first record continues. {"hash": genesis, "error"} when the log starts a segment but no manifest
    with that tip exists, so the check fails closed with a clear message."""
    first = _read_first_line(file_path)
    rec = _parse_object(first)
    if rec is None or rec.get("phase") != SEGMENT_OPEN_PHASE or not isinstance(rec.get("prev_hash"), str) \
            or rec["prev_hash"] == GENESIS:
        return {"hash": GENESIS}
    prev = rec["prev_hash"]
    try:
        manifests = list_manifests(file_path)
    except ArchiveError as e:
        return {"hash": GENESIS, "error": str(e)}
    if any(m["data"]["tip_hash"] == prev for m in manifests):
        return {"hash": prev}
    return {
        "hash": GENESIS,
        "error": f"The log starts a new segment that continues {prev[:8]}..., but no archive manifest with that tip hash "
                 f"was found in {archive_dir(file_path)}. Put the archived segment and its manifest back there: "
                 "without them the chain cannot be verified.",
    }


def _stamp(now: datetime) -> str:
    return now.strftime("%Y%m%dT%H%M%S") + f"{now.microsecond // 1000:03d}Z"


def _iso_z(now: datetime) -> str:
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"


def archive_evidence(file_path: str, now: Optional[datetime] = None, lock_wait: float = 15.0,
                     _before_rename: Any = None) -> Dict[str, Any]:
    """Closes the live log into a linked segment. Under the writer's lock the log is renamed to
    <log folder>/evidence-archive/<timestamp>.jsonl (0600, folder 0700), a manifest is written next to it and the
    new live log starts with a segment-open record chained to the archived tip. Nothing is deleted. Returns
    {"archived": False} when there is nothing to archive; raises ArchiveError when it refuses."""
    from . import evidence as ev

    now = now or datetime.now(timezone.utc)
    if not os.path.exists(file_path) or os.path.getsize(file_path) == 0:
        return {"archived": False}

    # Checked first, outside the lock (a writer must not wait for a long check); the lock section only hashes the file.
    check = ev.verify_evidence_ledger(file_path)
    if not check["valid"]:
        raise ArchiveError(f"the log does not verify, so it was not archived: {check['error']} {ev.recovery_hint(file_path)}")

    d = archive_dir(file_path)
    lock_path = file_path + ".lock"
    token: Optional[str] = None
    manifest_path: Optional[str] = None
    new_path: Optional[str] = None
    renamed = False
    try:
        for folder in (os.path.dirname(file_path), d):
            if folder and not os.path.exists(folder):
                os.makedirs(folder, mode=0o700, exist_ok=True)
        try:
            token = ev._acquire_lock(lock_path, lock_wait)
        except (OSError, ev.EvidenceLockError) as e:
            raise ArchiveError(f"cannot archive now: {e}. Try again in a moment.") from e
        scan = _scan_file(file_path)
        if scan["count"] == 0:
            return {"archived": False}
        last_rec = _parse_object(scan["last"])
        first_rec = _parse_object(scan["first"])
        if (last_rec is None or first_rec is None or not isinstance(last_rec.get("record_hash"), str)
                or not _HASH_RE.fullmatch(last_rec["record_hash"])
                or not isinstance(first_rec.get("prev_hash"), str) or not _HASH_RE.fullmatch(first_rec["prev_hash"])):
            raise ArchiveError("the log changed while it was read and its first or last record is not valid; nothing was archived.")
        tip = last_rec["record_hash"]

        base = _stamp(now)
        n = 0
        while os.path.exists(os.path.join(d, base + ".jsonl")) or os.path.exists(os.path.join(d, base + MANIFEST_SUFFIX)):
            n += 1
            base = f"{_stamp(now)}-{n}"
        target = os.path.join(d, base + ".jsonl")
        manifest_path = os.path.join(d, base + MANIFEST_SUFFIX)
        manifest = {
            "format_version": MANIFEST_FORMAT_VERSION,
            "file": base + ".jsonl",
            "count": scan["count"],
            "tip_hash": tip,
            "first_prev_hash": first_rec["prev_hash"],
            "sha256": scan["sha256"],
            "bytes": scan["size"],
            "first_timestamp": first_rec["timestamp"] if isinstance(first_rec.get("timestamp"), str) else None,
            "last_timestamp": last_rec["timestamp"] if isinstance(last_rec.get("timestamp"), str) else None,
            "archived_at": _iso_z(now),
        }
        _write_new(manifest_path, (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))

        # The new log is written to a side file first, so the live path is never without a log for long.
        record = ev._build_record({
            "agent": "zn-gate",
            "phase": SEGMENT_OPEN_PHASE,
            "tool_name": "evidence-archive",
            "verdict": "allow",
            "reason": f"continues {tip}",
            "payload": json.dumps({"archived_file": manifest["file"], "tip_hash": tip, "count": scan["count"]},
                                  separators=(",", ":")),
            "engine": "zn-gate",
        }, tip)
        new_path = file_path + ".segment-new"
        _write_new(new_path, (ev._canonical(record) + "\n").encode("utf-8"))

        if _before_rename is not None:
            _before_rename()
        if not ev._owns_lock(lock_path, token):
            raise ArchiveError("the write lock was taken over; nothing was archived.")
        if os.path.getsize(file_path) != scan["size"]:
            raise ArchiveError("the log changed while it was archived; nothing was archived.")
        try:
            os.rename(file_path, target)
        except OSError as e:
            raise ArchiveError(f"cannot move the log into {d}: {e.strerror or e}. Nothing was archived.") from e
        renamed = True
        try:
            os.rename(new_path, file_path)
        except OSError as e:
            try:
                os.rename(target, file_path)
                renamed = False
            except OSError:
                pass
            where = " The log was put back." if not renamed else f" The archived log is at {target}; move it back to {file_path}."
            raise ArchiveError(f"cannot start the new log: {e.strerror or e}.{where}") from e
        new_path = None
        if os.name == "posix":
            try:
                os.chmod(target, 0o600)
            except OSError:
                pass
        return {"archived": True, "file": target, "manifest": manifest_path, "count": scan["count"],
                "tip_hash": tip, "sha256": scan["sha256"]}
    except ArchiveError:
        if not renamed and manifest_path:
            _silent_unlink(manifest_path)
        raise
    except OSError as e:
        if not renamed and manifest_path:
            _silent_unlink(manifest_path)
        raise ArchiveError(f"cannot archive: {e.strerror or e}") from e
    finally:
        if new_path:
            _silent_unlink(new_path)
        if token is not None:
            ev._release_lock(lock_path, token)


def _silent_unlink(path: str) -> None:
    try:
        os.unlink(path)
    except OSError:
        pass


def _write_new(path: str, data: bytes) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
    try:
        os.write(fd, data)
    finally:
        os.close(fd)


def _fail(total: int, error: str, segments: int) -> Dict[str, Any]:
    return {"valid": False, "total": total, "verified": total, "broken_index": total, "error": error, "segments": segments}


def verify_all_segments(file_path: str) -> Dict[str, Any]:
    """`evidence --verify --all`: every archived segment in order (file hash against its manifest, chain inside the
    segment, count and tip against the manifest, each segment starting where the one before ended), then the live log.
    Returns the fields of verify_evidence_ledger plus `segments` (archived segments checked)."""
    from . import evidence as ev

    try:
        manifests = list_manifests(file_path)
    except ArchiveError as e:
        return _fail(0, str(e), 0)
    total = 0
    expect = GENESIS
    n = 0
    for m in manifests:
        d = m["data"]
        seg_path = os.path.join(m["dir"], d["file"])
        label = f"archived segment {d['file']}"
        if d["first_prev_hash"] != expect:
            why = ("an earlier segment is missing (it does not start at the beginning of the chain)" if expect == GENESIS
                   else f"the chain is broken between the segment before it and this one (it should continue {expect[:8]}...)")
            return _fail(total, f"{label}: {why}.", n)
        if not os.path.exists(seg_path):
            return _fail(total, f"{label} is missing: the chain is broken between this segment and the next. "
                                "Put the file back next to its manifest.", n)
        try:
            sha = _sha256_file(seg_path)
        except OSError as e:
            return _fail(total, f"{label} cannot be read: {e.strerror or e}", n)
        if sha != d["sha256"]:
            return _fail(total, f"{label} was modified: its SHA-256 does not match its manifest.", n)
        res = ev.verify_evidence_ledger(seg_path, start={"hash": d["first_prev_hash"]})
        if not res["valid"]:
            out = dict(res)
            out["error"] = f"{label}: {res['error']}"
            out["total"] = total + res["total"]
            out["verified"] = total + res["verified"]
            out["broken_index"] = total + (res.get("broken_index") or 0)
            out["segments"] = n
            return out
        try:
            tip: Optional[str] = ev.get_last_hash(seg_path)
        except ev.EvidenceLedgerError:
            tip = None
        if res["total"] != d["count"] or tip != d["tip_hash"]:
            return _fail(total, f"{label} does not match its manifest (record count or tip hash differ).", n)
        total += res["total"]
        expect = d["tip_hash"]
        n += 1
    if n > 0:
        live = _scan_file(file_path) if os.path.exists(file_path) else None
        if live is None or live["count"] == 0:
            return _fail(total, "the live log is missing or empty after the last archived segment, so its first record "
                                f"(segment-open) cannot be found. {ev.recovery_hint(file_path)}", n)
        first_rec = _parse_object(live["first"])
        if first_rec is None or first_rec.get("prev_hash") != expect:
            return _fail(total, "the live log does not continue the last archived segment (it should start with a "
                                f"segment-open record that continues {expect[:8]}...).", n)
    res = ev.verify_evidence_ledger(file_path)
    out = dict(res)
    out["total"] = total + res["total"]
    out["verified"] = total + res["verified"]
    out["broken_index"] = None if res.get("broken_index") is None else total + res["broken_index"]
    out["segments"] = n
    return out


def write_archive_prefix(file_path: str, dst: BinaryIO) -> None:
    """Writes the archived segments, oldest first, to dst (for --include-archive). Raises EvidenceLedgerError for a
    segment that is missing, not in order, or not what its manifest says."""
    from .evidence import EvidenceLedgerError

    try:
        manifests = list_manifests(file_path)
    except ArchiveError as e:
        raise EvidenceLedgerError(str(e)) from e
    expect = GENESIS
    for m in manifests:
        d = m["data"]
        if d["first_prev_hash"] != expect:
            raise EvidenceLedgerError(
                f"archived segment {d['file']} does not continue the one before it (a segment is missing or out of order)")
        seg_path = os.path.join(m["dir"], d["file"])
        if not os.path.exists(seg_path):
            raise EvidenceLedgerError(f"archived segment {d['file']} is missing")
        h = hashlib.sha256()
        last_byte = b"\n"
        try:
            with open(seg_path, "rb") as f:
                while True:
                    data = f.read(_READ_CHUNK)
                    if not data:
                        break
                    h.update(data)
                    dst.write(data)
                    last_byte = data[-1:]
        except OSError as e:
            raise EvidenceLedgerError(f"Cannot read the archived segment {d['file']}: {e.strerror or e}") from e
        if last_byte != b"\n":
            dst.write(b"\n")
        if h.hexdigest() != d["sha256"]:
            raise EvidenceLedgerError(f"archived segment {d['file']} was modified: its SHA-256 does not match its manifest")
        expect = d["tip_hash"]


def archive_notice(file_path: str, max_bytes: int = NOTICE_MAX_BYTES, max_days: int = NOTICE_MAX_DAYS,
                   now: Optional[datetime] = None) -> Optional[str]:
    """A one-line notice when the live log is over 100 MB or its first record is over 90 days old; None otherwise."""
    try:
        size = os.path.getsize(file_path)
    except OSError:
        return None
    if size <= 0:
        return None
    reasons = []
    if size > max_bytes:
        reasons.append(f"{round(size / (1024 * 1024))} MB")
    rec = _parse_object(_read_first_line(file_path))
    ts = rec.get("timestamp") if rec else None
    if isinstance(ts, str):
        try:
            when = datetime.fromisoformat(ts.replace("Z", "+00:00"))
            if when.tzinfo is None:
                when = when.replace(tzinfo=timezone.utc)
            days = int(((now or datetime.now(timezone.utc)) - when).total_seconds() // 86400)
            if days > max_days:
                reasons.append(f"{days} days old")
        except ValueError:
            pass
    if not reasons:
        return None
    return (f"Notice: the evidence log is {' and '.join(reasons)}. Archive it with: zn-gate evidence archive "
            "(nothing is deleted and the chain continues in the new log).")
