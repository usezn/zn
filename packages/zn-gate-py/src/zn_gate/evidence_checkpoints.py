"""Hybrid Ed25519 + ML-DSA-65 (FIPS 204) signed checkpoints for the evidence ledger."""

from __future__ import annotations

import base64
import calendar
import datetime as _dt
import hashlib
import json
import ntpath
import os
import shlex
import re
import shutil
import stat
import struct
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Callable

ALGORITHM = "ed25519+ml-dsa-65"
ED25519_SPKI_LEN = 44
MLDSA65_SPKI_LEN = 1974
ED25519_SIG_LEN = 64
MLDSA65_SIG_LEN = 3309
MAX_SAFE_INT = 9007199254740991  # 2^53 - 1
GENESIS_HASH = "0" * 64

KEY_FP_PREFIX = b"zn-gate-key-v1\n"
CHECKPOINT_PREFIX = "zn-gate-checkpoint-v1\n"
PACK_PREFIX = "zn-gate-pack-v1\n"

SIDECAR_NAME = "evidence.checkpoints.jsonl"
PACK_SIG_NAME = "checkpoint.sig.json"
DEFAULT_INTERVAL_RECORDS = 100
DEFAULT_INTERVAL_SECONDS = 3600
OPENSSL_TIMEOUT_S = 1.0
WIN_TOOL_TIMEOUT_S = 5.0

