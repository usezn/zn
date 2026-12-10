"""The evidence pack for auditors: a folder with the records of a date range, the result of checking
the whole hash chain, a summary, a control map in plain English, a manifest with the hash of each
file, and a README. Nothing is uploaded; the folder is written to disk.

Same bytes as the Node package (lib/evidence_pack.js). See that file for the rules (including what "chain
verified" does and does not mean): records are in
log order, a record with no valid UTC time is undated (left out when a date range is given), and
without include_preview the payload_preview field is removed from each record.
"""
from __future__ import annotations

import errno
import hashlib
import json
import os
import re
import stat
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from . import _winacl
from ._safe_io import open_regular
from .evidence import EvidenceLedgerError, _canonical_forms
from .evidence_timesketch import (
    NotEnoughSpace,
    _json_js,
    _ledger_chunks,
    _parse_record,
    check_free_space,
    inspect_ledger,
    ledger_snapshot,
    ocsf_event,
    reap_stale_work_copies,
    timesketch_micros,
)

PACK_FILES = ("records.jsonl", "chain.json", "summary.json", "controls.md", "README.txt")
# Records file name per format. The ocsf format writes OCSF events for JSON-object records only.
PACK_RECORDS_FILE = {"jsonl": "records.jsonl", "ocsf": "records.ocsf.jsonl"}
PACK_FORMATS = tuple(PACK_RECORDS_FILE)

# ASCII digits only: \d would also match other Unicode digits.
_DATE_RE = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})")
_MONTH_DAYS = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
_NEWLINE = b"\n"

CONTROLS_TEXT = """# Control map

This map shows which records in this pack may help as evidence for these criteria. zn-gate does not make a system compliant, and this pack is not an attestation. Your auditor decides what evidence is sufficient.

Each entry gives a plain-English reading of one criterion, the records in this pack that may support it, and the fields to look at. Field names are the ones in records.jsonl. In records.ocsf.jsonl the same values sit under OCSF names, and the zn-gate fields under unmapped. The verdict is "allow" or "block".

## CC6.1 Logical access

The criterion is about limiting access to systems and data to the people and programs that need it, and checking that access.

Records that may help: records with verdict "block" show actions that zn-gate stopped. Records with verdict "allow" show actions it let through.

Where to look: verdict, agent_environment (which agent ran), tool_name (what it tried to do), rule (the rule that decided).

## CC6.6 Threats from outside the system boundary

The criterion is about protecting the system against threats that come from outside its boundary, such as untrusted content or outside connections.

Records that may help: records with a rule or a reason that concerns outside content, tool results or network use. The summary counts rule ids in summary.json.

Where to look: rule, reason, phase (the point at which the check ran), verdict.

## CC7.2 Monitoring for anomalies

The criterion is about monitoring the system for unusual activity and reviewing what the monitoring finds.

Records that may help: the block records over time, and the counts by rule in summary.json. chain.json shows whether the whole log checked out when the pack was made.

Where to look: timestamp, verdict, rule, agent_environment; chain.json fields verified and break_index.

## CC8.1 Change management

The criterion is about making changes to software, data and configuration through a controlled and authorized process.

Records that may help: records of tool calls that write or change files, settings or other systems, with the verdict that zn-gate gave them. payload_sha256 links a record to the content it checked, without storing that content.

Where to look: tool_name, verdict, rule, payload_sha256.
"""

def readme_text(records_file: str) -> str:
    """The README names the records file this pack actually writes (records.jsonl, or records.ocsf.jsonl for --format ocsf)."""
    records_line = (
        "the records in the period, one per line, in log order"
        if records_file == "records.jsonl"
        else "the records in the period as OCSF events, one per line, in log order"
    )
    return README_TEMPLATE.replace("{records_file}", records_file).replace("{records_line}", records_line)


