"""
Signed per-agent, per-action evidence export (JSON and CSV) for compliance platforms.

Builds on the local SHA-256 hash-chained evidence ledger (~/.zn/evidence.jsonl or ZN_HOME).
Produces deterministic JSON or CSV (LF line endings, fields quoted as in RFC 4180, with spreadsheet
formula-injection protection)
grouped and summarized by agent and action (tool_name), plus a detached cryptographic signature
file (<output>.sig.json) that can be verified offline.

Zero external dependencies: HMAC-SHA256 uses Python's standard library (hmac, hashlib, secrets).
Optional asymmetric Ed25519 signing/verification uses `cryptography` when installed or a trusted
`openssl` binary (one that no ordinary account can change, and never a .cmd or .bat wrapper); if
neither is available, Ed25519 operations fail closed. On Windows the HMAC signing key and its
folder must be readable only by the current account, SYSTEM and Administrators.
"""

from __future__ import annotations

import base64
import errno
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from ._safe_io import open_regular
from .evidence import EVIDENCE_FILE, EvidenceLedgerError
from . import evidence_trust as _trust
from .evidence_pack import parse_day
from .evidence_timesketch import (
    _read_error_check,
    csv_cell,
    inspect_ledger,
    ledger_snapshot,
    timesketch_micros,
)
from .stats import zn_home

SCHEMA_VERSION = "1.0"
ACTION_EXPORT_FORMATS = ("json", "csv")
SIGN_ALGORITHMS = ("hmac-sha256", "ed25519")
DEFAULT_SIGNING_KEY_FILE = "export-signing.key"
MIN_HMAC_KEY_BYTES = 32
MAX_KEY_FILE_BYTES = 65536
MAX_SIG_FILE_BYTES = 1024 * 1024
OPENSSL_TIMEOUT_S = 5.0
DEFAULT_MAX_ROWS = 50_000

ACTION_CSV_HEADERS = [
    "event_id",
    "timestamp",
    "agent",
    "action",
    "phase",
    "verdict",
    "outcome",
    "rule",
    "engine",
    "payload_sha256",
    "record_hash",
    "prev_hash",
    "chain_index",
    "chain_verified",
]