HEX64_RE = re.compile(r"[0-9a-f]{64}")
UTC_TS_RE = re.compile(r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z")
B64_STD_RE = re.compile(r"[A-Za-z0-9+/]+=*")

CHECKPOINT_BODY_KEYS = (
    "algorithm",
    "key_fingerprint",
    "key_id",
    "kind",
    "next_key_fingerprint",
    "prev_checkpoint_hash",
    "record_count",
    "timestamp_utc",
    "tip_record_hash",
    "version",
)
CHECKPOINT_RECORD_KEYS = tuple(sorted((*CHECKPOINT_BODY_KEYS, "checkpoint_hash", "signatures")))

PACK_BODY_KEYS = (
    "algorithm",
    "chain_records",
    "chain_tip_record_hash",
    "key_fingerprint",
    "key_id",
    "kind",
    "manifest_sha256",
    "public_keys",
    "signed_at_utc",
    "version",
)
PACK_RECORD_KEYS = tuple(sorted((*PACK_BODY_KEYS, "signatures")))

KEY_FILES = {
    "ed_priv": "checkpoint-ed25519.key",
    "ed_pub": "checkpoint-ed25519.pub",
    "mldsa_priv": "checkpoint-mldsa65.key",
    "mldsa_pub": "checkpoint-mldsa65.pub",
}
PENDING_FILES = {
    "ed_priv": "pending-ed25519.key",
    "ed_pub": "pending-ed25519.pub",
    "mldsa_priv": "pending-mldsa65.key",
    "mldsa_pub": "pending-mldsa65.pub",
}

FILE_MODE = 0o600
DIR_MODE = 0o700


# ---------------- Canonical JSON & Strict Validators ----------------


def _escape_ascii_json_string(s: str) -> str:
    out = ['"']
    for ch in s:
        code = ord(ch)
        if ch == '"':
            out.append('\\"')
        elif ch == "\\":
            out.append("\\\\")
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\r":
            out.append("\\r")
        elif ch == "\t":
            out.append("\\t")
        elif ch == "\b":
            out.append("\\b")
        elif ch == "\f":
            out.append("\\f")
        elif code < 0x20 or code >= 0x7F:
            if code <= 0xFFFF:
                out.append(f"\\u{code:04x}")
            else:
                # Surrogate pair for non-BMP characters (matches UTF-16 JSON escaping).
                v = code - 0x10000
                hi = 0xD800 + (v >> 10)
                lo = 0xDC00 + (v & 0x3FF)
                out.append(f"\\u{hi:04x}\\u{lo:04x}")
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def canonical_json(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        if value < 0 or value > MAX_SAFE_INT:
            raise ValueError(f"Invalid canonical integer: {value}")
        return str(value)
    if isinstance(value, float):
        raise ValueError(f"Floats are not permitted in canonical JSON: {value}")
    if isinstance(value, str):
        return _escape_ascii_json_string(value)
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, dict):
        # Python str comparison sorts by Unicode code point.
        keys = sorted(value.keys())
        parts = []
        for k in keys:
            if not isinstance(k, str):
                raise ValueError(f"Non-string JSON key: {k!r}")
            parts.append(_escape_ascii_json_string(k) + ":" + canonical_json(value[k]))
        return "{" + ",".join(parts) + "}"
    raise ValueError(f"Unsupported canonical JSON type: {type(value).__name__}")


def is_valid_utc_timestamp(s: Any) -> bool:
    if not isinstance(s, str):
        return False
    m = UTC_TS_RE.fullmatch(s)
    if not m:
        return False
    year, month, day, hour, minute, second = (int(g) for g in m.groups())
    if year < 1970 or year > 9999:
        return False
    if month < 1 or month > 12:
        return False
    max_day = calendar.monthrange(year, month)[1]
    if day < 1 or day > max_day:
        return False
    if not (0 <= hour <= 23 and 0 <= minute <= 59 and 0 <= second <= 59):
        return False
    return True


def format_utc_timestamp(now: _dt.datetime | None = None) -> str:
    dt = now if now is not None else _dt.datetime.now(_dt.timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=_dt.timezone.utc)
    else:
        dt = dt.astimezone(_dt.timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def decode_canonical_base64(s: Any, expected_len: int | None = None) -> bytes | None:
    if not isinstance(s, str) or len(s) == 0 or len(s) % 4 != 0:
        return None
    if not B64_STD_RE.fullmatch(s):
        return None
    try:
        raw = base64.b64decode(s.encode("ascii"), validate=True)
    except Exception:
        return None
    if expected_len is not None and len(raw) != expected_len:
        return None
    # Strict canonical base64 round-trip (rejects non-zero trailing padding bits).
    if base64.b64encode(raw).decode("ascii") != s:
        return None
    return raw


def encode_canonical_pem(label: str, der: bytes) -> str:
    b64 = base64.b64encode(der).decode("ascii")
    lines = [b64[i : i + 64] for i in range(0, len(b64), 64)]
    return f"-----BEGIN {label}-----\n" + "\n".join(lines) + f"\n-----END {label}-----\n"


def decode_canonical_pem(pem_str: Any, expected_label: str, expected_der_len: int) -> bytes | None:
    if not isinstance(pem_str, str):
        return None
    header = f"-----BEGIN {expected_label}-----\n"
    footer = f"\n-----END {expected_label}-----\n"
    if not pem_str.startswith(header) or not pem_str.endswith(footer):
        return None
    body = pem_str[len(header) : len(pem_str) - len(footer)]
    if "\r" in body:
        return None
    lines = body.split("\n")
    if not lines:
        return None
    for i, line in enumerate(lines):
        if len(line) == 0 or len(line) > 64:
            return None
        if i < len(lines) - 1 and len(line) != 64:
            return None
    b64 = "".join(lines)
    der = decode_canonical_base64(b64, expected_der_len)
    if der is None:
        return None
    if encode_canonical_pem(expected_label, der) != pem_str:
        return None
    return der


def compute_key_fingerprint(ed_spki_der: bytes, mldsa_spki_der: bytes) -> str:
    if len(ed_spki_der) != ED25519_SPKI_LEN:
        raise ValueError(f"Invalid Ed25519 SPKI DER length: {len(ed_spki_der)}")
    if len(mldsa_spki_der) != MLDSA65_SPKI_LEN:
        raise ValueError(f"Invalid ML-DSA-65 SPKI DER length: {len(mldsa_spki_der)}")
    h = hashlib.sha256()
    h.update(KEY_FP_PREFIX)
    h.update(struct.pack(">I", ED25519_SPKI_LEN))
    h.update(ed_spki_der)
    h.update(struct.pack(">I", MLDSA65_SPKI_LEN))
    h.update(mldsa_spki_der)
    return h.hexdigest()


def key_id_from_fingerprint(fp: str) -> str:
    return "znck_" + fp[:32]


def checkpoint_signing_input(body: dict[str, Any]) -> bytes:
    return (CHECKPOINT_PREFIX + canonical_json(body)).encode("utf-8")


def pack_signing_input(body: dict[str, Any]) -> bytes:
    return (PACK_PREFIX + canonical_json(body)).encode("utf-8")


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _has_exact_keys(obj: Any, expected_sorted: tuple[str, ...]) -> bool:
    if not isinstance(obj, dict):
        return False
    return tuple(sorted(obj.keys())) == expected_sorted


def _is_strict_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


# ---------------- File Safety & Locking ----------------


def assert_regular_no_symlink(path: str | Path) -> os.stat_result:
    st = os.lstat(path)
    if stat.S_ISLNK(st.st_mode):
        raise ValueError(f"Refused symlink: {path}")
    if not stat.S_ISREG(st.st_mode):
        raise ValueError(f"Refused non-regular file: {path}")
    return st


def read_regular_bytes(path: str | Path) -> bytes:
    assert_regular_no_symlink(path)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise ValueError(f"Refused non-regular file: {path}")
        chunks = []
        while True:
            b = os.read(fd, 65536)
            if not b:
                break
            chunks.append(b)
        return b"".join(chunks)
    finally:
        os.close(fd)


def read_regular_utf8(path: str | Path) -> str:
    return read_regular_bytes(path).decode("utf-8")


def ensure_private_dir(path: str | Path) -> None:
    p = str(path)
    if not os.path.exists(p):
        os.makedirs(p, mode=DIR_MODE, exist_ok=True)
    st = os.lstat(p)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        raise ValueError(f"Refused non-directory or symlink at {p}")
    if os.name != "nt":
        try:
            os.chmod(p, DIR_MODE)
        except OSError:
            pass


def write_file_exclusive(path: str | Path, content: str | bytes, mode: int = FILE_MODE) -> None:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags, mode)
    try:
        if os.name != "nt":
            try:
                os.fchmod(fd, mode)
            except OSError:
                pass
        data = content if isinstance(content, bytes) else content.encode("utf-8")
        view = memoryview(data)
        while view:
            n = os.write(fd, view)
            view = view[n:]
        os.fsync(fd)
    finally:
        os.close(fd)


def assert_owner_only_access(target_path: str | Path, *, is_dir: bool = False) -> None:
    st = os.lstat(target_path)
    if stat.S_ISLNK(st.st_mode):
        raise ValueError(f"Refused symlink: {target_path}")
    if is_dir and not stat.S_ISDIR(st.st_mode):
        raise ValueError(f"Refused non-directory: {target_path}")
    if not is_dir and not stat.S_ISREG(st.st_mode):
        raise ValueError(f"Refused non-regular file: {target_path}")
    kind = "key directory" if is_dir else "private key"
    if not _is_windows():
        if hasattr(os, "getuid") and st.st_uid != os.getuid():
            raise ValueError(f"Refused {kind} not owned by current user: {target_path}")
        if (st.st_mode & 0o077) != 0:
            raise ValueError(f"Refused {kind} with overly permissive mode {oct(st.st_mode & 0o777)}: {target_path}")
    else:
        # Fail closed: if the ACL cannot be read and checked, the key is not used.
        try:
            user_sid = _current_windows_user_sid()
            sddl = _read_windows_sddl(str(target_path))
        except Exception as e:  # noqa: BLE001 - any failure refuses the key
            raise ValueError(f"Refused {kind}: its Windows ACL could not be checked ({e}): {target_path}") from None
        try:
            offender = sddl_owner_only_violation(sddl, user_sid)
        except ValueError as e:
            raise ValueError(f"Refused {kind}: its Windows ACL could not be parsed ({e}): {target_path}") from None
        if offender is not None:
            raise ValueError(f"Refused {kind} with a Windows ACL that grants access to {offender}: {target_path}")


def secure_private_key_dir(dir_path: str | Path) -> None:
    """Makes the key directory private before any private key is written to it, then checks it.

    Windows: removes inherited entries and grants the current account full control (inherited by
    new files) with icacls, then checks the resulting ACL with the same rule as key loading.
    POSIX: ensure_private_dir already set mode 0700; the owner and mode are checked here.
    Raises ValueError when the directory cannot be made private (fail closed).
    """
    if _is_windows():
        try:
            user_sid = _current_windows_user_sid()
            _set_windows_owner_only_dir_acl(str(dir_path), user_sid)
        except Exception as e:  # noqa: BLE001 - any failure refuses the directory
            raise ValueError(f"Refused key directory: an owner-only Windows ACL could not be set ({e}): {dir_path}") from None
    assert_owner_only_access(dir_path, is_dir=True)


def _write_key_files_checked(dir_path: str, files: list[tuple[str, str, bool]]) -> None:
    """Writes (name, content, is_private) key files into a directory secured by
    secure_private_key_dir, then checks each private key file's access. On any failure every file
    written by this call is removed and the error is raised, so no private key is left behind with
    unchecked access."""
    written: list[str] = []
    try:
        for name, content, _is_private in files:
            p = os.path.join(dir_path, name)
            write_file_exclusive(p, content, FILE_MODE)
            written.append(p)
        for name, _content, is_private in files:
            if is_private:
                assert_owner_only_access(os.path.join(dir_path, name), is_dir=False)
    except BaseException:
        for p in written:
            try:
                os.unlink(p)
            except OSError:
                pass
        raise


# ---------------- Windows ACL checks (SDDL) ----------------

SID_SYSTEM = "S-1-5-18"
SID_ADMINISTRATORS = "S-1-5-32-544"
SID_TRUSTED_INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
_SDDL_SID_ALIASES = {"SY": SID_SYSTEM, "BA": SID_ADMINISTRATORS}
_SDDL_RIGHTS = {
    "GA": 0x10000000, "GR": 0x80000000, "GW": 0x40000000, "GX": 0x20000000,
    "RC": 0x20000, "SD": 0x10000, "WD": 0x40000, "WO": 0x80000,
    "CC": 0x1, "DC": 0x2, "LC": 0x4, "SW": 0x8, "RP": 0x10, "WP": 0x20, "DT": 0x40, "LO": 0x80, "CR": 0x100,
    "FA": 0x1F01FF, "FR": 0x120089, "FW": 0x120116, "FX": 0x1200A0,
    "KA": 0xF003F, "KR": 0x20019, "KW": 0x20006, "KX": 0x20019,
}
# Rights that let a principal change a file's content, or replace, rename or re-permission it.
_FILE_WRITE_RIGHTS = 0x2 | 0x4 | 0x10000 | 0x40000 | 0x80000 | 0x2000000 | 0x10000000 | 0x40000000
# Rights on a directory that let a principal remove, rename or re-permission what it holds.
_DIR_WRITE_RIGHTS = 0x40 | 0x10000 | 0x40000 | 0x80000 | 0x2000000 | 0x10000000 | 0x40000000
_DENY_ACE_TYPES = {"D", "OD", "XD"}
_SDDL_RE = re.compile(r"^(?:O:(?:[A-Z]{2}|S-[0-9-]+))?(?:G:(?:[A-Z]{2}|S-[0-9-]+))?D:([A-Z_]*)((?:\([^()]*\))*)")
_ACE_RE = re.compile(r"\(([^()]*)\)")

# Test hooks (internal): platform override, SDDL reader and current-account SID.
_WIN_HOOKS: dict[str, Any] = {"platform": None, "read_sddl": None, "user_sid": None, "set_dir_acl": None}
_cached_win_user_sid: str | None = None


def _set_windows_acl_test_hooks(**hooks: Any) -> None:
    global _cached_win_user_sid
    _WIN_HOOKS.update(hooks)
    _cached_win_user_sid = None


def _reset_windows_acl_test_hooks() -> None:
    global _cached_win_user_sid
    _WIN_HOOKS.update({"platform": None, "read_sddl": None, "user_sid": None, "set_dir_acl": None})
    _cached_win_user_sid = None


def _is_windows() -> bool:
    plat = _WIN_HOOKS.get("platform")
    if plat is not None:
        return plat == "nt"
    return os.name == "nt"


def _windows_system_tool(exe_name: str) -> str:
    sys_root = os.environ.get("SystemRoot") or ""
    if not ntpath.isabs(sys_root):
        sys_root = "C:\\Windows"
    return ntpath.join(sys_root, "System32", exe_name)


def _current_windows_user_sid() -> str:
    global _cached_win_user_sid
    hook = _WIN_HOOKS.get("user_sid")
    if callable(hook):
        return hook()
    if _cached_win_user_sid:
        return _cached_win_user_sid
    proc = subprocess.run(
        [_windows_system_tool("whoami.exe"), "/user", "/fo", "csv", "/nh"],
        capture_output=True, text=True, timeout=WIN_TOOL_TIMEOUT_S, check=True,
    )
    m = re.search(r'"(S-1-[0-9]+(?:-[0-9]+)+)"\s*$', proc.stdout, re.M)
    if not m:
        raise RuntimeError("could not read the current account SID")
    _cached_win_user_sid = m.group(1)
    return _cached_win_user_sid


def _decode_tool_text(data: bytes) -> str:
    if data[:2] == b"\xff\xfe":
        return data[2:].decode("utf-16-le")
    if len(data) >= 2 and data[1] == 0:
        return data.decode("utf-16-le")
    return data.decode("utf-8")


def _read_windows_sddl(target_path: str) -> str:
    """Returns the SDDL DACL string of one file or directory (icacls /save), or raises."""
    hook = _WIN_HOOKS.get("read_sddl")
    if callable(hook):
        return hook(target_path)
    tmp = _make_private_tempdir()
    try:
        out_file = os.path.join(tmp, "acl.txt")
        subprocess.run(
            [_windows_system_tool("icacls.exe"), target_path, "/save", out_file, "/q"],
            capture_output=True, timeout=WIN_TOOL_TIMEOUT_S, check=True,
        )
        with open(out_file, "rb") as f:
            text = _decode_tool_text(f.read())
        lines = [ln for ln in re.split(r"\r?\n", text) if ln]
        for i, ln in enumerate(lines):
            if i > 0 and re.match(r"^(?:O:|G:|D:)", ln):
                return ln
        raise RuntimeError("icacls returned no security descriptor")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _set_windows_owner_only_dir_acl(dir_path: str, user_sid: str) -> None:
    """Replaces a directory's ACL with one entry: full control for user_sid, inherited by new files
    and subfolders. Explicit entries for other accounts are not removed here; the caller's ACL check
    refuses them."""
    hook = _WIN_HOOKS.get("set_dir_acl")
    if callable(hook):
        hook(dir_path, user_sid)
        return
    if not isinstance(user_sid, str) or not re.fullmatch(r"S-1-[0-9-]+", user_sid):
        raise RuntimeError("no current account SID")
    subprocess.run(
        [_windows_system_tool("icacls.exe"), dir_path, "/inheritance:r", "/grant:r", f"*{user_sid}:(OI)(CI)F", "/q"],
        capture_output=True, timeout=WIN_TOOL_TIMEOUT_S, check=True,
    )


def _parse_sddl_rights(rights: str) -> int:
    if re.fullmatch(r"0x[0-9a-fA-F]+", rights):
        return int(rights, 16)
    if not rights or len(rights) % 2 != 0:
        return 0xFFFFFFFF
    mask = 0
    for i in range(0, len(rights), 2):
        v = _SDDL_RIGHTS.get(rights[i:i + 2].upper())
        if v is None:
            return 0xFFFFFFFF  # unknown right: assume the worst
        mask |= v
    return mask


def parse_sddl_dacl(sddl: Any) -> list[dict[str, Any]]:
    """Parses the DACL of an SDDL string. Raises ValueError when there is no DACL, the DACL is
    null (no access control) or an entry cannot be read."""
    if not isinstance(sddl, str):
        raise ValueError("no security descriptor")
    m = _SDDL_RE.match(sddl.strip())
    if not m:
        raise ValueError("the security descriptor has no DACL")
    if "NO_ACCESS_CONTROL" in m.group(1):
        raise ValueError("the DACL is null (no access control)")
    aces = []
    for a in _ACE_RE.finditer(m.group(2)):
        f = a.group(1).split(";")
        if len(f) < 6:
            raise ValueError(f"unreadable ACL entry ({a.group(1)})")
        flags = f[1].upper()
        flag_tokens = [flags[i:i + 2] for i in range(0, len(flags), 2)]
        sid_raw = f[5].upper()
        aces.append({
            "type": f[0].upper(),
            "inherit_only": "IO" in flag_tokens,
            "rights": _parse_sddl_rights(f[2]),
            "sid": _SDDL_SID_ALIASES.get(sid_raw, sid_raw),
        })
    return aces


def sddl_owner_only_violation(sddl: Any, user_sid: Any) -> str | None:
    """Owner-only rule for key files and the key directory: every entry that grants access to
    this object must be for the current account, SYSTEM or Administrators. Returns the first other
    principal found, or None."""
    if not isinstance(user_sid, str) or not re.fullmatch(r"S-1-[0-9-]+", user_sid):
        raise ValueError("no current account SID")
    allowed = {user_sid.upper(), SID_SYSTEM, SID_ADMINISTRATORS}
    for ace in parse_sddl_dacl(sddl):
        if ace["type"] in _DENY_ACE_TYPES or ace["inherit_only"]:
            continue
        if ace["sid"] not in allowed:
            return ace["sid"]
    return None


def sddl_write_by_untrusted_principal(sddl: Any, *, is_dir: bool = False) -> str | None:
    """Returns the first principal other than SYSTEM, Administrators or TrustedInstaller that can
    modify or replace this object, or None."""
    trusted = {SID_SYSTEM, SID_ADMINISTRATORS, SID_TRUSTED_INSTALLER}
    mask = _DIR_WRITE_RIGHTS if is_dir else _FILE_WRITE_RIGHTS
    for ace in parse_sddl_dacl(sddl):
        if ace["type"] in _DENY_ACE_TYPES or ace["inherit_only"]:
            continue
        if ace["sid"] in trusted:
            continue
        if ace["rights"] & mask:
            return ace["sid"]
    return None


def append_line_fsync(path: str | Path, line: str) -> None:
    if os.path.exists(path):
        assert_regular_no_symlink(path)
    flags = os.O_RDWR | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags, FILE_MODE)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise ValueError(f"Refused non-regular file: {path}")
        if os.name != "nt":
            try:
                os.fchmod(fd, FILE_MODE)
            except OSError:
                pass
        prefix = ""
        if st.st_size > 0:
            os.lseek(fd, st.st_size - 1, os.SEEK_SET)
            if os.read(fd, 1) != b"\n":
                prefix = "\n"
            os.lseek(fd, 0, os.SEEK_END)
        data = (prefix + (line if line.endswith("\n") else line + "\n")).encode("utf-8")
        view = memoryview(data)
        while view:
            n = os.write(fd, view)
            view = view[n:]
        os.fsync(fd)
    finally:
        os.close(fd)