README_TEMPLATE = """zn-gate evidence pack
=====================

This folder holds the zn-gate records for one period, the result of checking the whole log, a summary, and a map of records that may help with a few audit criteria.

Files
- {records_file}   {records_line}
- chain.json      the result of checking the hash chain of the whole log, and the first and last record of the period
- summary.json    counts by verdict, agent and rule for the records in this folder
- controls.md     which records may help as evidence for four criteria, and where to look
- manifest.json   the sha256 and size of each file above (written last; if it is missing, the pack is incomplete)
- README.txt      this file

How to check the pack
1. Compute the sha256 of each file and compare it with manifest.json.
   Linux or macOS:  sha256sum {records_file} chain.json summary.json controls.md README.txt
   Windows:         Get-FileHash -Algorithm SHA256 {records_file}
2. Run "zn-gate evidence pack --check <this folder>". It compares every file with manifest.json, recomputes the record hashes it can, and prints the tip hash.
3. Run "zn-gate evidence --verify" on the original log. This checks the hash chain again. The check covers the whole log, not only the period in this folder. Compare its "Tip Hash" and "Total Records" with "tip_record_hash" and "records" in chain.json. If they differ, the log has changed since the pack was made, or this pack is not from this log.
4. Open chain.json. "verified": true means the chain was intact when the pack was made: no record was changed or removed in the middle. It does not show that the log was not cut short or rewritten as a whole. For that, keep the tip hash and the record count somewhere else (a ticket, a mail, another machine) and compare them later.

Notes
- Without --include-preview, the payload_preview field is removed from each record. Its hash is not in the pack, so re-checking the hashes needs the original log.
- manifest.json is not signed. Someone who can change this folder can change the files and the manifest together. Keep the sha256 of manifest.json (printed by --check) somewhere else.
- A pack is a copy of records. It is not an attestation.
"""


class PackReadError(Exception):
    """The log could not be read in full: no pack is written from it."""


def _is_leap(year: int) -> bool:
    return (year % 4 == 0 and year % 100 != 0) or year % 400 == 0


def parse_day(text: Any) -> Optional[str]:
    """A YYYY-MM-DD calendar date that exists, or None."""
    m = _DATE_RE.fullmatch(text) if isinstance(text, str) else None
    if not m:
        return None
    year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if month < 1 or month > 12:
        return None
    days = 29 if month == 2 and _is_leap(year) else _MONTH_DAYS[month - 1]
    if day < 1 or day > days:
        return None
    return text


def validate_pack_options(since: Any = None, until: Any = None, fmt: Any = "jsonl") -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """Returns (options, None) or (None, one-line message). Same rules as the Node package."""
    fmt_text = (fmt or "jsonl").lower()
    if fmt_text not in PACK_FORMATS:
        shown = "".join(c if " " <= c <= "~" else "?" for c in str(fmt))[:40]
        return None, f'zn-gate: evidence pack supports --format jsonl or ocsf (got "{shown}").'
    since_day = None
    until_day = None
    if since is not None:
        since_day = parse_day(since)
        if since_day is None:
            return None, f'zn-gate: --since must be a real date in the form YYYY-MM-DD (got "{str(since)[:40]}").'
    if until is not None:
        until_day = parse_day(until)
        if until_day is None:
            return None, f'zn-gate: --until must be a real date in the form YYYY-MM-DD (got "{str(until)[:40]}").'
    if since_day is not None and until_day is not None and since_day > until_day:
        return None, "zn-gate: --since is after --until, so the period is empty."
    return {"since": since_day, "until": until_day, "format": fmt_text}, None


def _os_error_code(e: OSError) -> str:
    return errno.errorcode.get(e.errno or 0, e.strerror or str(e))


