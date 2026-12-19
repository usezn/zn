"""Trust checks shared by the signed agent-action export: owner-only Windows ACLs for the
signing key and its folder, and a trusted-binary test for the optional openssl fallback.

The checks are the same rules the evidence checkpoint code uses (SDDL based, fail closed).
On Windows the account SID and the ACLs are read and set with the system PowerShell that _winacl
takes from the kernel's SystemRoot link, never from the SystemRoot environment variable or PATH.
Test hooks let the Windows paths be exercised on any platform."""

from __future__ import annotations

import ntpath
import os
import re
import shutil
import stat
import tempfile
from pathlib import Path
from typing import Any, Callable

from . import _winacl

SID_SYSTEM = "S-1-5-18"
SID_ADMINISTRATORS = "S-1-5-32-544"
SID_OWNER_RIGHTS = "S-1-3-4"
SID_CREATOR_OWNER = "S-1-3-0"
SID_TRUSTED_INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
DIR_MODE = 0o700

_SDDL_SID_ALIASES = {"SY": SID_SYSTEM, "BA": SID_ADMINISTRATORS, "OW": SID_OWNER_RIGHTS, "CO": SID_CREATOR_OWNER}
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
_WIN_HOOKS: dict[str, Any] = {"platform": None, "read_sddl": None, "user_sid": None, "set_dir_acl": None, "local_sids": None}
_cached_win_user_sid: str | None = None


def make_private_tempdir(prefix: str = "zn-ex-") -> str:
    """Creates a temporary folder that only the current account can use, and checks it before
    anything is written to it.

    The system temp folder may be shared. POSIX: mode 0700, owned by the current user. Windows: the
    entries inherited from the temp folder are replaced by one owner-only entry, then the ACL is read
    back and checked. Raises ValueError, after removing the folder, when that cannot be done."""
    d = tempfile.mkdtemp(prefix=prefix)
    try:
        if _is_windows():
            try:
                user_sid = _current_windows_user_sid()
                _set_windows_owner_only_dir_acl(d, user_sid)
            except Exception as e:  # noqa: BLE001 - any failure refuses the folder
                raise ValueError(f"Refused temporary folder: an owner-only Windows ACL could not be set ({e}): {d}") from None
        else:
            try:
                os.chmod(d, DIR_MODE)
            except OSError as e:
                raise ValueError(f"Refused temporary folder: its mode could not be set ({e.strerror or e}): {d}") from None
        try:
            assert_owner_only_access(d, is_dir=True)
        except OSError as e:
            raise ValueError(f"Refused temporary folder: it could not be checked ({e.strerror or e}): {d}") from None
    except BaseException:
        shutil.rmtree(d, ignore_errors=True)
        raise
    return d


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
            offender = sddl_owner_only_violation(sddl, user_sid, _local_windows_account_sids)
        except ValueError as e:
            raise ValueError(f"Refused {kind}: its Windows ACL could not be parsed ({e}): {target_path}") from None
        if offender is not None:
            raise ValueError(f"Refused {kind} with a Windows ACL that grants access to {offender}: {target_path}")
        # The owner can always re-permission the object, whatever the DACL says: it must be the current
        # account, SYSTEM or Administrators. An SDDL without an owner is refused (fail closed).
        issues = _winacl.owner_problems(sddl, user_sid, _local_windows_account_sids)
        if issues:
            raise ValueError(f"Refused {kind} with an unsafe Windows owner ({'; '.join(issues[:2])}): {target_path}")