# The sidecar lock uses the same protocol as the ledger write lock (zn_gate.evidence): an O_EXCL
# lock file holding its owner's token, and a short-lived `<lock>.break` mutex that a process takes
# before it breaks a stale lock. Without the mutex, two waiters that both judged the lock stale could
# each remove "the" lock (the second removing the fresh lock the first one's neighbour had just created)
# and both proceed. The window is longer than the ledger's because a checkpoint does more work.
_SIDECAR_LOCK_WAIT = 5.0
_SIDECAR_LOCK_STALE = 15.0


def _with_sidecar_lock(sidecar_path: str, fn: Callable[[], Any]) -> Any:
    from . import evidence as _ev  # local import: this module is loaded without the ledger writer
    lock_path = sidecar_path + ".lock"
    ensure_private_dir(os.path.dirname(sidecar_path) or ".")
    try:
        token = _ev._acquire_lock(lock_path, _SIDECAR_LOCK_WAIT, _SIDECAR_LOCK_STALE)
    except _ev.EvidenceLockError:
        raise RuntimeError(f"Could not acquire checkpoint lock: {lock_path}") from None
    try:
        # Still ours? If it was taken over before we started, run nothing.
        if not _ev._owns_lock(lock_path, token):
            raise RuntimeError(f"Could not acquire checkpoint lock: {lock_path}")
        return fn()
    finally:
        _ev._release_lock(lock_path, token)


# ---------------- OpenSSL CLI Backend (Zero Dependencies) ----------------

_cached_openssl: str | None = None


def _reset_backend_cache() -> None:
    global _cached_openssl
    _cached_openssl = None


def _find_absolute_openssl_candidates() -> list[str]:
    candidates: list[str] = []
    seen: set[str] = set()

    def add(p: str | None) -> None:
        if not p or not os.path.isabs(p) or p in seen:
            return
        seen.add(p)
        candidates.append(p)

    override = os.environ.get("ZN_OPENSSL_BIN")
    if override:
        add(override)
        return candidates

    # Every candidate, the override included, must also pass is_trusted_openssl_binary.
    defaults = (
        [r"C:\Program Files\OpenSSL-Win64\bin\openssl.exe", r"C:\Program Files\Git\usr\bin\openssl.exe"]
        if _is_windows()
        else ["/usr/bin/openssl", "/usr/local/bin/openssl", "/opt/homebrew/bin/openssl"]
    )
    for d in defaults:
        add(d)
    exe = "openssl.exe" if _is_windows() else "openssl"
    for d in os.environ.get("PATH", "").split(os.pathsep):
        if d and os.path.isabs(d):
            add(os.path.join(d, exe))
    return candidates


def _path_chain(p: str, mod: Any = os.path) -> list[str]:
    chain = []
    cur = mod.dirname(p)
    while True:
        chain.append(cur)
        up = mod.dirname(cur)
        if up == cur:
            break
        cur = up
    return chain


def is_trusted_openssl_binary(bin_path: Any) -> bool:
    """A signature is only as trustworthy as the verifier binary, so an OpenSSL binary is used only
    when no ordinary account can change it. POSIX: the binary (after resolving links) and every
    directory above it, and above the path that was given, are owned by root and not writable by
    group or others. Windows: only an absolute *.exe (never .cmd or .bat) that no principal other
    than SYSTEM, Administrators or TrustedInstaller can modify or replace, nor any folder above it.
    Any error means not trusted."""
    try:
        if not isinstance(bin_path, str) or not bin_path:
            return False
        if _is_windows():
            if not ntpath.isabs(bin_path) or not bin_path.lower().endswith(".exe"):
                return False
            st = os.lstat(bin_path)
            if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
                return False
            if sddl_write_by_untrusted_principal(_read_windows_sddl(bin_path), is_dir=False) is not None:
                return False
            for d in _path_chain(bin_path, ntpath):
                if sddl_write_by_untrusted_principal(_read_windows_sddl(d), is_dir=True) is not None:
                    return False
            return True
        if not os.path.isabs(bin_path):
            return False

        def root_owned_not_shared(s: os.stat_result) -> bool:
            return s.st_uid == 0 and (s.st_mode & 0o022) == 0

        real = os.path.realpath(bin_path)
        st = os.stat(real)
        if not stat.S_ISREG(st.st_mode) or not root_owned_not_shared(st):
            return False
        lst = os.lstat(bin_path)
        if stat.S_ISLNK(lst.st_mode) and not root_owned_not_shared(lst):
            return False
        for d in dict.fromkeys(_path_chain(bin_path) + _path_chain(real)):
            ds = os.stat(d)
            if not stat.S_ISDIR(ds.st_mode) or not root_owned_not_shared(ds):
                return False
        return True
    except Exception:  # noqa: BLE001 - any error means not trusted
        return False


def probe_backend() -> dict[str, Any]:
    global _cached_openssl
    if os.environ.get("ZN_TEST_DISABLE_MLDSA") == "1":
        return {"available": False, "mode": "none", "openssl": None}
    if _cached_openssl is not None:
        if _cached_openssl:
            return {"available": True, "mode": "openssl", "openssl": _cached_openssl}
        return {"available": False, "mode": "none", "openssl": None}
    for bin_path in _find_absolute_openssl_candidates():
        if not os.path.exists(bin_path):
            continue
        if not is_trusted_openssl_binary(bin_path):
            continue
        try:
            proc = subprocess.run(
                [bin_path, "list", "-signature-algorithms"],
                capture_output=True,
                text=True,
                timeout=OPENSSL_TIMEOUT_S,
                check=False,
            )
            if proc.returncode == 0 and re.search(r"ML-DSA-65", proc.stdout, re.IGNORECASE):
                _cached_openssl = bin_path
                return {"available": True, "mode": "openssl", "openssl": bin_path}
        except Exception:
            continue
    _cached_openssl = ""
    return {"available": False, "mode": "none", "openssl": None}


def _run_openssl(bin_path: str, args: list[str]) -> bytes:
    proc = subprocess.run(
        [bin_path, *args],
        capture_output=True,
        timeout=OPENSSL_TIMEOUT_S,
        check=True,
    )
    return proc.stdout


def _make_private_tempdir() -> str:
    d = tempfile.mkdtemp(prefix="zn-ck-")
    if os.name != "nt":
        try:
            os.chmod(d, DIR_MODE)
        except OSError:
            pass
    return d


def generate_hybrid_key_pair(backend: dict[str, Any]) -> dict[str, Any]:
    if not backend.get("available"):
        raise RuntimeError("ML-DSA-65 backend unavailable")
    bin_path = backend["openssl"]
    tmp = _make_private_tempdir()
    try:
        ed_key = os.path.join(tmp, "ed.key")
        ml_key = os.path.join(tmp, "ml.key")
        _run_openssl(bin_path, ["genpkey", "-algorithm", "ED25519", "-out", ed_key])
        _run_openssl(bin_path, ["genpkey", "-algorithm", "ML-DSA-65", "-out", ml_key])
        ed_priv_pem = Path(ed_key).read_text(encoding="utf-8")
        ml_priv_pem = Path(ml_key).read_text(encoding="utf-8")
        ed_pub_der = _run_openssl(bin_path, ["pkey", "-in", ed_key, "-pubout", "-outform", "DER"])
        ml_pub_der = _run_openssl(bin_path, ["pkey", "-in", ml_key, "-pubout", "-outform", "DER"])
        return {
            "ed_priv_pem": ed_priv_pem,
            "ed_pub_pem": encode_canonical_pem("PUBLIC KEY", ed_pub_der),
            "ed_pub_der": ed_pub_der,
            "mldsa_priv_pem": ml_priv_pem,
            "mldsa_pub_pem": encode_canonical_pem("PUBLIC KEY", ml_pub_der),
            "mldsa_pub_der": ml_pub_der,
            "key_fingerprint": compute_key_fingerprint(ed_pub_der, ml_pub_der),
        }
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def derive_spki_der_from_priv_file(priv_path: str, backend: dict[str, Any]) -> bytes:
    assert_regular_no_symlink(priv_path)
    # Pass existing 0600 key path directly; never copy private key to temp files.
    return _run_openssl(backend["openssl"], ["pkey", "-in", priv_path, "-pubout", "-outform", "DER"])


def sign_hybrid(signing_input: bytes, ed_priv_path: str, mldsa_priv_path: str, backend: dict[str, Any]) -> dict[str, str]:
    assert_regular_no_symlink(ed_priv_path)
    assert_regular_no_symlink(mldsa_priv_path)
    bin_path = backend["openssl"]
    tmp = _make_private_tempdir()
    try:
        msg_file = os.path.join(tmp, "msg.bin")
        ed_sig_file = os.path.join(tmp, "ed.sig")
        ml_sig_file = os.path.join(tmp, "ml.sig")
        write_file_exclusive(msg_file, signing_input, FILE_MODE)
        _run_openssl(bin_path, ["pkeyutl", "-sign", "-rawin", "-in", msg_file, "-inkey", ed_priv_path, "-out", ed_sig_file])
        _run_openssl(bin_path, ["pkeyutl", "-sign", "-rawin", "-in", msg_file, "-inkey", mldsa_priv_path, "-out", ml_sig_file])
        ed_sig = Path(ed_sig_file).read_bytes()
        ml_sig = Path(ml_sig_file).read_bytes()
        if len(ed_sig) != ED25519_SIG_LEN or len(ml_sig) != MLDSA65_SIG_LEN:
            raise RuntimeError("Unexpected signature length")
        return {
            "ed25519": base64.b64encode(ed_sig).decode("ascii"),
            "ml_dsa_65": base64.b64encode(ml_sig).decode("ascii"),
        }
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def verify_hybrid(
    signing_input: bytes,
    ed_pub_pem: str,
    mldsa_pub_pem: str,
    ed_sig: bytes,
    mldsa_sig: bytes,
    backend: dict[str, Any],
) -> bool:
    if len(ed_sig) != ED25519_SIG_LEN or len(mldsa_sig) != MLDSA65_SIG_LEN:
        return False
    bin_path = backend["openssl"]
    tmp = _make_private_tempdir()
    try:
        msg_file = os.path.join(tmp, "msg.bin")
        ed_pub_file = os.path.join(tmp, "ed.pub")
        ml_pub_file = os.path.join(tmp, "ml.pub")
        ed_sig_file = os.path.join(tmp, "ed.sig")
        ml_sig_file = os.path.join(tmp, "ml.sig")
        write_file_exclusive(msg_file, signing_input, FILE_MODE)
        write_file_exclusive(ed_pub_file, ed_pub_pem, FILE_MODE)
        write_file_exclusive(ml_pub_file, mldsa_pub_pem, FILE_MODE)
        write_file_exclusive(ed_sig_file, ed_sig, FILE_MODE)
        write_file_exclusive(ml_sig_file, mldsa_sig, FILE_MODE)
        try:
            _run_openssl(bin_path, ["pkeyutl", "-verify", "-rawin", "-pubin", "-inkey", ed_pub_file, "-in", msg_file, "-sigfile", ed_sig_file])
            _run_openssl(bin_path, ["pkeyutl", "-verify", "-rawin", "-pubin", "-inkey", ml_pub_file, "-in", msg_file, "-sigfile", ml_sig_file])
            return True
        except Exception:
            return False
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ---------------- Key Store Helpers ----------------