def pack_target_problem(out_dir: str) -> Optional[str]:
    """None when out_dir can be used for a new pack (missing, or an empty folder); else a reason."""
    try:
        st = os.lstat(out_dir)
    except FileNotFoundError:
        return None
    except OSError as e:
        return f"zn-gate: cannot use {out_dir}: {_os_error_code(e)}."
    if stat.S_ISLNK(st.st_mode):
        return f"zn-gate: {out_dir} is a link; give the real folder."
    if not stat.S_ISDIR(st.st_mode):
        return f"zn-gate: {out_dir} exists and is not a folder."
    try:
        names = os.listdir(out_dir)
    except OSError as e:
        return f"zn-gate: cannot use {out_dir}: {_os_error_code(e)}."
    if names:
        return f"zn-gate: {out_dir} is not empty; choose a new folder."
    return None


_RECORDS_FILES = ("records.jsonl", "records.ocsf.jsonl")
# Every pack holds these besides its one records file (and manifest.json, which does not list itself).
_STANDARD_MEMBERS = ("chain.json", "summary.json", "controls.md", "README.txt")
_HEX64 = re.compile(r"[0-9a-f]{64}")


def _shown(value: Any) -> str:
    return "".join(c if " " <= c <= "~" else "?" for c in str(value))[:40]


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open_regular(path) as f:
        while True:
            data = f.read(256 * 1024)
            if not data:
                break
            h.update(data)
    return h.hexdigest()