def assert_ancestors_not_replaceable_windows(dir_path: str | Path) -> None:
    """Windows: no folder above dir_path may be owned by, or let, an account other than the current
    one, SYSTEM, Administrators or TrustedInstaller delete, rename or re-permission what it holds,
    because that would let them swap the whole key folder after the checks. Fails closed (ValueError)."""
    try:
        user_sid = _current_windows_user_sid()
    except Exception as e:  # noqa: BLE001 - any failure refuses the key
        raise ValueError(f"Refused key folder: the current account could not be read ({e}): {dir_path}") from None
    trusted = {user_sid.upper(), SID_SYSTEM, SID_ADMINISTRATORS, SID_TRUSTED_INSTALLER, SID_OWNER_RIGHTS, SID_CREATOR_OWNER}
    trusted_owners = {user_sid.upper(), SID_SYSTEM, SID_ADMINISTRATORS, SID_TRUSTED_INSTALLER}
    local = _winacl._once(_local_windows_account_sids)
    lexical = os.path.abspath(str(dir_path))
    chains = _path_chain(lexical)
    # A junction or link in the path leads somewhere else: the folders above where it really
    # points must be stable too, not only the ones in the path as written.
    try:
        resolved = os.path.realpath(lexical)
    except OSError as e:
        raise ValueError(f"Refused key folder: its path could not be resolved ({e}): {dir_path}") from None
    if resolved != lexical:
        chains = chains + [c for c in [resolved] + _path_chain(resolved) if c not in chains]
    for anc in chains:
        try:
            sddl = _read_windows_sddl(anc)
            aces = parse_sddl_dacl(sddl)
        except Exception as e:  # noqa: BLE001 - any failure refuses the key
            raise ValueError(f"Refused key folder: the Windows ACL of {anc} could not be checked ({e}): {dir_path}") from None
        # The owner of a folder can re-permission it and then replace what it holds, whatever its DACL says.
        owner = _winacl._parse_sddl(sddl)["owner"]
        if not owner:
            raise ValueError(f"Refused key folder: the owner of {anc} is unknown: {dir_path}")
        if _winacl._norm(owner, user_sid, local) not in trusted_owners:
            raise ValueError(
                f"Refused key folder: {anc} is owned by {owner}, who could re-permission it and swap "
                f"the signing key folder: {dir_path}"
            )
        for ace in aces:
            if ace["type"] in _DENY_ACE_TYPES or ace["inherit_only"]:
                continue
            if _resolve_machine_alias(ace["sid"], user_sid, local) in trusted:
                continue
            if ace["rights"] & _DIR_WRITE_RIGHTS:
                raise ValueError(
                    f"Refused key folder: {anc} lets {ace['sid']} replace or rename the folders inside it, "
                    f"so the signing key folder could be swapped: {dir_path}"
                )


def secure_private_key_dir(dir_path: str | Path) -> None:
    """Makes the key directory private before any private key is written to it, then checks it.

    Windows: removes inherited entries and grants the current account full control (inherited by
    new files), then checks the resulting ACL with the same rule as key loading.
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


def _set_windows_acl_test_hooks(**hooks: Any) -> None:
    global _cached_win_user_sid
    _WIN_HOOKS.update(hooks)
    _cached_win_user_sid = None


def _reset_windows_acl_test_hooks() -> None:
    global _cached_win_user_sid
    _WIN_HOOKS.update({"platform": None, "read_sddl": None, "user_sid": None, "set_dir_acl": None, "local_sids": None})
    _cached_win_user_sid = None


def _is_windows() -> bool:
    plat = _WIN_HOOKS.get("platform")
    if plat is not None:
        return bool(plat == "nt")
    return os.name == "nt"


def _current_windows_user_sid() -> str:
    """The current account's SID, read with the system PowerShell from the kernel link (see _winacl)."""
    global _cached_win_user_sid
    hook = _WIN_HOOKS.get("user_sid")
    if callable(hook):
        return str(hook())
    if _cached_win_user_sid:
        return _cached_win_user_sid
    _cached_win_user_sid = _winacl._current_user_sid(_winacl.Tools())
    return _cached_win_user_sid


def _local_windows_account_sids() -> dict[str, str] | None:
    """This machine's built-in Administrator and Guest SIDs (SDDL aliases LA and LG), read from the
    system (see _winacl.local_account_sids); None if unknown."""
    hook = _WIN_HOOKS.get("local_sids")
    if callable(hook):
        res = hook()
        if isinstance(res, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in res.items()):
            return {str(k): str(v) for k, v in res.items()}
        return None  # anything else is unknown: the aliases then match no account
    return _winacl.local_account_sids()