def default_key_dir(zn_dir: str | Path) -> str:
    return os.path.join(str(zn_dir), "keys")


def default_sidecar_path(ledger_path: str | Path) -> str:
    return os.path.join(os.path.dirname(str(ledger_path)), SIDECAR_NAME)


def has_any_active_key_file(key_dir: str) -> bool:
    return any(os.path.exists(os.path.join(key_dir, f)) for f in KEY_FILES.values())


def has_all_active_key_files(key_dir: str) -> bool:
    return all(os.path.exists(os.path.join(key_dir, f)) for f in KEY_FILES.values())


def has_all_active_pub_files(key_dir: str) -> bool:
    return os.path.exists(os.path.join(key_dir, KEY_FILES["ed_pub"])) and os.path.exists(
        os.path.join(key_dir, KEY_FILES["mldsa_pub"])
    )


def load_pub_pair_from_files(ed_pub_path: str, mldsa_pub_path: str) -> dict[str, Any]:
    ed_pub_pem = read_regular_utf8(ed_pub_path)
    mldsa_pub_pem = read_regular_utf8(mldsa_pub_path)
    ed_pub_der = decode_canonical_pem(ed_pub_pem, "PUBLIC KEY", ED25519_SPKI_LEN)
    mldsa_pub_der = decode_canonical_pem(mldsa_pub_pem, "PUBLIC KEY", MLDSA65_SPKI_LEN)
    if ed_pub_der is None:
        raise ValueError(f"Corrupt or non-canonical Ed25519 public key: {ed_pub_path}")
    if mldsa_pub_der is None:
        raise ValueError(f"Corrupt or non-canonical ML-DSA-65 public key: {mldsa_pub_path}")
    fp = compute_key_fingerprint(ed_pub_der, mldsa_pub_der)
    return {
        "ed_pub_pem": ed_pub_pem,
        "mldsa_pub_pem": mldsa_pub_pem,
        "ed_pub_der": ed_pub_der,
        "mldsa_pub_der": mldsa_pub_der,
        "key_fingerprint": fp,
        "key_id": key_id_from_fingerprint(fp),
    }


def load_verified_active_key_pair(key_dir: str, backend: dict[str, Any], *, allow_pending: bool = False) -> dict[str, Any]:
    if not allow_pending and any(os.path.exists(os.path.join(key_dir, f)) for f in PENDING_FILES.values()):
        raise ValueError(f'Incomplete key rotation (pending-* files present in {key_dir}); run "zn-gate evidence keygen --rotate" to finish rotation')
    assert_owner_only_access(key_dir, is_dir=True)
    if not has_all_active_key_files(key_dir):
        raise ValueError(f"Incomplete active checkpoint key set in {key_dir}")
    ed_priv = os.path.join(key_dir, KEY_FILES["ed_priv"])
    ed_pub = os.path.join(key_dir, KEY_FILES["ed_pub"])
    ml_priv = os.path.join(key_dir, KEY_FILES["mldsa_priv"])
    ml_pub = os.path.join(key_dir, KEY_FILES["mldsa_pub"])
    assert_owner_only_access(ed_priv, is_dir=False)
    assert_owner_only_access(ml_priv, is_dir=False)
    pub = load_pub_pair_from_files(ed_pub, ml_pub)
    derived_ed = derive_spki_der_from_priv_file(ed_priv, backend)
    derived_ml = derive_spki_der_from_priv_file(ml_priv, backend)
    if derived_ed != pub["ed_pub_der"]:
        raise ValueError(f"Active Ed25519 private key does not match public key in {key_dir}")
    if derived_ml != pub["mldsa_pub_der"]:
        raise ValueError(f"Active ML-DSA-65 private key does not match public key in {key_dir}")
    if compute_key_fingerprint(derived_ed, derived_ml) != pub["key_fingerprint"]:
        raise ValueError(f"Active key pair fingerprint mismatch in {key_dir}")
    return {**pub, "ed_priv_path": ed_priv, "ed_pub_path": ed_pub, "mldsa_priv_path": ml_priv, "mldsa_pub_path": ml_pub}


def refuse_shared_key_path(target: str, *, is_dir: bool = True) -> None:
    """Refuses a key folder or public key file that another account could change: another account could swap the
    keys a check trusts. POSIX: the owner must be the current user and group and others must not have write access
    (lstat, so a link is judged as itself, not its target). Windows has no owner or mode to read this way: the key
    folder keygen creates already gets an owner-only access list (secure_private_key_dir), and other folders are not
    checked here."""
    if _is_windows() or not hasattr(os, "geteuid"):
        return
    st = os.lstat(target)
    what = "folder" if is_dir else "file"
    quoted = shlex.quote(target)
    if st.st_uid != os.geteuid():
        fix = f"sudo chown -R \"$(id -un)\" {quoted}" if is_dir else f"sudo chown \"$(id -un)\" {quoted}"
        raise ValueError(f"Refused key {what} {target}: it belongs to another user, who could change the keys it "
                         f"trusts. If it is yours, take it over with: {fix}")
    if st.st_mode & 0o022:
        raise ValueError(f"Refused key {what} {target}: other users can write to it (mode {st.st_mode & 0o777:o}), "
                         f"so they could change the keys it trusts. Fix it with: chmod go-w {quoted}")


def load_trusted_key_map(key_dir: str, zn_dir: str | None = None) -> dict[str, dict[str, Any]]:
    """The public keys a check trusts: the active pair in key_dir and every pair under key_dir/trusted.
    zn_dir is the zn state folder when key_dir is its default keys folder; it is checked too, because whoever can
    write to it can replace the keys folder."""
    key_map: dict[str, dict[str, Any]] = {}
    if not os.path.exists(key_dir):
        return key_map
    if zn_dir is not None and os.path.lexists(zn_dir):
        zst = os.lstat(zn_dir)
        if stat.S_ISLNK(zst.st_mode) or not stat.S_ISDIR(zst.st_mode):
            raise ValueError(f"Refused non-directory or symlink zn folder: {zn_dir}")
        refuse_shared_key_path(zn_dir)
    st = os.lstat(key_dir)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        raise ValueError(f"Refused non-directory or symlink key dir: {key_dir}")
    refuse_shared_key_path(key_dir)
    ed_pub = os.path.join(key_dir, KEY_FILES["ed_pub"])
    ml_pub = os.path.join(key_dir, KEY_FILES["mldsa_pub"])
    has_ed = os.path.exists(ed_pub)
    has_ml = os.path.exists(ml_pub)
    if has_ed != has_ml:
        raise ValueError(f"Incomplete active public key pair in {key_dir}")
    if has_ed and has_ml:
        refuse_shared_key_path(ed_pub, is_dir=False)
        refuse_shared_key_path(ml_pub, is_dir=False)
        pair = load_pub_pair_from_files(ed_pub, ml_pub)
        key_map[pair["key_fingerprint"]] = pair
    trusted_root = os.path.join(key_dir, "trusted")
    if os.path.exists(trusted_root):
        tst = os.lstat(trusted_root)
        if stat.S_ISLNK(tst.st_mode) or not stat.S_ISDIR(tst.st_mode):
            raise ValueError(f"Refused non-directory or symlink at {trusted_root}")
        refuse_shared_key_path(trusted_root)
        for entry in os.listdir(trusted_root):
            sub = os.path.join(trusted_root, entry)
            sst = os.lstat(sub)
            if stat.S_ISLNK(sst.st_mode) or not stat.S_ISDIR(sst.st_mode):
                raise ValueError(f"Refused non-directory or symlink in trusted keys: {sub}")
            refuse_shared_key_path(sub)
            sub_ed = os.path.join(sub, "ed25519.pub")
            sub_ml = os.path.join(sub, "mldsa65.pub")
            for f in (sub_ed, sub_ml):
                if os.path.lexists(f):
                    refuse_shared_key_path(f, is_dir=False)
            pair = load_pub_pair_from_files(sub_ed, sub_ml)
            if entry != pair["key_id"]:
                raise ValueError(f"Trusted key folder {entry} does not match recomputed key_id {pair['key_id']}")
            key_map[pair["key_fingerprint"]] = pair
    return key_map


# ---------------- Schema Validation (Checkpoint & Pack) ----------------


def parse_and_validate_checkpoint_line(raw_line: str) -> dict[str, Any]:
    try:
        obj = json.loads(raw_line)
    except Exception as e:
        return {"ok": False, "error": f"Invalid checkpoint JSON: {e}"}
    if not _has_exact_keys(obj, CHECKPOINT_RECORD_KEYS):
        return {"ok": False, "error": "Checkpoint has unexpected or missing top-level keys"}
    if not _is_strict_int(obj["version"]) or obj["version"] != 1:
        return {"ok": False, "error": "Unsupported checkpoint version"}
    if obj["kind"] != "ledger-checkpoint":
        return {"ok": False, "error": "Invalid checkpoint kind"}
    if obj["algorithm"] != ALGORITHM:
        return {"ok": False, "error": f"Unsupported algorithm: {obj['algorithm']}"}
    if not isinstance(obj["key_fingerprint"], str) or not HEX64_RE.fullmatch(obj["key_fingerprint"]):
        return {"ok": False, "error": "Invalid key_fingerprint"}
    if obj["key_id"] != key_id_from_fingerprint(obj["key_fingerprint"]):
        return {"ok": False, "error": "key_id does not match key_fingerprint"}
    if obj["next_key_fingerprint"] is not None:
        nfp = obj["next_key_fingerprint"]
        if not isinstance(nfp, str) or not HEX64_RE.fullmatch(nfp) or nfp == obj["key_fingerprint"]:
            return {"ok": False, "error": "Invalid next_key_fingerprint"}
    if not isinstance(obj["prev_checkpoint_hash"], str) or not HEX64_RE.fullmatch(obj["prev_checkpoint_hash"]):
        return {"ok": False, "error": "Invalid prev_checkpoint_hash"}
    if not _is_strict_int(obj["record_count"]) or obj["record_count"] < 0 or obj["record_count"] > MAX_SAFE_INT:
        return {"ok": False, "error": "Invalid record_count"}
    if not is_valid_utc_timestamp(obj["timestamp_utc"]):
        return {"ok": False, "error": "Invalid timestamp_utc"}
    if not isinstance(obj["tip_record_hash"], str) or not HEX64_RE.fullmatch(obj["tip_record_hash"]):
        return {"ok": False, "error": "Invalid tip_record_hash"}
    # record_count 0 is only valid as the genesis checkpoint that keygen signs over an empty ledger:
    # first in the chain, empty-ledger tip, no key handoff.
    if obj["record_count"] == 0 and (
        obj["tip_record_hash"] != GENESIS_HASH
        or obj["prev_checkpoint_hash"] != GENESIS_HASH
        or obj["next_key_fingerprint"] is not None
    ):
        return {"ok": False, "error": "Invalid genesis checkpoint (record_count 0)"}
    if not isinstance(obj["checkpoint_hash"], str) or not HEX64_RE.fullmatch(obj["checkpoint_hash"]):
        return {"ok": False, "error": "Invalid checkpoint_hash"}
    if not _has_exact_keys(obj["signatures"], ("ed25519", "ml_dsa_65")):
        return {"ok": False, "error": "Invalid signatures object"}
    ed_sig = decode_canonical_base64(obj["signatures"]["ed25519"], ED25519_SIG_LEN)
    ml_sig = decode_canonical_base64(obj["signatures"]["ml_dsa_65"], MLDSA65_SIG_LEN)
    if ed_sig is None:
        return {"ok": False, "error": "Invalid or non-canonical Ed25519 signature base64"}
    if ml_sig is None:
        return {"ok": False, "error": "Invalid or non-canonical ML-DSA-65 signature base64"}

    # Stored-bytes canonical round-trip check.
    try:
        canonical = canonical_json(obj)
    except Exception as e:
        return {"ok": False, "error": f"Canonical serialization error: {e}"}
    if canonical != raw_line:
        return {"ok": False, "error": "Checkpoint line is not byte-for-byte canonical JSON"}

    body = {k: obj[k] for k in CHECKPOINT_BODY_KEYS}
    s_in = checkpoint_signing_input(body)
    if _sha256_hex(s_in) != obj["checkpoint_hash"]:
        return {"ok": False, "error": "checkpoint_hash does not match signing_input SHA-256"}

    return {"ok": True, "obj": obj, "body": body, "signing_input": s_in, "ed_sig": ed_sig, "ml_sig": ml_sig}