_HEX_RE = re.compile(r"^[0-9a-fA-F]+$")
_KID_RE = re.compile(r"^[0-9a-f]{16}$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_SPKI_ED25519_PREFIX = bytes.fromhex("302a300506032b6570032100")


class ExportOptionError(ValueError):
    """Invalid caller option (format, date range, algorithm, or filter)."""


class ExportSignError(Exception):
    """Signing or signature verification could not be completed safely."""


def _str_field(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        return value
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def _outcome_of(verdict: str) -> str:
    v = verdict.lower()
    if v in ("block", "deny"):
        return "blocked"
    if v == "allow":
        return "allowed"
    if v == "shadow":
        return "shadow"
    return "other"


def _canonical_json(obj: Any) -> bytes:
    """Deterministic compact UTF-8 JSON with sorted keys."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _utc_now(now: Optional[datetime] = None) -> str:
    current = now if now is not None else datetime.now(timezone.utc)
    return current.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _new_bucket() -> Dict[str, int]:
    return {"total": 0, "allowed": 0, "blocked": 0, "shadow": 0, "other": 0}


def _bump_bucket(bucket: Dict[str, int], outcome: str) -> None:
    bucket["total"] += 1
    if outcome in bucket:
        bucket[outcome] += 1
    else:
        bucket["other"] += 1


def validate_action_export_options(
    *,
    fmt: str = "json",
    since: Optional[str] = None,
    until: Optional[str] = None,
    sign_alg: str = "hmac-sha256",
) -> Dict[str, Any]:
    """Validate format, UTC date bounds, and signing algorithm. Raises ExportOptionError."""
    norm_fmt = (fmt or "json").lower()
    if norm_fmt not in ACTION_EXPORT_FORMATS:
        raise ExportOptionError(f"unknown --format {fmt!r}. Valid formats for evidence actions are json and csv.")
    norm_alg = (sign_alg or "hmac-sha256").lower()
    if norm_alg not in SIGN_ALGORITHMS:
        raise ExportOptionError(f"unknown --sign-alg {sign_alg!r}. Valid algorithms are hmac-sha256 and ed25519.")
    since_day: Optional[str] = None
    if since is not None:
        since_day = parse_day(since)
        if since_day is None:
            raise ExportOptionError(f"invalid --since date {since!r}. Use YYYY-MM-DD (UTC).")
    until_day: Optional[str] = None
    if until is not None:
        until_day = parse_day(until)
        if until_day is None:
            raise ExportOptionError(f"invalid --until date {until!r}. Use YYYY-MM-DD (UTC).")
    if since_day is not None and until_day is not None and since_day > until_day:
        raise ExportOptionError(f"--since ({since_day}) is after --until ({until_day}).")
    return {"format": norm_fmt, "since": since_day, "until": until_day, "sign_alg": norm_alg}


def _csv_headers(include_preview: bool) -> List[str]:
    return ACTION_CSV_HEADERS + (["reason", "payload_preview"] if include_preview else [])


def _truncation_notice(exported: int, matched: int, max_rows: int) -> str:
    return (
        f"TRUNCATED: this export lists {exported} of {matched} matching records "
        f"(row cap {max_rows}). It is not a complete export."
    )


def _render_csv(
    rows: List[Dict[str, Any]],
    include_preview: bool,
    truncation: Optional[str] = None,
) -> str:
    headers = _csv_headers(include_preview)
    out = [",".join(headers) + "\n"]
    for row in rows:
        cells = [csv_cell(_str_field(row.get(h))) for h in headers]
        out.append(",".join(cells) + "\n")
    if truncation:
        # A last row that cannot be mistaken for an action: the first cell says TRUNCATED.
        cells = [csv_cell(truncation)] + [csv_cell("") for _ in headers[1:]]
        out.append(",".join(cells) + "\n")
    return "".join(out)


def _sorted_by_agent(raw_agents: Dict[str, Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    ordered: Dict[str, Dict[str, Any]] = {}
    for agent_name in sorted(raw_agents):
        entry = raw_agents[agent_name]
        actions_map = entry["actions"]
        ordered[agent_name] = {
            "total": entry["total"],
            "allowed": entry["allowed"],
            "blocked": entry["blocked"],
            "shadow": entry["shadow"],
            "other": entry["other"],
            "actions": {act: actions_map[act] for act in sorted(actions_map)},
        }
    return ordered


def export_agent_actions(
    file_path: Optional[str] = None,
    *,
    format: str = "json",
    agent: Optional[str] = None,
    action: Optional[str] = None,
    since: Optional[str] = None,
    until: Optional[str] = None,
    include_preview: bool = False,
    generator: str = "zn-gate-py",
    now: Optional[datetime] = None,
    max_rows: int = DEFAULT_MAX_ROWS,
) -> Dict[str, Any]:
    """
    Export per-agent, per-action evidence records from the ledger as JSON or CSV.

    Reads a single immutable snapshot of the ledger so the hash-chain check and exported
    rows cover the exact same bytes. Never includes payload_preview unless include_preview=True.
    """
    opts = validate_action_export_options(fmt=format, since=since, until=until)
    if not isinstance(max_rows, int) or isinstance(max_rows, bool) or max_rows < 1:
        raise ValueError("max_rows must be a positive integer.")
    norm_fmt: str = opts["format"]
    since_day: Optional[str] = opts["since"]
    until_day: Optional[str] = opts["until"]
    has_range = since_day is not None or until_day is not None
    target_path = file_path if file_path else EVIDENCE_FILE
    exported_at = _utc_now(now)

    try:
        with ledger_snapshot(target_path) as snapshot:
            check = inspect_ledger(snapshot)
    except EvidenceLedgerError as e:
        check = _read_error_check(str(e))

    if check["read_error"]:
        return {
            "content": "",
            "format": norm_fmt,
            "export_format": f"agent-actions-{norm_fmt}",
            "valid": False,
            "read_error": True,
            "error": check["error"],
            "total": 0,
            "matched_records": 0,
            "max_rows": max_rows,
            "truncated": False,
            "ledger_total": 0,
            "undated_skipped": 0,
            "broken_index": None,
            "tip_record_hash": None,
            "first_timestamp": None,
            "last_timestamp": None,
            "matched_first_timestamp": None,
            "matched_last_timestamp": None,
            "exported_at": exported_at,
            "generator": generator,
            "period": {"since": since_day, "until": until_day},
            "filters": {"agent": agent, "action": action},
            "by_agent": {},
        }

    rows: List[Dict[str, Any]] = []
    by_agent_raw: Dict[str, Dict[str, Any]] = {}
    undated_skipped = 0
    matched_records = 0
    truncated = False
    first_ts: Optional[str] = None
    last_ts: Optional[str] = None
    matched_first_ts: Optional[str] = None
    matched_last_ts: Optional[str] = None

    for index, rec, verified in check["rows"]:
        ts_raw = rec.get("timestamp")
        ts = ts_raw if isinstance(ts_raw, str) and timesketch_micros(ts_raw) != "" else ""
        if has_range:
            if not ts:
                undated_skipped += 1
                continue
            day = ts[:10]
            if (since_day is not None and day < since_day) or (until_day is not None and day > until_day):
                continue

        agent_raw = rec.get("agent_environment")
        agent_name = agent_raw if isinstance(agent_raw, str) and agent_raw != "" else "unknown"
        action_raw = rec.get("tool_name")
        action_name = action_raw if isinstance(action_raw, str) and action_raw != "" else "unknown"

        if agent is not None and agent_name != agent:
            continue
        if action is not None and action_name != action:
            continue

        verdict = _str_field(rec.get("verdict"))
        outcome = _outcome_of(verdict)

        entry: Dict[str, Any] = {
            "event_id": _str_field(rec.get("id")),
            "timestamp": ts,
            "agent": agent_name,
            "action": action_name,
            "phase": _str_field(rec.get("phase")),
            "verdict": verdict,
            "outcome": outcome,
            "rule": _str_field(rec.get("rule")),
            "engine": _str_field(rec.get("engine")),
            "payload_sha256": _str_field(rec.get("payload_sha256")),
            "record_hash": _str_field(rec.get("record_hash")),
            "prev_hash": _str_field(rec.get("prev_hash")),
            "chain_index": index,
            "chain_verified": bool(verified),
        }
        if include_preview:
            entry["reason"] = _str_field(rec.get("reason"))
            entry["payload_preview"] = _str_field(rec.get("payload_preview"))

        matched_records += 1
        exported = len(rows) < max_rows
        if exported:
            rows.append(entry)
        else:
            truncated = True
        if ts:
            # first/last describe the rows that are in the export; matched_* cover every match.
            if matched_first_ts is None:
                matched_first_ts = ts
            matched_last_ts = ts
            if exported:
                if first_ts is None:
                    first_ts = ts
                last_ts = ts

        agent_bucket = by_agent_raw.get(agent_name)
        if agent_bucket is None:
            agent_bucket = {**_new_bucket(), "actions": {}}
            by_agent_raw[agent_name] = agent_bucket
        _bump_bucket(agent_bucket, outcome)
        act_bucket = agent_bucket["actions"].get(action_name)
        if act_bucket is None:
            act_bucket = _new_bucket()
            agent_bucket["actions"][action_name] = act_bucket
        _bump_bucket(act_bucket, outcome)

    by_agent = _sorted_by_agent(by_agent_raw)
    export_format = f"agent-actions-{norm_fmt}"
    chain_verified = check["valid"] is True
    break_index = None if chain_verified else check["broken_index"]

    if norm_fmt == "csv":
        notice = _truncation_notice(len(rows), matched_records, max_rows) if truncated else None
        content = _render_csv(rows, include_preview, notice)
    else:
        doc = {
            "schema_version": SCHEMA_VERSION,
            "export_format": export_format,
            "exported_at": exported_at,
            "generator": generator,
            "period": {"since": since_day, "until": until_day},
            "filters": {"agent": agent, "action": action},
            "ledger": {
                "total_records": check["total"],
                "matched_records": matched_records,
                "exported_records": len(rows),
                "max_rows": max_rows,
                "truncated": truncated,
                "truncation_notice": _truncation_notice(len(rows), matched_records, max_rows) if truncated else None,
                "undated_skipped": undated_skipped,
                "chain_verified": chain_verified,
                "chain_break_index": break_index,
                "tip_record_hash": check["tip_record_hash"],
                "first_timestamp": first_ts,
                "last_timestamp": last_ts,
                "matched_first_timestamp": matched_first_ts,
                "matched_last_timestamp": matched_last_ts,
            },
            "by_agent": by_agent,
            "actions": rows,
        }
        content = json.dumps(doc, indent=2, ensure_ascii=False) + "\n"

    return {
        "content": content,
        "format": norm_fmt,
        "export_format": export_format,
        "valid": chain_verified,
        "read_error": False,
        "error": check["error"],
        "total": len(rows),
        "matched_records": matched_records,
        "max_rows": max_rows,
        "truncated": truncated,
        "ledger_total": check["total"],
        "undated_skipped": undated_skipped,
        "broken_index": break_index,
        "tip_record_hash": check["tip_record_hash"],
        "first_timestamp": first_ts,
        "last_timestamp": last_ts,
        "matched_first_timestamp": matched_first_ts,
        "matched_last_timestamp": matched_last_ts,
        "exported_at": exported_at,
        "generator": generator,
        "period": {"since": since_day, "until": until_day},
        "filters": {"agent": agent, "action": action},
        "by_agent": by_agent,
    }


# --------------------------------------------------------------------------- signing & verification

def default_signing_key_path() -> str:
    return os.path.join(zn_home(), DEFAULT_SIGNING_KEY_FILE)


def _read_key_file(key_path: str) -> bytes:
    if os.path.islink(key_path):
        raise ExportSignError(f"Signing key path must not be a symbolic link: {key_path}")
    try:
        with open_regular(key_path) as f:
            data = f.read(MAX_KEY_FILE_BYTES + 1)
    except OSError as e:
        raise ExportSignError(f"Cannot read signing key {key_path}: {e.strerror or e}") from e
    if len(data) > MAX_KEY_FILE_BYTES:
        raise ExportSignError(f"Signing key file is too large: {key_path}")
    return data


def _decode_hmac_key(raw: bytes) -> bytes:
    stripped = raw.strip()
    if len(stripped) >= MIN_HMAC_KEY_BYTES * 2 and len(stripped) % 2 == 0:
        try:
            text = stripped.decode("ascii")
            if _HEX_RE.fullmatch(text):
                return bytes.fromhex(text)
        except UnicodeDecodeError:
            pass
    if len(raw) >= MIN_HMAC_KEY_BYTES:
        return raw
    raise ExportSignError(f"HMAC signing key must be at least {MIN_HMAC_KEY_BYTES} bytes (256 bits).")


def _assert_posix_symlinked_ancestors(key_dir: str, euid: int) -> None:
    """POSIX: walks the path as written (not resolved). A link in it is a place another account
    could re-point after the checks, so each link must belong to root or the current user, and the
    folder that holds it must pass the same stability rule as the folders above the key."""
    p = os.path.dirname(os.path.abspath(key_dir))
    while True:
        up = os.path.dirname(p)
        if up == p:
            return
        lst = os.lstat(p)
        if stat.S_ISLNK(lst.st_mode):
            if lst.st_uid not in (0, euid):
                raise ExportSignError(
                    f"Refused signing key path through a symbolic link owned by another account: {p}"
                )
            hst = os.stat(up)
            if hst.st_uid not in (0, euid) or (
                hst.st_mode & 0o022
                and not (hst.st_mode & stat.S_ISVTX and lst.st_uid in (0, euid))
            ):
                raise ExportSignError(
                    f"The signing key path goes through the symbolic link {p}, which sits in a folder "
                    f"other accounts could change ({up}, mode {oct(hst.st_mode & 0o7777)}), so they could "
                    f"re-point it at another key. Use the real path, or keep the link under a folder you control."
                )
        p = up


def _assert_posix_ancestors_stable(key_dir: str, euid: int) -> None:
    """POSIX: every folder above the key folder must be owned by root or the current user and not
    writable by group or others, so nobody else can rename the key folder away and put another one
    in its place. A sticky folder (such as /tmp) that others can write to is accepted only when the
    entry below it belongs to root or the current user, because sticky stops others renaming it."""
    child = os.path.realpath(key_dir)
    cst = os.lstat(child)
    anc = os.path.dirname(child)
    while anc != child:
        ast = os.lstat(anc)
        if not stat.S_ISDIR(ast.st_mode):
            raise ExportSignError(f"Refused signing key path with a non-folder ancestor: {anc}")
        if ast.st_uid not in (0, euid):
            raise ExportSignError(
                f"Refused signing key under a folder owned by another account: {anc}. "
                f"Keep the key under a folder tree that only you and root control."
            )
        if ast.st_mode & 0o022:
            sticky = bool(ast.st_mode & stat.S_ISVTX)
            if not (sticky and cst.st_uid in (0, euid)):
                raise ExportSignError(
                    f"The folder {anc} above the signing key can be changed by other accounts "
                    f"(mode {oct(ast.st_mode & 0o7777)}), so they could replace the key folder. "
                    f"Run: chmod go-w {anc}, or keep the key under a folder you control."
                )
        child, cst = anc, ast
        anc = os.path.dirname(child)


def _assert_posix_key_private(key_path: str) -> None:
    """POSIX: an existing key must be a regular file owned by the current user with no group or
    other permission bits, in a folder that is owned by the current user and that group and others
    cannot write to, and no folder above it may let another account replace it. An existing key is never changed silently."""
    if not hasattr(os, "geteuid"):
        return
    euid = os.geteuid()
    try:
        st = os.lstat(key_path)
        if stat.S_ISLNK(st.st_mode):
            raise ExportSignError(f"Refused signing key that is a symbolic link: {key_path}")
        if not stat.S_ISREG(st.st_mode):
            raise ExportSignError(f"Refused signing key that is not a regular file: {key_path}")
        if st.st_uid != euid:
            raise ExportSignError(f"Refused signing key not owned by the current user: {key_path}")
        if st.st_mode & 0o077:
            raise ExportSignError(
                f"The signing key {key_path} can be read by other accounts (mode {oct(st.st_mode & 0o777)}). "
                f"Run: chmod 600 {key_path}"
            )
        parent = os.path.dirname(os.path.abspath(key_path))
        pst = os.lstat(parent)
        if stat.S_ISLNK(pst.st_mode) or not stat.S_ISDIR(pst.st_mode):
            raise ExportSignError(f"Refused signing key folder that is not a plain folder: {parent}")
        if pst.st_uid != euid:
            raise ExportSignError(f"Refused signing key folder not owned by the current user: {parent}")
        if pst.st_mode & 0o022:
            raise ExportSignError(
                f"The folder {parent} can be changed by other accounts (mode {oct(pst.st_mode & 0o777)}), "
                f"so the signing key in it could be replaced. Run: chmod go-w {parent}"
            )
        _assert_posix_symlinked_ancestors(parent, euid)
        _assert_posix_ancestors_stable(parent, euid)
    except OSError as e:
        raise ExportSignError(f"Cannot check the access to the signing key {key_path}: {e.strerror or e}") from e


def _reject_parent_traversal(key_path: str) -> None:
    """A key path with a ".." component is refused: after a link, ".." leaves the folder the link
    points to, so the path as written and the path the checks walk can differ, and the link could
    be re-pointed between the checks and the read. Use a path without ".." components."""
    text = os.fspath(key_path)
    seps = r"[\\/]" if _trust._is_windows() else "/"
    if ".." in re.split(seps, text):
        raise ExportSignError(
            f"Refused signing key path with a '..' component: {text}. Use a path without '..'."
        )


def _assert_key_private(key_path: str) -> None:
    """Windows only: the key file and its folder must grant access to no one but the current
    account, SYSTEM and Administrators. Fails closed. POSIX keys keep the 0600 mode check made
    by the OS at creation."""
    _reject_parent_traversal(key_path)
    if not _trust._is_windows():
        _assert_posix_key_private(key_path)
        return
    try:
        _trust.assert_owner_only_access(key_path, is_dir=False)
        parent = os.path.dirname(os.path.abspath(key_path))
        _trust.assert_owner_only_access(parent, is_dir=True)
        _trust.assert_ancestors_not_replaceable_windows(parent)
    except ValueError as e:
        raise ExportSignError(str(e)) from e
    except OSError as e:
        raise ExportSignError(f"Cannot check the access to the signing key {key_path}: {e.strerror or e}") from e


def load_or_create_hmac_key(key_path: str, *, create: bool = True) -> bytes:
    """Load an HMAC-SHA256 key from key_path, or generate a 256-bit key atomically (0600) if missing."""
    _reject_parent_traversal(key_path)
    if os.path.lexists(key_path):
        _assert_key_private(key_path)
        return _decode_hmac_key(_read_key_file(key_path))
    if not create:
        raise ExportSignError(f"Signing key not found: {key_path}")
    parent = os.path.dirname(key_path)
    if parent:
        made_parent = not os.path.isdir(parent)
        os.makedirs(parent, mode=0o700, exist_ok=True)
        if _trust._is_windows():
            # Before any key is written: a new folder is made owner-only, an existing one must
            # already be (the check refuses a shared or permissive folder).
            try:
                if made_parent:
                    _trust.secure_private_key_dir(parent)
                else:
                    _trust.assert_owner_only_access(os.path.abspath(parent), is_dir=True)
                _trust.assert_ancestors_not_replaceable_windows(os.path.abspath(parent))
            except ValueError as e:
                raise ExportSignError(str(e)) from e
            except OSError as e:
                raise ExportSignError(f"Cannot check the access to {parent}: {e.strerror or e}") from e
    key_bytes = secrets.token_bytes(32)
    payload = (key_bytes.hex() + "\n").encode("ascii")
    flags = (
        os.O_WRONLY
        | os.O_CREAT
        | os.O_EXCL
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_BINARY", 0)
    )
    try:
        fd = os.open(key_path, flags, 0o600)
    except FileExistsError:
        # Another process made the key first: check the folder and the file before reading it.
        _assert_key_private(key_path)
        return _decode_hmac_key(_read_key_file(key_path))
    except OSError as e:
        raise ExportSignError(f"Cannot create signing key {key_path}: {e.strerror or e}") from e
    try:
        try:
            if os.name == "posix":
                os.fchmod(fd, 0o600)
            _write_all(fd, payload)
        finally:
            os.close(fd)
    except BaseException as e:
        # A partial key would be read back as a different (or invalid) key later: remove it.
        try:
            os.unlink(key_path)
        except OSError:
            pass
        if isinstance(e, OSError):
            raise ExportSignError(f"Cannot write signing key {key_path}: {e.strerror or e}") from e
        raise
    try:
        _assert_key_private(key_path)
    except ExportSignError:
        try:
            os.unlink(key_path)
        except OSError:
            pass
        raise
    return key_bytes


def _write_all(fd: int, data: bytes) -> None:
    """Writes every byte of data to fd; os.write may write fewer bytes than asked. Raises OSError."""
    view = memoryview(data)
    while view:
        n = os.write(fd, view)
        if not isinstance(n, int) or n <= 0 or n > len(view):
            raise OSError(errno.EIO, "the signing key could not be written in full")
        view = view[n:]


def _openssl_tempdir() -> str:
    """A private temporary folder for the openssl fallback (owner-only, checked; see evidence_trust)."""
    try:
        return _trust.make_private_tempdir("zn-ed25519-")
    except ValueError as e:
        raise ExportSignError(f"Cannot use openssl: {e}") from e
    except OSError as e:
        raise ExportSignError(f"Cannot use openssl: no private temporary folder ({e.strerror or e}).") from e


def hmac_kid(key_bytes: bytes) -> str:
    return hashlib.sha256(key_bytes).hexdigest()[:16]


def _find_openssl() -> Optional[str]:
    """Locate a trusted openssl: well-known system folders first, then absolute PATH directories.

    The binary is handed the private key path, so it is used only when no ordinary account can
    change it (see evidence_trust.is_trusted_openssl_binary); a planted binary earlier on PATH is
    skipped. Windows accepts openssl.exe only, never a .cmd or .bat wrapper."""
    if os.name == "nt":
        name = "openssl.exe"
        known = [r"C:\Program Files\OpenSSL-Win64\bin\openssl.exe", r"C:\Program Files\Git\usr\bin\openssl.exe"]
    else:
        name = "openssl"
        known = ["/usr/bin/openssl", "/usr/local/bin/openssl", "/opt/homebrew/bin/openssl"]
    candidates = list(known)
    for d in os.environ.get("PATH", "").split(os.pathsep):
        if d and os.path.isabs(d):
            candidates.append(os.path.join(d, name))
    seen = set()
    for cand in candidates:
        if cand in seen:
            continue
        seen.add(cand)
        try:
            if not stat.S_ISREG(os.stat(cand).st_mode) or not os.access(cand, os.X_OK):
                continue
        except OSError:
            continue
        if _trust.is_trusted_openssl_binary(cand):
            return cand
    return None


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64u_decode(text: str) -> bytes:
    if not isinstance(text, str) or not text:
        raise ExportSignError("Invalid base64url signature.")
    pad = "=" * ((4 - len(text) % 4) % 4)
    try:
        return base64.urlsafe_b64decode(text + pad)
    except Exception as e:
        raise ExportSignError("Invalid base64url signature.") from e


def _ed25519_kid_from_spki_der(spki_der: bytes) -> str:
    if len(spki_der) == len(_SPKI_ED25519_PREFIX) + 32 and spki_der.startswith(_SPKI_ED25519_PREFIX):
        raw_pub = spki_der[-32:]
        return hashlib.sha256(raw_pub).hexdigest()[:16]
    return hashlib.sha256(spki_der).hexdigest()[:16]


def _ed25519_sign(message: bytes, key_path: str) -> Tuple[str, str]:
    """Return (kid, base64url_sig) using cryptography if installed, else openssl pkeyutl."""
    _assert_key_private(key_path)
    pem = _read_key_file(key_path)
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey  # type: ignore[import-not-found]
        from cryptography.hazmat.primitives.serialization import (  # type: ignore[import-not-found]
            Encoding,
            PublicFormat,
            load_pem_private_key,
        )
        priv = load_pem_private_key(pem, password=None)
        if not isinstance(priv, Ed25519PrivateKey):
            raise ExportSignError("Key file is not an Ed25519 private key.")
        spki = priv.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
        sig = priv.sign(message)
        return _ed25519_kid_from_spki_der(spki), _b64u_encode(sig)
    except ImportError:
        pass
    except ExportSignError:
        raise
    except Exception as e:
        raise ExportSignError(f"Ed25519 signing failed: {e}") from e

    openssl = _find_openssl()
    if not openssl:
        raise ExportSignError("Ed25519 signing requires the 'cryptography' package or a trusted 'openssl' binary.")
    tmp_dir = _openssl_tempdir()
    try:
        msg_path = os.path.join(tmp_dir, "msg.bin")
        sig_path = os.path.join(tmp_dir, "sig.bin")
        with open(msg_path, "wb") as f:
            f.write(message)
        pub_proc = subprocess.run(
            [openssl, "pkey", "-in", key_path, "-pubout", "-outform", "DER"],
            capture_output=True,
            timeout=OPENSSL_TIMEOUT_S,
            shell=False,
        )
        if pub_proc.returncode != 0 or not pub_proc.stdout:
            raise ExportSignError("Could not derive Ed25519 public key with openssl.")
        kid = _ed25519_kid_from_spki_der(pub_proc.stdout)
        sign_proc = subprocess.run(
            [openssl, "pkeyutl", "-sign", "-inkey", key_path, "-rawin", "-in", msg_path, "-out", sig_path],
            capture_output=True,
            timeout=OPENSSL_TIMEOUT_S,
            shell=False,
        )
        if sign_proc.returncode != 0:
            raise ExportSignError("Ed25519 signing with openssl failed.")
        with open(sig_path, "rb") as f:
            sig = f.read()
        if len(sig) != 64:
            raise ExportSignError("Unexpected Ed25519 signature length.")
        return kid, _b64u_encode(sig)
    except subprocess.TimeoutExpired as e:
        raise ExportSignError("openssl timed out during Ed25519 signing.") from e
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _ed25519_verify(message: bytes, sig_b64u: str, expected_kid: str, key_path: str) -> bool:
    """Verify an Ed25519 signature using a trusted PEM public (or private) key file."""
    sig = _b64u_decode(sig_b64u)
    if len(sig) != 64:
        return False
    pem = _read_key_file(key_path)
    is_private = b"PRIVATE KEY" in pem

    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import (
            Ed25519PrivateKey,
            Ed25519PublicKey,
        )
        from cryptography.hazmat.primitives.serialization import (
            Encoding,
            PublicFormat,
            load_pem_private_key,
            load_pem_public_key,
        )
        pub: Any
        if is_private:
            priv = load_pem_private_key(pem, password=None)
            if not isinstance(priv, Ed25519PrivateKey):
                return False
            pub = priv.public_key()
        else:
            pub = load_pem_public_key(pem)
            if not isinstance(pub, Ed25519PublicKey):
                return False
        spki = pub.public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
        if not hmac.compare_digest(_ed25519_kid_from_spki_der(spki), expected_kid):
            return False
        pub.verify(sig, message)
        return True
    except ImportError:
        pass
    except Exception:
        return False

    openssl = _find_openssl()
    if not openssl:
        raise ExportSignError("Ed25519 verification requires the 'cryptography' package or a trusted 'openssl' binary.")
    tmp_dir = _openssl_tempdir()
    try:
        msg_path = os.path.join(tmp_dir, "msg.bin")
        sig_path = os.path.join(tmp_dir, "sig.bin")
        pub_pem_path = os.path.join(tmp_dir, "pub.pem")
        with open(msg_path, "wb") as f:
            f.write(message)
        with open(sig_path, "wb") as f:
            f.write(sig)
        if is_private:
            der_cmd = [openssl, "pkey", "-in", key_path, "-pubout", "-outform", "DER"]
            pem_cmd = [openssl, "pkey", "-in", key_path, "-pubout", "-out", pub_pem_path]
            pem_proc = subprocess.run(pem_cmd, capture_output=True, timeout=OPENSSL_TIMEOUT_S, shell=False)
            if pem_proc.returncode != 0:
                return False
            verify_key = pub_pem_path
        else:
            der_cmd = [openssl, "pkey", "-pubin", "-in", key_path, "-pubout", "-outform", "DER"]
            verify_key = key_path
        der_proc = subprocess.run(der_cmd, capture_output=True, timeout=OPENSSL_TIMEOUT_S, shell=False)
        if der_proc.returncode != 0 or not der_proc.stdout:
            return False
        if not hmac.compare_digest(_ed25519_kid_from_spki_der(der_proc.stdout), expected_kid):
            return False
        ver_proc = subprocess.run(
            [openssl, "pkeyutl", "-verify", "-pubin", "-inkey", verify_key, "-rawin", "-in", msg_path, "-sigfile", sig_path],
            capture_output=True,
            timeout=OPENSSL_TIMEOUT_S,
            shell=False,
        )
        return ver_proc.returncode == 0
    except subprocess.TimeoutExpired as e:
        raise ExportSignError("openssl timed out during Ed25519 verification.") from e
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def build_export_statement(export_result: Dict[str, Any], export_bytes: bytes) -> Dict[str, Any]:
    """Build the canonical statement signed for an agent-action export.

    Raises ValueError for the result of a log that could not be read: there is nothing to sign."""
    if export_result.get("read_error") is True:
        raise ValueError("Cannot sign an export of a ledger that could not be read.")
    return {
        "schema_version": SCHEMA_VERSION,
        "export_format": export_result["export_format"],
        "export_sha256": hashlib.sha256(export_bytes).hexdigest(),
        "records": export_result["total"],
        "matched_records": export_result["matched_records"],
        "max_rows": export_result["max_rows"],
        "truncated": export_result["truncated"] is True,
        "ledger_total": export_result["ledger_total"],
        "chain_verified": export_result["valid"] is True,
        "chain_break_index": export_result["broken_index"],
        "tip_record_hash": export_result["tip_record_hash"],
        "first_timestamp": export_result["first_timestamp"],
        "last_timestamp": export_result["last_timestamp"],
        "matched_first_timestamp": export_result["matched_first_timestamp"],
        "matched_last_timestamp": export_result["matched_last_timestamp"],
        "period": export_result["period"],
        "filters": export_result["filters"],
        "exported_at": export_result["exported_at"],
        "generator": export_result["generator"],
    }


def sign_export_bytes(
    export_result: Dict[str, Any],
    export_bytes: bytes,
    *,
    alg: str = "hmac-sha256",
    key_path: Optional[str] = None,
) -> Dict[str, Any]:
    """Sign an agent-action export and return the detached signature envelope dict."""
    norm_alg = (alg or "hmac-sha256").lower()
    if norm_alg not in SIGN_ALGORITHMS:
        raise ExportOptionError(f"unknown --sign-alg {alg!r}. Valid algorithms are hmac-sha256 and ed25519.")
    statement = build_export_statement(export_result, export_bytes)
    message = _canonical_json(statement)

    if norm_alg == "hmac-sha256":
        resolved_key = key_path if key_path else default_signing_key_path()
        key_bytes = load_or_create_hmac_key(resolved_key, create=(key_path is None))
        sig_hex = hmac.new(key_bytes, message, hashlib.sha256).hexdigest()
        sig_block = {"alg": "HMAC-SHA256", "kid": hmac_kid(key_bytes), "sig": sig_hex}
    else:
        if not key_path:
            raise ExportSignError("Ed25519 signing requires --sign-key pointing to a PEM private key.")
        kid, sig_b64u = _ed25519_sign(message, key_path)
        sig_block = {"alg": "Ed25519", "kid": kid, "sig": sig_b64u}

    return {
        "schema_version": SCHEMA_VERSION,
        "statement": statement,
        "signature": sig_block,
    }


def signature_envelope_text(envelope: Dict[str, Any]) -> str:
    return json.dumps(envelope, indent=2, ensure_ascii=False) + "\n"


def _sha256_regular_file(path: str) -> str:
    digest = hashlib.sha256()
    with open_regular(path) as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def verify_export_signature(
    export_path: str,
    sig_path: str,
    *,
    key_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Verify a signed agent-action export (JSON or CSV) against its detached .sig.json file.

    Fails closed on any read error, malformed envelope, file-hash mismatch, signature mismatch,
    missing trusted key, or unverified underlying ledger chain.
    """
    def _fail(msg: str, *, sig_ok: bool = False, hash_ok: bool = False, chain_ok: bool = False,
              alg: Optional[str] = None, kid: Optional[str] = None,
              records: Optional[int] = None, export_format: Optional[str] = None,
              truncated: Optional[bool] = None, matched_records: Optional[int] = None) -> Dict[str, Any]:
        return {
            "valid": False,
            "signature_valid": sig_ok,
            "hash_valid": hash_ok,
            "chain_verified": chain_ok,
            "alg": alg,
            "kid": kid,
            "records": records,
            "export_format": export_format,
            "truncated": truncated,
            "matched_records": matched_records,
            "error": msg,
        }

    if os.path.islink(export_path):
        return _fail(f"Refusing to verify a symbolic link: {export_path}")
    if os.path.islink(sig_path):
        return _fail(f"Refusing to read signature from a symbolic link: {sig_path}")

    try:
        actual_sha256 = _sha256_regular_file(export_path)
    except OSError as e:
        return _fail(f"Cannot read export file {export_path}: {e.strerror or e}")

    try:
        with open_regular(sig_path) as f:
            raw_sig = f.read(MAX_SIG_FILE_BYTES + 1)
    except OSError as e:
        return _fail(f"Cannot read signature file {sig_path}: {e.strerror or e}")
    if len(raw_sig) > MAX_SIG_FILE_BYTES:
        return _fail(f"Signature file is too large: {sig_path}")

    try:
        envelope = json.loads(raw_sig.decode("utf-8"))
    except Exception:
        return _fail("Signature file is not valid UTF-8 JSON.")
    if not isinstance(envelope, dict):
        return _fail("Signature file must be a JSON object.")

    statement = envelope.get("statement")
    sig_block = envelope.get("signature")
    if not isinstance(statement, dict) or not isinstance(sig_block, dict):
        return _fail("Signature file is missing 'statement' or 'signature'.")

    alg = sig_block.get("alg")
    kid = sig_block.get("kid")
    sig = sig_block.get("sig")
    if not isinstance(alg, str) or not isinstance(kid, str) or not isinstance(sig, str):
        return _fail("Signature block must contain string fields 'alg', 'kid', and 'sig'.")
    if not _KID_RE.fullmatch(kid):
        return _fail("Invalid key identifier (kid) in signature block.", alg=alg, kid=kid)

    expected_sha256 = statement.get("export_sha256")
    records = statement.get("records") if isinstance(statement.get("records"), int) else None
    export_format = statement.get("export_format") if isinstance(statement.get("export_format"), str) else None
    chain_ok = statement.get("chain_verified") is True

    if not isinstance(expected_sha256, str) or not _SHA256_RE.fullmatch(expected_sha256):
        return _fail("Statement is missing a valid export_sha256.", alg=alg, kid=kid, records=records, export_format=export_format)

    hash_ok = hmac.compare_digest(actual_sha256, expected_sha256)
    message = _canonical_json(statement)

    try:
        if alg == "HMAC-SHA256":
            resolved_key = key_path if key_path else default_signing_key_path()
            key_bytes = load_or_create_hmac_key(resolved_key, create=False)
            expected_sig = hmac.new(key_bytes, message, hashlib.sha256).hexdigest()
            sig_ok = (
                hmac.compare_digest(hmac_kid(key_bytes), kid)
                and hmac.compare_digest(expected_sig, sig.lower())
            )
        elif alg == "Ed25519":
            if not key_path:
                return _fail(
                    "Ed25519 verification requires --sign-key pointing to a trusted PEM public key.",
                    hash_ok=hash_ok, chain_ok=chain_ok, alg=alg, kid=kid, records=records, export_format=export_format,
                )
            sig_ok = _ed25519_verify(message, sig, kid, key_path)
        else:
            return _fail(
                f"Unsupported signature algorithm: {alg}",
                hash_ok=hash_ok, chain_ok=chain_ok, alg=alg, kid=kid, records=records, export_format=export_format,
            )
    except ExportSignError as e:
        return _fail(str(e), hash_ok=hash_ok, chain_ok=chain_ok, alg=alg, kid=kid, records=records, export_format=export_format)

    if not sig_ok:
        return _fail(
            "Signature verification failed: key mismatch or statement was modified.",
            sig_ok=False, hash_ok=hash_ok, chain_ok=chain_ok, alg=alg, kid=kid, records=records, export_format=export_format,
        )
    if not hash_ok:
        return _fail(
            "Export file hash mismatch: the exported file was modified after signing.",
            sig_ok=True, hash_ok=False, chain_ok=chain_ok, alg=alg, kid=kid, records=records, export_format=export_format,
        )
    if not chain_ok:
        return _fail(
            "Signature is valid, but the underlying evidence ledger chain did not verify when exported.",
            sig_ok=True, hash_ok=True, chain_ok=False, alg=alg, kid=kid, records=records, export_format=export_format,
        )
    truncated = statement.get("truncated")
    matched = statement.get("matched_records") if isinstance(statement.get("matched_records"), int) else None
    if not isinstance(truncated, bool):
        return _fail(
            "The signed statement does not say whether the export is complete (missing 'truncated').",
            sig_ok=True, hash_ok=True, chain_ok=True, alg=alg, kid=kid, records=records, export_format=export_format,
        )
    return {
        "valid": True,
        "signature_valid": True,
        "hash_valid": True,
        "chain_verified": True,
        "alg": alg,
        "kid": kid,
        "records": records,
        "export_format": export_format,
        "truncated": truncated,
        "matched_records": matched,
        "error": None,
    }