def _resolve_machine_alias(sid: str, user_sid: str, local: Callable[[], Any] | None) -> str:
    """LA and LG (this machine's built-in Administrator and Guest) as the current account's SID when
    the system says they are that account; otherwise unchanged, so they never match (fail closed)."""
    if sid in ("LA", "LG"):
        return _winacl.machine_alias_sid(sid, user_sid, local)
    return sid


def _read_windows_sddl(target_path: str) -> str:
    """Returns the SDDL (owner, group and DACL) of one file or directory, or raises (see _winacl)."""
    hook = _WIN_HOOKS.get("read_sddl")
    if callable(hook):
        return str(hook(target_path))
    return _winacl._read_sddl(target_path, _winacl.Tools())


def _set_windows_owner_only_dir_acl(dir_path: str, user_sid: str) -> None:
    """Replaces a directory's ACL with one protected entry: full control for user_sid, inherited by
    new files and subfolders (see _winacl). The caller's ACL check refuses anything else it finds."""
    hook = _WIN_HOOKS.get("set_dir_acl")
    if callable(hook):
        hook(dir_path, user_sid)
        return
    if not isinstance(user_sid, str) or not re.fullmatch(r"S-1-[0-9-]+", user_sid):
        raise RuntimeError("no current account SID")
    _winacl._apply(dir_path, user_sid, _winacl.Tools())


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


def sddl_owner_only_violation(sddl: Any, user_sid: Any, local_sids: Callable[[], Any] | None = None) -> str | None:
    """Owner-only rule for key files and the key directory: every entry that grants access to
    this object must be for the current account, SYSTEM or Administrators. Returns the first other
    principal found, or None.

    SDDL writes this machine's built-in Administrator (RID 500) and Guest (RID 501) as LA and LG,
    also when that account is the current one. They count as the current account only when
    local_sids (this machine's SIDs for them, read from the system) says so; without it, or when it
    fails, they are another account (fail closed). Any other alias that is not mapped stays an
    alias and so is refused."""
    if not isinstance(user_sid, str) or not re.fullmatch(r"S-1-[0-9-]+", user_sid):
        raise ValueError("no current account SID")
    # Owner Rights and Creator Owner only ever stand for the object's owner.
    allowed = {user_sid.upper(), SID_SYSTEM, SID_ADMINISTRATORS, SID_OWNER_RIGHTS, SID_CREATOR_OWNER}
    local = _winacl._once(local_sids)
    for ace in parse_sddl_dacl(sddl):
        if ace["type"] in _DENY_ACE_TYPES or ace["inherit_only"]:
            continue
        if _resolve_machine_alias(ace["sid"], user_sid, local) not in allowed:
            return str(ace["sid"])
    return None


def sddl_write_by_untrusted_principal(sddl: Any, *, is_dir: bool = False) -> str | None:
    """Returns the first principal other than SYSTEM, Administrators or TrustedInstaller that can
    modify or replace this object, or None. The owner counts too: it can always re-permission the
    object and then replace it, whatever the DACL says. An SDDL without an owner is not trusted."""
    trusted = {SID_SYSTEM, SID_ADMINISTRATORS, SID_TRUSTED_INSTALLER}
    owner = _winacl._parse_sddl(sddl)["owner"] if isinstance(sddl, str) else None
    if not owner:
        return "unknown owner"
    if _winacl._norm(owner) not in trusted:
        return str(owner)
    mask = _DIR_WRITE_RIGHTS if is_dir else _FILE_WRITE_RIGHTS
    for ace in parse_sddl_dacl(sddl):
        if ace["type"] in _DENY_ACE_TYPES or ace["inherit_only"]:
            continue
        if ace["sid"] in trusted:
            continue
        if ace["rights"] & mask:
            return str(ace["sid"])
    return None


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