def parse_and_validate_pack_sig(raw_bytes_str: str) -> dict[str, Any]:
    raw_trimmed = raw_bytes_str[:-1] if raw_bytes_str.endswith("\n") else raw_bytes_str
    if "\n" in raw_trimmed or "\r" in raw_trimmed:
        return {"ok": False, "error": "checkpoint.sig.json must be a single canonical JSON line"}
    try:
        obj = json.loads(raw_trimmed)
    except Exception as e:
        return {"ok": False, "error": f"Invalid checkpoint.sig.json: {e}"}
    if not _has_exact_keys(obj, PACK_RECORD_KEYS):
        return {"ok": False, "error": "checkpoint.sig.json has unexpected or missing top-level keys"}
    if not _is_strict_int(obj["version"]) or obj["version"] != 1:
        return {"ok": False, "error": "Unsupported pack signature version"}
    if obj["kind"] != "evidence-pack-checkpoint":
        return {"ok": False, "error": "Invalid pack signature kind"}
    if obj["algorithm"] != ALGORITHM:
        return {"ok": False, "error": f"Unsupported algorithm: {obj['algorithm']}"}
    if not _is_strict_int(obj["chain_records"]) or obj["chain_records"] < 0 or obj["chain_records"] > MAX_SAFE_INT:
        return {"ok": False, "error": "Invalid chain_records"}
    if obj["chain_records"] == 0:
        if obj["chain_tip_record_hash"] is not None:
            return {"ok": False, "error": "chain_tip_record_hash must be null when chain_records is 0"}
    elif not isinstance(obj["chain_tip_record_hash"], str) or not HEX64_RE.fullmatch(obj["chain_tip_record_hash"]):
        return {"ok": False, "error": "Invalid chain_tip_record_hash"}
    if not isinstance(obj["key_fingerprint"], str) or not HEX64_RE.fullmatch(obj["key_fingerprint"]):
        return {"ok": False, "error": "Invalid key_fingerprint"}
    if obj["key_id"] != key_id_from_fingerprint(obj["key_fingerprint"]):
        return {"ok": False, "error": "key_id does not match key_fingerprint"}
    if not isinstance(obj["manifest_sha256"], str) or not HEX64_RE.fullmatch(obj["manifest_sha256"]):
        return {"ok": False, "error": "Invalid manifest_sha256"}
    if not is_valid_utc_timestamp(obj["signed_at_utc"]):
        return {"ok": False, "error": "Invalid signed_at_utc"}
    if not _has_exact_keys(obj["public_keys"], ("ed25519_spki_pem", "ml_dsa_65_spki_pem")):
        return {"ok": False, "error": "Invalid public_keys object"}
    ed_pub_der = decode_canonical_pem(obj["public_keys"]["ed25519_spki_pem"], "PUBLIC KEY", ED25519_SPKI_LEN)
    ml_pub_der = decode_canonical_pem(obj["public_keys"]["ml_dsa_65_spki_pem"], "PUBLIC KEY", MLDSA65_SPKI_LEN)
    if ed_pub_der is None:
        return {"ok": False, "error": "Invalid or non-canonical ed25519_spki_pem"}
    if ml_pub_der is None:
        return {"ok": False, "error": "Invalid or non-canonical ml_dsa_65_spki_pem"}
    if compute_key_fingerprint(ed_pub_der, ml_pub_der) != obj["key_fingerprint"]:
        return {"ok": False, "error": "public_keys do not hash to key_fingerprint"}
    if not _has_exact_keys(obj["signatures"], ("ed25519", "ml_dsa_65")):
        return {"ok": False, "error": "Invalid signatures object"}
    ed_sig = decode_canonical_base64(obj["signatures"]["ed25519"], ED25519_SIG_LEN)
    ml_sig = decode_canonical_base64(obj["signatures"]["ml_dsa_65"], MLDSA65_SIG_LEN)
    if ed_sig is None:
        return {"ok": False, "error": "Invalid or non-canonical Ed25519 signature base64"}
    if ml_sig is None:
        return {"ok": False, "error": "Invalid or non-canonical ML-DSA-65 signature base64"}

    try:
        canonical = canonical_json(obj)
    except Exception as e:
        return {"ok": False, "error": f"Canonical serialization error: {e}"}
    if canonical != raw_trimmed:
        return {"ok": False, "error": "checkpoint.sig.json is not byte-for-byte canonical JSON"}

    body = {k: obj[k] for k in PACK_BODY_KEYS}
    s_in = pack_signing_input(body)
    return {
        "ok": True,
        "obj": obj,
        "body": body,
        "signing_input": s_in,
        "ed_pub_der": ed_pub_der,
        "ml_pub_der": ml_pub_der,
        "ed_sig": ed_sig,
        "ml_sig": ml_sig,
    }


# ---------------- Sidecar Reading & Truncated-Tail Recovery ----------------


def sidecar_truncated_recovery_procedure(sidecar_path: str, key_dir: str) -> str:
    return "\n".join(
        [
            f"The checkpoint sidecar {sidecar_path} ends with an incomplete line (cut off by a crash or disk-full write).",
            "Recovery procedure:",
            f"  1. Back up {sidecar_path} before editing.",
            "  2. Remove only the incomplete trailing bytes after the last newline so the file ends on a complete JSON line.",
            '  3. Re-run "zn-gate evidence --verify" to confirm all remaining checkpoints verify.',
            f'  4. If pending-*.key files exist in {key_dir} (crash during key rotation), re-run "zn-gate evidence keygen --rotate" to resume or cleanly restart the rotation (if the cut line was the handoff, --rotate discards stale pending keys and starts cleanly; if the handoff was complete, --rotate finishes installing the new key).',
            '  5. Otherwise run "zn-gate evidence checkpoint" to write a fresh checkpoint for the current ledger tip.',
        ]
    )


def _invalid_utf8_message(line_index: int, error: UnicodeDecodeError) -> str:
    # Same wording as the Node runtime for a line it cannot parse; the byte offset is within that line.
    return f"Checkpoint line {line_index + 1}: Invalid checkpoint JSON: invalid UTF-8 bytes (byte {error.start} of the line)"


def read_sidecar_lines(sidecar_path: str) -> dict[str, Any]:
    # "invalid_utf8_line" is the index of the first complete line (in file order) whose bytes are not UTF-8, with
    # its message in "invalid_utf8". Such a line's entry in "lines" is only a placeholder; callers must not parse it.
    if not os.path.exists(sidecar_path):
        return {"exists": False, "lines": [], "truncated_tail": False, "invalid_utf8": None, "invalid_utf8_line": None}
    raw = read_regular_bytes(sidecar_path)
    if len(raw) == 0:
        return {"exists": True, "lines": [], "truncated_tail": False, "invalid_utf8": None, "invalid_utf8_line": None}
    ends_with_lf = raw.endswith(b"\n")
    parts = raw[:-1].split(b"\n") if ends_with_lf else raw.split(b"\n")
    truncated = (not ends_with_lf) and bool(parts)
    complete = parts[:-1] if truncated else parts
    invalid_utf8 = None
    invalid_utf8_line = None
    for i, part in enumerate(complete):
        try:
            part.decode("utf-8")
        except UnicodeDecodeError as e:
            invalid_utf8 = _invalid_utf8_message(i, e)
            invalid_utf8_line = i
            break
    lines = [part.decode("utf-8", errors="replace") for part in complete]
    return {
        "exists": True,
        "lines": lines,
        "truncated_tail": truncated,
        "invalid_utf8": invalid_utf8,
        "invalid_utf8_line": invalid_utf8_line,
    }


class _TruncatedSidecarError(ValueError):
    pass


def _read_last_sidecar_record(sidecar_path: str) -> dict[str, Any] | None:
    data = read_sidecar_lines(sidecar_path)
    if data["truncated_tail"]:
        raise _TruncatedSidecarError(f"Checkpoint sidecar {sidecar_path} has a truncated trailing line")
    if data["invalid_utf8"] is not None:
        raise ValueError(f"Corrupt checkpoint sidecar: {data['invalid_utf8']}")
    if not data["exists"] or not data["lines"]:
        return None
    parsed = parse_and_validate_checkpoint_line(data["lines"][-1])
    if not parsed["ok"]:
        raise ValueError(f"Corrupt last checkpoint line: {parsed['error']}")
    return parsed["obj"]


# ---------------- Signing Checkpoints ----------------


def _build_and_append_checkpoint(
    *,
    sidecar_path: str,
    key_dir: str,
    record_count: int,
    tip_record_hash: str,
    backend: dict[str, Any],
    next_key_fingerprint: str | None = None,
    now: _dt.datetime | None = None,
    skip_handoff_guard: bool = False,
    allow_genesis: bool = False,
) -> dict[str, Any]:
    is_genesis = allow_genesis and record_count == 0 and _is_strict_int(record_count)
    if not _is_strict_int(record_count) or (record_count < 1 and not is_genesis) or record_count > MAX_SAFE_INT:
        raise ValueError("Cannot sign checkpoint for empty ledger")
    if not HEX64_RE.fullmatch(tip_record_hash):
        raise ValueError("Invalid tip_record_hash")
    if is_genesis and (tip_record_hash != GENESIS_HASH or next_key_fingerprint is not None):
        raise ValueError("Invalid genesis checkpoint")
    active = load_verified_active_key_pair(key_dir, backend, allow_pending=(next_key_fingerprint is not None))
    last = _read_last_sidecar_record(sidecar_path)
    if is_genesis and last is not None:
        raise ValueError("A genesis checkpoint can only start a new checkpoint chain")

    # Terminal handoff guard: refuse signing after a terminal handoff by the active key.
    if not skip_handoff_guard and last is not None and last["next_key_fingerprint"] is not None and last["key_fingerprint"] == active["key_fingerprint"]:
        raise RuntimeError(
            "incomplete key rotation: run 'zn-gate evidence keygen --rotate' to finish rotation before signing new checkpoints"
        )

    prev_hash = last["checkpoint_hash"] if last is not None else GENESIS_HASH
    body = {
        "algorithm": ALGORITHM,
        "key_fingerprint": active["key_fingerprint"],
        "key_id": active["key_id"],
        "kind": "ledger-checkpoint",
        "next_key_fingerprint": next_key_fingerprint,
        "prev_checkpoint_hash": prev_hash,
        "record_count": record_count,
        "timestamp_utc": format_utc_timestamp(now),
        "tip_record_hash": tip_record_hash,
        "version": 1,
    }
    s_in = checkpoint_signing_input(body)
    ck_hash = _sha256_hex(s_in)
    sigs = sign_hybrid(s_in, active["ed_priv_path"], active["mldsa_priv_path"], backend)
    record = {**body, "checkpoint_hash": ck_hash, "signatures": sigs}
    line = canonical_json(record)
    append_line_fsync(sidecar_path, line + "\n")
    return {"record": record, "line": line}