def check_evidence_pack(pack_dir: str) -> Dict[str, Any]:
    """Re-checks a finished pack folder, without the log: every file against manifest.json (sha256 and
    size, and no file the manifest does not list), chain.json against the records file, and, when the
    records keep their payload_preview (--include-preview), the hash of each record from its content and
    its prev_hash. Returns {ok, problems, notes, manifest_sha256, tip_record_hash, log_records, recomputed,
    last_record_hash}; it does not raise for a bad pack, it lists the problems. Same rules as the Node
    package. It cannot show that the log was not cut short or rewritten as a whole, nor that the whole
    folder was not replaced (the manifest is not signed)."""
    problems: List[str] = []
    notes: List[str] = []
    out: Dict[str, Any] = {"ok": False, "problems": problems, "notes": notes, "manifest_sha256": None,
                           "tip_record_hash": None, "log_records": None, "recomputed": 0, "last_record_hash": None}
    try:
        st = os.lstat(pack_dir)
    except OSError as e:
        problems.append(f"cannot read {pack_dir}: {_os_error_code(e)}")
        return out
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        problems.append(f"{pack_dir} is not a folder")
        return out

    def read_text(name: str) -> str:
        p = os.path.join(pack_dir, name)
        if not stat.S_ISREG(os.lstat(p).st_mode):
            raise ValueError("not a regular file")
        with open(p, "rb") as f:
            return f.read().decode("utf-8")

    try:
        text = read_text("manifest.json")
        out["manifest_sha256"] = hashlib.sha256(text.encode("utf-8")).hexdigest()
        manifest = json.loads(text)
    except (OSError, ValueError) as e:
        code = _os_error_code(e) if isinstance(e, OSError) else str(e)
        problems.append(f"manifest.json is missing or unreadable ({code}): the pack is incomplete")
        return out
    files = manifest.get("files") if isinstance(manifest, dict) else None
    if not isinstance(files, dict):
        problems.append('manifest.json has no "files" list')
        return out
    allowed = set(PACK_FILES) | set(_RECORDS_FILES)
    listed = set()
    for name, meta in files.items():
        if name not in allowed:
            problems.append(f"manifest.json lists an unexpected file name ({_shown(name)})")
            continue
        listed.add(name)
        p = os.path.join(pack_dir, name)
        try:
            s = os.lstat(p)
            if not stat.S_ISREG(s.st_mode):
                problems.append(f"{name} is not a regular file")
                continue
            digest = _sha256_file(p)
            if not isinstance(meta, dict) or digest != meta.get("sha256"):
                problems.append(f"{name}: sha256 does not match manifest.json")
            elif s.st_size != meta.get("bytes"):
                problems.append(f"{name}: size does not match manifest.json")
        except OSError as e:
            problems.append(f"{name}: listed in manifest.json but cannot be read ({_os_error_code(e)})")
    try:
        names = os.listdir(pack_dir)
    except OSError:
        names = []
    for n in names:
        if n != "manifest.json" and n not in listed:
            problems.append(f"{_shown(n)} is in the folder but not in manifest.json")
    records_listed = [n for n in _RECORDS_FILES if n in listed]
    records_name = records_listed[0] if records_listed else None
    if records_name is None:
        problems.append("manifest.json lists no records file")
    if len(records_listed) > 1:
        problems.append("manifest.json lists more than one records file")
    for member in _STANDARD_MEMBERS:
        if member not in listed:
            problems.append(f"manifest.json does not list {member}")
    if problems or records_name is None:
        return out

    try:
        chain = json.loads(read_text("chain.json"))
    except (OSError, ValueError) as e:
        problems.append(f"chain.json is not valid JSON ({e})")
        return out
    if not isinstance(chain, dict):
        problems.append("chain.json is not an object")
        return out
    tip = chain.get("tip_record_hash")
    out["tip_record_hash"] = tip if isinstance(tip, str) else None
    total = chain.get("records")
    out["log_records"] = total if isinstance(total, int) and not isinstance(total, bool) else None
    if chain.get("verified") is not True:
        err = chain.get("error")
        notes.append("chain.json says the chain was NOT intact when the pack was made" + (f" ({_shown(err)})" if err else ""))
    if out["tip_record_hash"] is not None and not _HEX64.fullmatch(out["tip_record_hash"]):
        problems.append("chain.json: tip_record_hash is not a sha256")

    count = 0
    first: Optional[str] = None
    last: Optional[str] = None
    any_preview = False
    items: List[Dict[str, Any]] = []
    try:
        with open_regular(os.path.join(pack_dir, records_name)) as f:
            raw = f.read()
    except OSError as e:
        problems.append(f"{records_name} cannot be read: {_os_error_code(e)}")
        return out
    for chunk in raw.split(b"\n"):
        stripped = chunk.strip(b" \t\r")
        if not stripped:
            continue
        count += 1
        try:
            rec = json.loads(stripped.decode("utf-8"))
        except ValueError:
            continue
        if not isinstance(rec, dict):
            continue
        if "payload_preview" in rec:
            any_preview = True
        if isinstance(rec.get("record_hash"), str):
            if first is None:
                first = rec["record_hash"]
            last = rec["record_hash"]
        items.append(rec)
    rr = chain.get("range_records")
    if isinstance(rr, int) and not isinstance(rr, bool) and rr != count:
        problems.append(f"{records_name} has {count} records but chain.json says {rr}")
    out["last_record_hash"] = last
    if records_name == "records.ocsf.jsonl":
        notes.append("OCSF records carry no record_hash: only the files, the count and chain.json were checked")
    else:
        rf = chain["range_first"].get("record_hash") if isinstance(chain.get("range_first"), dict) else None
        rl = chain["range_last"].get("record_hash") if isinstance(chain.get("range_last"), dict) else None
        if rf != first:
            problems.append("the first record does not match range_first in chain.json")
        if rl != last:
            problems.append("the last record does not match range_last in chain.json")
        if not any_preview:
            notes.append("the records have no payload_preview (the pack was made without --include-preview), "
                         "so their hashes cannot be recomputed from the pack")
        else:
            prev: Optional[str] = None
            gaps = 0
            for rec in items:
                record_hash = rec.get("record_hash")
                base = {k: v for k, v in rec.items() if k != "record_hash"}
                conf = base.get("confidence")
                if isinstance(conf, (int, float)) and not isinstance(conf, bool) and float(conf).is_integer():
                    base["confidence"] = int(conf)
                prev_hash = str(rec.get("prev_hash"))
                try:
                    good = record_hash in {
                        hashlib.sha256(f"{prev_hash}:{t}".encode("utf-8", errors="replace")).hexdigest()
                        for t in _canonical_forms(base)}
                except (TypeError, ValueError):
                    good = False
                if not good:
                    problems.append(f"record {_shown(rec.get('id'))}: its hash does not match its content")
                    continue
                out["recomputed"] += 1
                if prev is not None and rec.get("prev_hash") != prev:
                    gaps += 1
                prev = record_hash
            if gaps > 0:
                notes.append(f"{gaps} place(s) where the records are not consecutive in the log "
                             "(a date range or undated records): the link there is not checked")
    out["ok"] = not problems
    return out