# ---------------- Keygen & Crash-Safe Rotation ----------------


def _collect_ledger_state(ledger_path: str, verify_ledger_fn: Callable[..., dict[str, Any]]) -> dict[str, Any]:
    # Always verify the given ledger_path. Any error from the verifier propagates (fail closed);
    # never retry without the path, which could verify a different (default) ledger.
    res = verify_ledger_fn(ledger_path)
    if not res.get("valid"):
        return {
            "valid": False,
            "error": res.get("error"),
            "truncated_tail": bool(res.get("truncated_tail")),
            "total": int(res.get("total") or 0),
            "record_hashes": [],
        }
    record_hashes: list[str] = []
    total = int(res.get("total") or 0)
    if total > 0 and os.path.exists(ledger_path):
        raw = read_regular_utf8(ledger_path)
        for line in raw.split("\n"):
            if not line:
                continue
            record_hashes.append(json.loads(line)["record_hash"])
    return {
        "valid": True,
        "total": total,
        "tip_record_hash": res.get("tip_record_hash"),
        "record_hashes": record_hashes,
    }


def keygen(
    *,
    ledger_path: str,
    verify_ledger_fn: Callable[[str], dict[str, Any]],
    key_dir: str | None = None,
    sidecar_path: str | None = None,
    now: _dt.datetime | None = None,
) -> dict[str, Any]:
    backend = probe_backend()
    if not backend["available"]:
        return {
            "exit_code": 3,
            "error": (
                "ML-DSA-65 signing is not available in this runtime (requires a trusted OpenSSL 3.5+ openssl program: "
                "one ordinary accounts cannot change, such as a root-owned binary that is not group- or world-writable, "
                "or on Windows one whose ACL lets only SYSTEM, Administrators or TrustedInstaller change it; "
                "an openssl owned by your own account is not used). No files were modified."
            ),
        }
    k_dir = key_dir or default_key_dir(os.path.dirname(ledger_path))
    s_path = sidecar_path or default_sidecar_path(ledger_path)
    ensure_private_dir(k_dir)
    if has_any_active_key_file(k_dir):
        return {
            "exit_code": 1,
            "error": f'Checkpoint keys already exist in {k_dir}. Use "zn-gate evidence keygen --rotate" to rotate keys.',
        }
    kp = generate_hybrid_key_pair(backend)
    try:
        secure_private_key_dir(k_dir)
        _write_key_files_checked(k_dir, [
            (KEY_FILES["ed_priv"], kp["ed_priv_pem"], True),
            (KEY_FILES["ed_pub"], kp["ed_pub_pem"], False),
            (KEY_FILES["mldsa_priv"], kp["mldsa_priv_pem"], True),
            (KEY_FILES["mldsa_pub"], kp["mldsa_pub_pem"], False),
        ])
    except (OSError, ValueError) as e:
        return {"exit_code": 1, "error": f"{e}. No keys were kept."}

    # The first checkpoint is always signed here: over the current tip when the ledger has records,
    # or a genesis checkpoint (record_count 0) when it is empty or missing. So once keys exist the
    # checkpoint file is never legitimately empty, and a deleted checkpoint file is still detected.
    initial_ck = None
    note = None
    empty_note = (
        "Ledger is empty; signed a genesis checkpoint (record_count 0). The Python package does not sign "
        'checkpoints automatically: run "zn-gate evidence checkpoint" after recording events '
        "(for example from a scheduled task)."
    )
    ledger_exists = os.path.exists(ledger_path)
    ledger = _collect_ledger_state(ledger_path, verify_ledger_fn) if ledger_exists else None
    if ledger is not None and ledger["valid"] and ledger["total"] > 0:
        def _write_init() -> dict[str, Any]:
            return _build_and_append_checkpoint(
                sidecar_path=s_path,
                key_dir=k_dir,
                record_count=ledger["total"],
                tip_record_hash=ledger["tip_record_hash"],
                backend=backend,
                now=now,
            )
        initial_ck = _with_sidecar_lock(s_path, _write_init)
    elif ledger is None or (ledger["valid"] and ledger["total"] == 0):
        def _write_genesis() -> dict[str, Any] | None:
            if _read_last_sidecar_record(s_path) is not None:
                return None
            return _build_and_append_checkpoint(
                sidecar_path=s_path,
                key_dir=k_dir,
                record_count=0,
                tip_record_hash=GENESIS_HASH,
                backend=backend,
                now=now,
                allow_genesis=True,
            )
        initial_ck = _with_sidecar_lock(s_path, _write_genesis)
        if initial_ck is None:
            note = (
                f"Ledger is empty but {s_path} already holds checkpoints; no genesis checkpoint was written. "
                "Move that file aside to start a new checkpoint chain."
            )
        else:
            note = empty_note
    else:
        note = f"Ledger could not be verified ({ledger['error']}); no initial checkpoint was written."

    return {
        "exit_code": 0,
        "key_fingerprint": kp["key_fingerprint"],
        "key_id": key_id_from_fingerprint(kp["key_fingerprint"]),
        "key_dir": k_dir,
        "initial_checkpoint": initial_ck["record"] if initial_ck else None,
        "note": note,
    }


def _unlink_if_exists(p: str) -> None:
    try:
        os.unlink(p)
    except FileNotFoundError:
        pass


def _install_pending_pair_atomic(key_dir: str) -> None:
    pairs = (
        (PENDING_FILES["ed_priv"], KEY_FILES["ed_priv"]),
        (PENDING_FILES["ed_pub"], KEY_FILES["ed_pub"]),
        (PENDING_FILES["mldsa_priv"], KEY_FILES["mldsa_priv"]),
        (PENDING_FILES["mldsa_pub"], KEY_FILES["mldsa_pub"]),
    )
    for pend_name, active_name in pairs:
        src = os.path.join(key_dir, pend_name)
        dst = os.path.join(key_dir, active_name)
        if not os.path.exists(src):
            if not os.path.exists(dst):
                raise RuntimeError(f"Missing both {pend_name} and {active_name} during rotation install")
            continue
        assert_regular_no_symlink(src)
        if os.name == "nt":
            _unlink_if_exists(dst)
        os.replace(src, dst)


def _archive_pub_pair(key_dir: str, pub_pair: dict[str, Any]) -> None:
    trusted_root = os.path.join(key_dir, "trusted")
    ensure_private_dir(trusted_root)
    target_dir = os.path.join(trusted_root, pub_pair["key_id"])
    ensure_private_dir(target_dir)
    ed_dst = os.path.join(target_dir, "ed25519.pub")
    ml_dst = os.path.join(target_dir, "mldsa65.pub")
    if not os.path.exists(ed_dst):
        write_file_exclusive(ed_dst, pub_pair["ed_pub_pem"], FILE_MODE)
    if not os.path.exists(ml_dst):
        write_file_exclusive(ml_dst, pub_pair["mldsa_pub_pem"], FILE_MODE)


def _resolve_candidate_k2_for_resume(key_dir: str, expected_fp: str, backend: dict[str, Any]) -> dict[str, Any] | None:
    def pick(pend: str, active: str) -> str:
        p = os.path.join(key_dir, pend)
        return p if os.path.exists(p) else os.path.join(key_dir, active)

    ed_pub = pick(PENDING_FILES["ed_pub"], KEY_FILES["ed_pub"])
    ml_pub = pick(PENDING_FILES["mldsa_pub"], KEY_FILES["mldsa_pub"])
    ed_priv = pick(PENDING_FILES["ed_priv"], KEY_FILES["ed_priv"])
    ml_priv = pick(PENDING_FILES["mldsa_priv"], KEY_FILES["mldsa_priv"])
    if not all(os.path.exists(p) for p in (ed_pub, ml_pub, ed_priv, ml_priv)):
        return None
    try:
        pub = load_pub_pair_from_files(ed_pub, ml_pub)
        if pub["key_fingerprint"] != expected_fp:
            return None
        if derive_spki_der_from_priv_file(ed_priv, backend) != pub["ed_pub_der"]:
            return None
        if derive_spki_der_from_priv_file(ml_priv, backend) != pub["mldsa_pub_der"]:
            return None
        return pub
    except Exception:
        return None


def rotate_keys(
    *,
    ledger_path: str,
    verify_ledger_fn: Callable[[str], dict[str, Any]],
    key_dir: str | None = None,
    sidecar_path: str | None = None,
    now: _dt.datetime | None = None,
    _stop_after_step: int | None = None,
) -> dict[str, Any]:
    backend = probe_backend()
    if not backend["available"]:
        return {
            "exit_code": 3,
            "error": "ML-DSA-65 signing is not available in this runtime. Key rotation aborted without modifying disk.",
        }
    k_dir = key_dir or default_key_dir(os.path.dirname(ledger_path))
    s_path = sidecar_path or default_sidecar_path(ledger_path)
    if not os.path.exists(k_dir):
        return {"exit_code": 1, "error": f'No checkpoint key directory at {k_dir}. Run "zn-gate evidence keygen" first.'}

    def _run() -> dict[str, Any]:
        ledger = _collect_ledger_state(ledger_path, verify_ledger_fn)
        if not ledger["valid"]:
            return {"exit_code": 1, "error": f"Cannot rotate keys while ledger is damaged: {ledger['error']}"}
        if ledger["total"] == 0:
            return {"exit_code": 1, "error": "Cannot rotate keys on an empty ledger."}
        try:
            last = _read_last_sidecar_record(s_path)
        except _TruncatedSidecarError:
            return {"exit_code": 1, "error": sidecar_truncated_recovery_procedure(s_path, k_dir)}
        except Exception as e:
            return {"exit_code": 1, "error": str(e)}

        any_pending = any(os.path.exists(os.path.join(k_dir, f)) for f in PENDING_FILES.values())
        resuming = False
        if last is not None and last["next_key_fingerprint"] is not None:
            if _resolve_candidate_k2_for_resume(k_dir, last["next_key_fingerprint"], backend):
                resuming = True
            else:
                return {
                    "exit_code": 1,
                    "error": f"Sidecar ends with handoff to {last['next_key_fingerprint']}, but matching pending/new keys were not found in {k_dir}.",
                }
        elif any_pending:
            for f in PENDING_FILES.values():
                _unlink_if_exists(os.path.join(k_dir, f))

        if not resuming:
            if last is not None:
                pre = verify_checkpoints(
                    ledger_path=ledger_path,
                    sidecar_path=s_path,
                    key_dir=k_dir,
                    verify_ledger_fn=verify_ledger_fn,
                )
                if pre["exit_code"] != 0:
                    return {"exit_code": pre["exit_code"], "error": f"Cannot rotate keys: existing checkpoints failed verification ({pre['error']})."}
            k1 = load_verified_active_key_pair(k_dir, backend)
            k2 = generate_hybrid_key_pair(backend)
            try:
                secure_private_key_dir(k_dir)
                _write_key_files_checked(k_dir, [
                    (PENDING_FILES["ed_priv"], k2["ed_priv_pem"], True),
                    (PENDING_FILES["ed_pub"], k2["ed_pub_pem"], False),
                    (PENDING_FILES["mldsa_priv"], k2["mldsa_priv_pem"], True),
                    (PENDING_FILES["mldsa_pub"], k2["mldsa_pub_pem"], False),
                ])
            except (OSError, ValueError) as e:
                return {"exit_code": 1, "error": f"Key rotation aborted before any change to the checkpoints: {e}"}
            if _stop_after_step == 1:
                return {"exit_code": 0, "stopped_after_step": 1, "pending_fingerprint": k2["key_fingerprint"]}

            _build_and_append_checkpoint(
                sidecar_path=s_path,
                key_dir=k_dir,
                record_count=ledger["total"],
                tip_record_hash=ledger["tip_record_hash"],
                next_key_fingerprint=k2["key_fingerprint"],
                backend=backend,
                now=now,
            )
            if _stop_after_step == 2:
                return {"exit_code": 0, "stopped_after_step": 2, "pending_fingerprint": k2["key_fingerprint"]}

            _archive_pub_pair(k_dir, k1)
            if _stop_after_step == 3:
                return {"exit_code": 0, "stopped_after_step": 3, "pending_fingerprint": k2["key_fingerprint"]}
        else:
            if has_all_active_pub_files(k_dir):
                try:
                    active_pub = load_pub_pair_from_files(
                        os.path.join(k_dir, KEY_FILES["ed_pub"]),
                        os.path.join(k_dir, KEY_FILES["mldsa_pub"]),
                    )
                    if last is not None and active_pub["key_fingerprint"] == last["key_fingerprint"]:
                        _archive_pub_pair(k_dir, active_pub)
                except Exception:
                    pass

        _install_pending_pair_atomic(k_dir)
        active_k2 = load_verified_active_key_pair(k_dir, backend)
        if _stop_after_step == 4:
            return {"exit_code": 0, "stopped_after_step": 4, "key_fingerprint": active_k2["key_fingerprint"]}

        init_k2 = _build_and_append_checkpoint(
            sidecar_path=s_path,
            key_dir=k_dir,
            record_count=ledger["total"],
            tip_record_hash=ledger["tip_record_hash"],
            next_key_fingerprint=None,
            backend=backend,
            now=now,
            skip_handoff_guard=True,
        )
        return {
            "exit_code": 0,
            "resumed": resuming,
            "key_fingerprint": active_k2["key_fingerprint"],
            "key_id": active_k2["key_id"],
            "checkpoint": init_k2["record"],
        }

    return _with_sidecar_lock(s_path, _run)


def create_checkpoint(
    *,
    ledger_path: str,
    verify_ledger_fn: Callable[[str], dict[str, Any]],
    key_dir: str | None = None,
    sidecar_path: str | None = None,
    now: _dt.datetime | None = None,
) -> dict[str, Any]:
    backend = probe_backend()
    if not backend["available"]:
        return {"exit_code": 3, "error": "ML-DSA-65 signing is not available in this runtime."}
    k_dir = key_dir or default_key_dir(os.path.dirname(ledger_path))
    s_path = sidecar_path or default_sidecar_path(ledger_path)
    if not has_all_active_key_files(k_dir):
        return {"exit_code": 1, "error": f'No active checkpoint keys in {k_dir}. Run "zn-gate evidence keygen" first.'}

    def _run() -> dict[str, Any]:
        ledger = _collect_ledger_state(ledger_path, verify_ledger_fn)
        if not ledger["valid"]:
            return {"exit_code": 1, "error": f"Cannot checkpoint damaged ledger: {ledger['error']}"}
        if ledger["total"] == 0:
            return {"exit_code": 1, "error": "Cannot checkpoint an empty ledger."}
        if os.path.exists(s_path) and os.lstat(s_path).st_size > 0:
            pre = verify_checkpoints(ledger_path=ledger_path, verify_ledger_fn=verify_ledger_fn, sidecar_path=s_path, key_dir=k_dir)
            if pre["exit_code"] != 0:
                return {"exit_code": pre["exit_code"], "error": f"Cannot checkpoint: existing checkpoints failed verification ({pre['error']})."}
        try:
            res = _build_and_append_checkpoint(
                sidecar_path=s_path,
                key_dir=k_dir,
                record_count=ledger["total"],
                tip_record_hash=ledger["tip_record_hash"],
                backend=backend,
                now=now,
            )
            return {"exit_code": 0, "checkpoint": res["record"], "line": res["line"]}
        except Exception as e:
            return {"exit_code": 1, "error": str(e)}

    return _with_sidecar_lock(s_path, _run)


# ---------------- Step-by-Step Verification Algorithm (§5) ----------------


def _parse_anchor_spec(anchor_spec: str) -> dict[str, Any]:
    if not isinstance(anchor_spec, str) or not anchor_spec:
        return {"ok": False, "error": "Empty --anchor value"}
    m = re.fullmatch(r"([0-9a-f]{64}):([1-9]\d*)", anchor_spec)
    if m:
        count = int(m.group(2))
        if count < 1 or count > MAX_SAFE_INT:
            return {"ok": False, "error": "Anchor record_count out of range"}
        return {"ok": True, "kind": "inline", "hash": m.group(1), "count": count}
    if os.path.exists(anchor_spec):
        try:
            assert_regular_no_symlink(anchor_spec)
            return {"ok": True, "kind": "file", "file_path": anchor_spec}
        except Exception as e:
            return {"ok": False, "error": str(e)}
    return {"ok": False, "error": f'Invalid --anchor "{anchor_spec}": must be a readable checkpoint file or <64-hex>:<record_count>'}


def verify_checkpoints(
    *,
    ledger_path: str,
    verify_ledger_fn: Callable[[str], dict[str, Any]],
    sidecar_path: str | None = None,
    key_dir: str | None = None,
    require_checkpoints: bool = False,
    anchor: str | None = None,
    expect_key: str | None = None,
    interval_records: int = DEFAULT_INTERVAL_RECORDS,
) -> dict[str, Any]:
    # Step 1: Validate CLI args -> exit 2.
    if expect_key is not None:
        if not isinstance(expect_key, str) or not HEX64_RE.fullmatch(expect_key):
            return {"exit_code": 2, "error": "Invalid --expect-key: must be 64 lowercase hex characters."}
    parsed_anchor = None
    if anchor is not None:
        parsed_anchor = _parse_anchor_spec(anchor)
        if not parsed_anchor["ok"]:
            return {"exit_code": 2, "error": parsed_anchor["error"]}
    k_dir = key_dir or default_key_dir(os.path.dirname(ledger_path))
    if key_dir is not None:
        if not os.path.exists(key_dir):
            return {"exit_code": 2, "error": f"--key-dir does not exist: {key_dir}"}
        st = os.lstat(key_dir)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
            return {"exit_code": 2, "error": f"--key-dir must be a regular directory: {key_dir}"}
    s_path = sidecar_path or default_sidecar_path(ledger_path)

    # Step 2: Verify ledger hash chain.
    ledger = _collect_ledger_state(ledger_path, verify_ledger_fn)
    if not ledger["valid"]:
        return {
            "exit_code": 1,
            "ledger_invalid": True,
            "truncated_tail": ledger["truncated_tail"],
            "total": ledger["total"],
            "error": ledger["error"],
        }
    total = ledger["total"]
    record_hashes = ledger["record_hashes"]

    # Step 3: Check presence of keys and sidecar.
    has_active_keys = has_all_active_pub_files(k_dir)
    try:
        sidecar_data = read_sidecar_lines(s_path)
    except Exception as e:
        return {"exit_code": 1, "error": str(e)}
    has_sidecar = sidecar_data["exists"] and (len(sidecar_data["lines"]) > 0 or sidecar_data["truncated_tail"])
    if not has_sidecar:
        if require_checkpoints or parsed_anchor or expect_key:
            return {"exit_code": 1, "error": f"No signed checkpoints found at {s_path}, but checkpoints were required."}
        if has_active_keys:
            return {
                "exit_code": 1,
                "error": (
                    f"Active checkpoint keys exist in {k_dir} but no checkpoints exist at {s_path}. "
                    '"zn-gate evidence keygen" always signs a first checkpoint, so the checkpoint file was removed or emptied. '
                    'If you know why, run "zn-gate evidence checkpoint" to start a new checkpoint chain.'
                ),
            }
        return {
            "exit_code": 0,
            "has_checkpoints": False,
            "total": total,
            "tip_record_hash": ledger["tip_record_hash"],
            "message": "Ledger has no signed checkpoints",
        }

    # Step 4: Probe ML-DSA-65 verifier -> exit 3 if unavailable.
    backend = probe_backend()
    if not backend["available"]:
        return {
            "exit_code": 3,
            "error": "Signed checkpoints are present, but ML-DSA-65 verification is not available in this runtime.",
        }

    # Step 5: Load trusted public keys.
    try:
        key_map = load_trusted_key_map(k_dir, None if key_dir else os.path.dirname(k_dir))
    except Exception as e:
        return {"exit_code": 1, "error": str(e)}

    # Step 6: Truncated tail check (Condition 5).
    if sidecar_data["truncated_tail"]:
        return {
            "exit_code": 1,
            "truncated_tail": True,
            "error": sidecar_truncated_recovery_procedure(s_path, k_dir),
        }

    # Step 7: Initialize state.
    expected_prev = GENESIS_HASH
    prev_count = 0
    prev_tip: str | None = GENESIS_HASH  # the empty ledger's tip, so a genesis first line passes (e)
    current_fp: str | None = None
    retired: set[str] = set()
    pending_handoff: str | None = None
    verified: list[dict[str, Any]] = []
    handoff_edges: dict[str, str] = {}

    # Step 8: Verify each checkpoint line in order.
    for i, raw_line in enumerate(sidecar_data["lines"]):
        if i == sidecar_data["invalid_utf8_line"]:
            return {"exit_code": 1, "error": sidecar_data["invalid_utf8"]}
        p = parse_and_validate_checkpoint_line(raw_line)
        if not p["ok"]:
            return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: {p['error']}"}
        obj = p["obj"]
        if obj["prev_checkpoint_hash"] != expected_prev:
            return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: broken prev_checkpoint_hash chain"}
        if obj["record_count"] > total:
            return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: record_count ({obj['record_count']}) exceeds ledger total ({total})"}
        if obj["record_count"] < prev_count:
            return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: record_count ({obj['record_count']}) decreased below previous ({prev_count})"}
        if obj["record_count"] == prev_count and obj["tip_record_hash"] != prev_tip:
            return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: same record_count ({obj['record_count']}) with different tip_record_hash"}
        # A genesis checkpoint (record_count 0, signed by keygen over an empty ledger) binds to the
        # empty chain and may only be the first line. Never index record_hashes[-1] for it.
        if obj["record_count"] == 0:
            if i != 0 or obj["tip_record_hash"] != GENESIS_HASH:
                return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: a genesis checkpoint (record_count 0) may only start the chain"}
        elif record_hashes[obj["record_count"] - 1] != obj["tip_record_hash"]:
            return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: tip_record_hash does not match ledger record #{obj['record_count']}"}

        pub_pair = key_map.get(obj["key_fingerprint"])
        if pub_pair is None:
            return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: unknown signing key fingerprint {obj['key_fingerprint']}"}
        if current_fp is None:
            current_fp = obj["key_fingerprint"]
        elif obj["key_fingerprint"] == current_fp:
            if pending_handoff is not None:
                return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: key {current_fp} signed after terminal handoff to {pending_handoff}"}
        else:
            if obj["key_fingerprint"] in retired or pending_handoff != obj["key_fingerprint"]:
                return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: unchained or retired key switch to {obj['key_fingerprint']}"}
            retired.add(current_fp)
            handoff_edges[current_fp] = obj["key_fingerprint"]
            current_fp = obj["key_fingerprint"]
            pending_handoff = None
        if obj["next_key_fingerprint"] is not None:
            pending_handoff = obj["next_key_fingerprint"]

        if not verify_hybrid(p["signing_input"], pub_pair["ed_pub_pem"], pub_pair["mldsa_pub_pem"], p["ed_sig"], p["ml_sig"], backend):
            return {"exit_code": 1, "error": f"Checkpoint line {i + 1}: hybrid signature verification failed"}

        expected_prev = obj["checkpoint_hash"]
        prev_count = obj["record_count"]
        prev_tip = obj["tip_record_hash"]
        verified.append(
            {
                "checkpoint_hash": obj["checkpoint_hash"],
                "record_count": obj["record_count"],
                "tip_record_hash": obj["tip_record_hash"],
                "key_fingerprint": obj["key_fingerprint"],
                "timestamp_utc": obj["timestamp_utc"],
                "raw_line": raw_line,
            }
        )

    # Step 9: Anchor check (--anchor).
    if parsed_anchor is not None:
        target_tip: str | None = None
        if parsed_anchor["kind"] == "file":
            try:
                anchor_bytes = read_regular_bytes(parsed_anchor["file_path"])
            except Exception as e:
                return {"exit_code": 1, "error": f"Cannot read anchor file: {e}"}
            try:
                anchor_raw = anchor_bytes.decode("utf-8")
            except UnicodeDecodeError as e:
                return {
                    "exit_code": 1,
                    "error": f"Invalid anchor file: Invalid checkpoint JSON: invalid UTF-8 bytes (byte {e.start} of the file)",
                }
            trimmed = anchor_raw[:-1] if anchor_raw.endswith("\n") else anchor_raw
            ap = parse_and_validate_checkpoint_line(trimmed)
            if not ap["ok"]:
                return {"exit_code": 1, "error": f"Invalid anchor file: {ap['error']}"}
            a_pub = key_map.get(ap["obj"]["key_fingerprint"])
            if a_pub is None:
                return {"exit_code": 1, "error": f"Anchor file signed by unknown key {ap['obj']['key_fingerprint']}"}
            if not verify_hybrid(ap["signing_input"], a_pub["ed_pub_pem"], a_pub["mldsa_pub_pem"], ap["ed_sig"], ap["ml_sig"], backend):
                return {"exit_code": 1, "error": "Anchor file signature verification failed"}
            target_hash = ap["obj"]["checkpoint_hash"]
            target_count = ap["obj"]["record_count"]
            target_tip = ap["obj"]["tip_record_hash"]
        else:
            target_hash = parsed_anchor["hash"]
            target_count = parsed_anchor["count"]
        matched = any(
            v["checkpoint_hash"] == target_hash
            and v["record_count"] == target_count
            and (target_tip is None or v["tip_record_hash"] == target_tip)
            for v in verified
        )
        if not matched:
            return {"exit_code": 1, "error": f"Anchor mismatch: checkpoint {target_hash}:{target_count} not found in verified chain"}

    # Step 10: Expected key check (--expect-key) and tail warning.
    rotation_notice = None
    if expect_key is not None:
        cursor = expect_key
        seen: set[str] = set()
        reached = cursor == current_fp
        while not reached and cursor in handoff_edges and cursor not in seen:
            seen.add(cursor)
            cursor = handoff_edges[cursor]
            if cursor == current_fp:
                reached = True
        if not reached:
            return {"exit_code": 1, "error": f"Expected key {expect_key} does not match or chain to current signing key {current_fp}"}
        if expect_key != current_fp:
            rotation_notice = f"Key rotated from {expect_key} to {current_fp}; update your off-host trusted key record."

    tail_warning = None
    if has_active_keys and (total - prev_count) > interval_records:
        tail_warning = (
            f"Warning: {total - prev_count} record(s) appended after the last checkpoint "
            f'(exceeds interval of {interval_records}). Run "zn-gate evidence checkpoint" to checkpoint the current tip.'
        )

    latest = verified[-1]
    return {
        "exit_code": 0,
        "has_checkpoints": True,
        "total": total,
        "tip_record_hash": ledger["tip_record_hash"],
        "verified_count": len(verified),
        "latest_record_count": latest["record_count"],
        "latest_timestamp_utc": latest["timestamp_utc"],
        "latest_checkpoint_hash": latest["checkpoint_hash"],
        "latest_line": latest["raw_line"],
        "key_fingerprint": current_fp,
        "rotation_notice": rotation_notice,
        "tail_warning": tail_warning,
    }