def _sorted_counts(counts: Dict[str, int]) -> Dict[str, int]:
    # UTF-16 order, as the Node package sorts the keys, so that both write the same bytes.
    return {k: counts[k] for k in sorted(counts, key=lambda k: k.encode("utf-16-be", "surrogatepass"))}


def _summary_text(summary: Dict[str, Any]) -> str:
    """JSON.stringify of the summary as the Node package writes it. The counts are written in the order of
    _sorted_counts: a key such as "10" is not moved before "2" the way a JavaScript object would move it."""
    parts = []
    for k, v in summary.items():
        if k in ("verdicts", "agents", "rules"):
            text = "{" + ",".join(f"{_json_js(name)}:{n}" for name, n in v.items()) + "}"
        else:
            text = _json_js(v)
        parts.append(f"{_json_js(k)}:{text}")
    return "{" + ",".join(parts) + "}\n"


def _bump(counts: Dict[str, int], key: str) -> None:
    counts[key] = counts.get(key, 0) + 1


def _pack_line(fmt: str, chunk: bytes, rec: Optional[Dict[str, Any]], include_preview: bool,
               index: int, verified: bool) -> bytes:
    """The bytes written for one record, as the Node package's PACK_FORMATS entries give them."""
    if fmt == "ocsf":
        assert rec is not None  # the caller writes OCSF events for JSON-object records only
        return (_json_js(ocsf_event(rec, index, verified, include_preview)) + "\n").encode("utf-8")
    if rec is not None and not include_preview and "payload_preview" in rec:
        rest = {k: v for k, v in rec.items() if k != "payload_preview"}
        return (_json_js(rest) + "\n").encode("utf-8")
    return chunk + _NEWLINE


def _is_windows() -> bool:
    return os.name == "nt"


def _verify_private_folder(path: str, existed: bool) -> None:
    """Fails closed: the pack folder must belong to the current user and be closed to group and others.
    Windows has no POSIX mode to read: there the folder gets an owner-only access list, which is read back and checked
    (the same as the Node package does); if that cannot be done the pack is refused."""
    if _is_windows():
        try:
            _winacl.ensure_private(path)
        except OSError as e:
            raise OSError(errno.EPERM, f"{path} is not private to your account and zn could not make it so ({e.strerror or e}). Use a new folder") from e
        return
    st = os.lstat(path)
    if not stat.S_ISDIR(st.st_mode):
        raise OSError(errno.EPERM, f"{path} is a link or not a folder. Use a new folder")
    if st.st_uid != os.getuid():
        raise OSError(errno.EPERM, f"{path} is owned by another user. Use a new folder")
    if st.st_mode & 0o077:
        raise OSError(errno.EPERM, f"{path} is open to other users (mode {st.st_mode & 0o777:o}) and zn could not close it. Use a new folder")


def _write_new(path: str, data: bytes) -> Dict[str, Any]:
    # 0600 whatever the umask, like the log and export --output.
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    return {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}