# ---------------- Evidence Pack Signing & Verification ----------------


def sign_evidence_pack(
    *,
    out_dir: str,
    manifest_sha256: str,
    chain_records: int,
    chain_tip_record_hash: str | None,
    key_dir: str | None,
    now: _dt.datetime | None = None,
) -> dict[str, Any]:
    if not key_dir or not has_all_active_key_files(key_dir):
        return {
            "signed": False,
            "note": 'Pack is unsigned (no active checkpoint keys; run "zn-gate evidence keygen" to enable signed packs).',
        }
    backend = probe_backend()
    if not backend["available"]:
        return {"signed": False, "note": "Pack is unsigned (ML-DSA-65 signing is not available in this runtime)."}
    try:
        active = load_verified_active_key_pair(key_dir, backend)
        body = {
            "algorithm": ALGORITHM,
            "chain_records": chain_records,
            "chain_tip_record_hash": None if chain_records == 0 else chain_tip_record_hash,
            "key_fingerprint": active["key_fingerprint"],
            "key_id": active["key_id"],
            "kind": "evidence-pack-checkpoint",
            "manifest_sha256": manifest_sha256,
            "public_keys": {
                "ed25519_spki_pem": active["ed_pub_pem"],
                "ml_dsa_65_spki_pem": active["mldsa_pub_pem"],
            },
            "signed_at_utc": format_utc_timestamp(now),
            "version": 1,
        }
        s_in = pack_signing_input(body)
        sigs = sign_hybrid(s_in, active["ed_priv_path"], active["mldsa_priv_path"], backend)
        record = {**body, "signatures": sigs}
        line = canonical_json(record)
        write_file_exclusive(os.path.join(out_dir, PACK_SIG_NAME), line + "\n", FILE_MODE)
        return {"signed": True, "key_fingerprint": active["key_fingerprint"], "key_id": active["key_id"]}
    except Exception as e:
        return {"signed": False, "note": f"Pack is unsigned (signing failed: {e})."}


def verify_evidence_pack_signature(
    *,
    pack_dir: str,
    manifest_sha256: str,
    chain_records: int,
    chain_tip_record_hash: str | None,
    default_zn_dir: str,
    key_dir: str | None = None,
    expect_key: str | None = None,
    require_signature: bool = False,
) -> dict[str, Any]:
    if expect_key is not None:
        if not isinstance(expect_key, str) or not HEX64_RE.fullmatch(expect_key):
            return {"exit_code": 2, "error": "Invalid --expect-key: must be 64 lowercase hex characters."}
    if key_dir is not None:
        if not os.path.exists(key_dir):
            return {"exit_code": 2, "error": f"--key-dir does not exist: {key_dir}"}
        st = os.lstat(key_dir)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
            return {"exit_code": 2, "error": f"--key-dir must be a regular directory: {key_dir}"}

    sig_path = os.path.join(pack_dir, PACK_SIG_NAME)
    if not os.path.exists(sig_path):
        if require_signature or expect_key:
            return {
                "exit_code": 1,
                "present": False,
                "error": "Pack is unsigned (checkpoint.sig.json is missing) and a trusted signature was required.",
            }
        return {"exit_code": 0, "present": False, "trusted": False, "status_text": "UNSIGNED"}

    backend = probe_backend()
    if not backend["available"]:
        return {
            "exit_code": 3,
            "present": True,
            "error": "checkpoint.sig.json is present, but ML-DSA-65 verification is not available in this runtime.",
        }

    try:
        raw = read_regular_utf8(sig_path)
    except Exception as e:
        return {"exit_code": 1, "present": True, "error": str(e)}
    p = parse_and_validate_pack_sig(raw)
    if not p["ok"]:
        return {"exit_code": 1, "present": True, "error": p["error"]}
    obj = p["obj"]
    if obj["manifest_sha256"] != manifest_sha256:
        return {"exit_code": 1, "present": True, "error": "checkpoint.sig.json manifest_sha256 does not match manifest.json"}
    if obj["chain_records"] != chain_records:
        return {"exit_code": 1, "present": True, "error": "checkpoint.sig.json chain_records does not match chain.json"}
    expected_tip = None if chain_records == 0 else chain_tip_record_hash
    if obj["chain_tip_record_hash"] != expected_tip:
        return {"exit_code": 1, "present": True, "error": "checkpoint.sig.json chain_tip_record_hash does not match chain.json"}

    if not verify_hybrid(
        p["signing_input"],
        obj["public_keys"]["ed25519_spki_pem"],
        obj["public_keys"]["ml_dsa_65_spki_pem"],
        p["ed_sig"],
        p["ml_sig"],
        backend,
    ):
        return {"exit_code": 1, "present": True, "error": "checkpoint.sig.json hybrid signature verification failed"}

    trusted = False
    if expect_key is not None:
        if obj["key_fingerprint"] != expect_key:
            return {"exit_code": 1, "present": True, "error": f"Pack signer {obj['key_fingerprint']} does not match --expect-key {expect_key}"}
        trusted = True
    eff_key_dir = key_dir or default_key_dir(default_zn_dir)
    if os.path.exists(eff_key_dir):
        try:
            key_map = load_trusted_key_map(eff_key_dir, None if key_dir else os.path.dirname(eff_key_dir))
        except Exception as e:
            return {"exit_code": 1, "present": True, "error": str(e)}
        local = key_map.get(obj["key_fingerprint"])
        if local is not None:
            if local["ed_pub_der"] != p["ed_pub_der"] or local["mldsa_pub_der"] != p["ml_pub_der"]:
                return {"exit_code": 1, "present": True, "error": "Embedded public keys do not match trusted key material"}
            trusted = True

    if trusted:
        return {
            "exit_code": 0,
            "present": True,
            "trusted": True,
            "key_fingerprint": obj["key_fingerprint"],
            "status_text": f"SIGNED (trusted key, fingerprint {obj['key_fingerprint']})",
        }
    status_text = f"SIGNED (unverified signer: embedded key only, fingerprint {obj['key_fingerprint']})"
    if require_signature:
        return {
            "exit_code": 1,
            "present": True,
            "trusted": False,
            "key_fingerprint": obj["key_fingerprint"],
            "status_text": status_text,
            "error": f"Pack signature verified against embedded key only ({obj['key_fingerprint']}), which is not in trusted keys and --require-signature was set.",
        }
    return {
        "exit_code": 0,
        "present": True,
        "trusted": False,
        "key_fingerprint": obj["key_fingerprint"],
        "status_text": status_text,
    }