def _write_pack_records(snapshot: str, check: Dict[str, Any], out_dir: str, *, since_day: Optional[str],
                        until_day: Optional[str], fmt_name: str, include_preview: bool,
                        records_name: str) -> Dict[str, Any]:
    """Makes the pack folder and writes the records file from the private copy of the log, one record at a time
    (memory does not grow with the log), hashing it as it is written. An error before the folder exists leaves
    nothing on disk (pack_started False); a later one leaves a partial pack (pack_started True)."""
    has_range = since_day is not None or until_day is not None
    existed = os.path.isdir(out_dir)
    try:
        os.makedirs(out_dir, mode=0o700, exist_ok=True)
        # A folder that already existed keeps its own mode: set it, then check it. If the folder is not private
        # and ours, nothing is written (the pack can hold payload previews).
        try:
            os.chmod(out_dir, 0o700)
        except OSError:
            pass
        _verify_private_folder(out_dir, existed)
    except OSError as e:
        if not existed:
            try:
                os.rmdir(out_dir)
            except OSError:
                pass
        e.pack_started = False  # type: ignore[attr-defined]  # nothing was written
        raise
    chain_index = 0
    undated = 0
    included = 0
    range_first: Optional[Dict[str, Any]] = None
    range_last: Optional[Dict[str, Any]] = None
    first_ts: Optional[str] = None
    last_ts: Optional[str] = None
    verdicts: Dict[str, int] = {}
    agents: Dict[str, int] = {}
    rules: Dict[str, int] = {}
    digest = hashlib.sha256()
    written = 0
    try:
        # 0600 whatever the umask, like the log and export --output.
        fd = os.open(os.path.join(out_dir, records_name),
                     os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
        with os.fdopen(fd, "wb") as out:
            for chunk in (_ledger_chunks(snapshot) if os.path.exists(snapshot) else ()):
                stripped = chunk.strip(b" \t\r")
                if not stripped:
                    continue
                index = chain_index
                chain_index += 1
                try:
                    rec, parse_error = _parse_record(stripped.decode("utf-8"))
                except UnicodeDecodeError:
                    rec, parse_error = None, ValueError("invalid UTF-8")
                is_obj = parse_error is None and isinstance(rec, dict)
                obj: Dict[str, Any] = rec if is_obj and isinstance(rec, dict) else {}
                ts = None
                if is_obj and isinstance(obj.get("timestamp"), str) and timesketch_micros(obj["timestamp"]) != "":
                    ts = obj["timestamp"]
                if ts is None:
                    undated += 1
                    keep = not has_range
                else:
                    day = ts[:10]
                    keep = (since_day is None or day >= since_day) and (until_day is None or day <= until_day)
                if not keep:
                    continue
                if fmt_name == "ocsf" and not is_obj:
                    continue
                # A record is verified when the chain verified up to it: every record before the first break.
                verified = check["valid"] is True or index < check["broken_index"]
                line = _pack_line(fmt_name, chunk, rec if is_obj else None, include_preview, index, verified)
                out.write(line)
                digest.update(line)
                written += len(line)
                included += 1
                if ts is not None:
                    if first_ts is None:
                        first_ts = ts
                    last_ts = ts
                if is_obj:
                    if isinstance(obj.get("verdict"), str):
                        _bump(verdicts, obj["verdict"])
                    if isinstance(obj.get("agent_environment"), str):
                        _bump(agents, obj["agent_environment"])
                    if isinstance(obj.get("rule"), str) and obj["rule"] != "":
                        _bump(rules, obj["rule"])
                    if isinstance(obj.get("record_hash"), str):
                        entry = {"chain_index": index, "record_hash": obj["record_hash"]}
                        if range_first is None:
                            range_first = entry
                        range_last = entry
    except EvidenceLedgerError as e:
        err = PackReadError(str(e))
        err.pack_started = True  # type: ignore[attr-defined]
        raise err from e
    except OSError as e:
        e.pack_started = True  # type: ignore[attr-defined]
        raise
    return {"records_entry": {"sha256": digest.hexdigest(), "bytes": written}, "included": included,
            "undated": undated, "range_first": range_first, "range_last": range_last, "first_ts": first_ts,
            "last_ts": last_ts, "verdicts": verdicts, "agents": agents, "rules": rules}


def write_evidence_pack(file_path: str, out_dir: str, *, since: Optional[str] = None, until: Optional[str] = None,
                        fmt: str = "jsonl", include_preview: bool = False, generator: str = "",
                        now: Optional[datetime] = None, free_space: Any = None) -> Dict[str, Any]:
    """Writes the pack into out_dir (missing or empty; see pack_target_problem). Returns
    {valid, total, records, undated, files, error}. Raises PackReadError when the log cannot be read.
    A chain that does not verify is reported, not raised: the pack is still written."""
    options, problem = validate_pack_options(since, until, fmt)
    if problem is not None:
        raise ValueError(problem)
    assert options is not None
    since_day = options["since"]
    until_day = options["until"]
    fmt_name = options["format"]
    has_range = since_day is not None or until_day is not None

    records_name = PACK_RECORDS_FILE[fmt_name]
    # Stale copies of the log left by a killed run go first, so they do not count against the free space.
    reap_stale_work_copies(file_path)
    try:
        check_free_space(file_path, out_dir, True, free_space, "pack")
    except NotEnoughSpace as e:
        err = PackReadError(str(e))
        err.pack_started = False  # type: ignore[attr-defined]
        raise err from e

    # The same snapshot as the exports (ledger_snapshot): one private copy, and the pack fails closed when the
    # log is replaced or gets shorter while it is copied. Both passes (the chain check, then the records) read
    # the copy, which is removed when the records are written.
    try:
        with ledger_snapshot(file_path) as snapshot:
            check = inspect_ledger(snapshot)
            if check["read_error"]:
                raise PackReadError(check["error"])
            tally = _write_pack_records(snapshot, check, out_dir, since_day=since_day, until_day=until_day,
                                        fmt_name=fmt_name, include_preview=include_preview,
                                        records_name=records_name)
    except PackReadError:
        raise
    except EvidenceLedgerError as e:
        raise PackReadError(str(e)) from e
    except OSError as e:
        if not hasattr(e, "pack_started"):
            e.pack_started = False  # type: ignore[attr-defined]  # nothing is on disk yet
        raise

    undated = tally["undated"]
    included = tally["included"]
    range_first = tally["range_first"]
    range_last = tally["range_last"]
    first_ts = tally["first_ts"]
    last_ts = tally["last_ts"]
    verdicts = tally["verdicts"]
    agents = tally["agents"]
    rules = tally["rules"]
    files: Dict[str, Any] = {records_name: tally["records_entry"]}

    chain = {
        "records": check["total"],
        "verified": check["valid"] is True,
        "break_index": None if check["valid"] else check["broken_index"],
        "error": None if check["valid"] else check["error"],
        "truncated_tail": check["truncated_tail"] is True,
        "tip_record_hash": check["tip_record_hash"],
        "range_records": included,
        "range_first": range_first,
        "range_last": range_last,
    }
    summary = {
        "generator": generator,
        "period": {"since": since_day, "until": until_day},
        "records": included,
        "undated": undated,
        "undated_included": not has_range,
        "first_timestamp": first_ts,
        "last_timestamp": last_ts,
        "verdicts": _sorted_counts(verdicts),
        "agents": _sorted_counts(agents),
        "rules": _sorted_counts(rules),
    }
    files["chain.json"] = _write_new(os.path.join(out_dir, "chain.json"), (_json_js(chain) + "\n").encode("utf-8"))
    files["summary.json"] = _write_new(os.path.join(out_dir, "summary.json"), _summary_text(summary).encode("utf-8"))
    files["controls.md"] = _write_new(os.path.join(out_dir, "controls.md"), CONTROLS_TEXT.encode("utf-8"))
    files["README.txt"] = _write_new(os.path.join(out_dir, "README.txt"), readme_text(records_name).encode("utf-8"))
    current = now if now is not None else datetime.now(timezone.utc)
    manifest = {
        "generator": generator,
        "pack_time_utc": current.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "files": files,
    }
    # Written last: its presence means every file above was written.
    _write_new(os.path.join(out_dir, "manifest.json"), (_json_js(manifest) + "\n").encode("utf-8"))
    return {"valid": check["valid"] is True, "total": check["total"], "records": included,
            "undated": undated, "files": files, "error": chain["error"], "tip_record_hash": chain["tip_record_hash"]}
