"""Owner-only Windows permissions for the evidence pack folder, as the Node package's vault/winacl.js does it.

On Windows a new folder inherits the permissions of its parent, and os.chmod neither sets nor reads an access list.
ensure_private() sets a protected, owner-only access list (no inheritance, one allow entry for the current user's SID), reads
it back as SDDL and checks it. If it cannot be set or checked it raises OSError and nothing is written.

The check accepts allow entries for the current user, SYSTEM and the Administrators group and any deny entry, and requires that
the owner is one of them. The folder's list must be protected from inheritance. SDDL writes this machine's built-in Administrator
and Guest as LA and LG: they count as the current user only when the system itself resolves them to its SID (never by reusing the
current user's SID prefix, which for a domain account is the domain's), and match no account when they cannot be resolved; they are
resolved with ConvertStringSidToSidW from advapi32, the function that defines those SDDL constants. Everything else runs as .NET calls
in the system PowerShell, taken from the kernel's \\SystemRoot link, never from PATH or the current directory.
"""
from __future__ import annotations

import errno
import ntpath
import os
import re
import subprocess
import sys
from typing import Any, Callable, Dict, List, Optional

SYSTEM_SID = "S-1-5-18"
ADMINS_SID = "S-1-5-32-544"
_ALIASES = {
    "SY": SYSTEM_SID, "BA": ADMINS_SID, "BU": "S-1-5-32-545", "BG": "S-1-5-32-546", "PU": "S-1-5-32-547",
    "AU": "S-1-5-11", "WD": "S-1-1-0", "OW": "S-1-3-4", "CO": "S-1-3-0", "CG": "S-1-3-1", "IU": "S-1-5-4",
    "NU": "S-1-5-2", "AN": "S-1-5-7", "LS": "S-1-5-19", "NS": "S-1-5-20",
}
_MACHINE_RIDS = {"LA": 500, "LG": 501}
_SID_RE = re.compile(r"^S-1-\d+(?:-\d+)+$")
_PS_RE = re.compile(r"^[A-Za-z]:\\[^%!\"]+\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$", re.I)
_TIMEOUT_S = 30

_SID_SCRIPT = "$ErrorActionPreference='Stop'; [Console]::Out.Write([System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value)"
_SDDL_SCRIPT = (
    "$ErrorActionPreference='Stop'; "
    "function sd($p) { if (([int][System.IO.File]::GetAttributes($p) -band 16) -ne 0) { $a = [System.IO.DirectoryInfo]::new($p).GetAccessControl() } "
    "else { $a = [System.IO.FileInfo]::new($p).GetAccessControl() }; "
    "return $a.GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]14) }; "
    "[Console]::Out.Write((sd $env:ZN_ACL_PATH))"
)
_PRIVATE_SCRIPT = "\n".join([
    "$ErrorActionPreference='Stop'",
    "$p = $env:ZN_ACL_PATH",
    "$sid = [System.Security.Principal.SecurityIdentifier]::new($env:ZN_ACL_SID)",
    "$full = [System.Security.AccessControl.FileSystemRights]::FullControl",
    "$allow = [System.Security.AccessControl.AccessControlType]::Allow",
    "$acl = [System.Security.AccessControl.DirectorySecurity]::new()",
    "$acl.SetAccessRuleProtection($true, $false)",
    "$inh = [System.Security.AccessControl.InheritanceFlags]([int]1 -bor [int]2)",
    "$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid, $full, $inh, "
    "[System.Security.AccessControl.PropagationFlags]::None, $allow))",
    "[System.IO.DirectoryInfo]::new($p).SetAccessControl($acl)",
])

Runner = Callable[[str, List[str], Dict[str, str]], Dict[str, Any]]
LocalSids = Callable[[], Optional[Dict[str, str]]]


def system_powershell() -> Optional[str]:
    """The system PowerShell, resolved from the kernel's SystemRoot link; None when it cannot be found."""
    if os.name != "nt":
        return None
    try:
        ps = os.path.realpath("\\\\?\\GLOBALROOT\\SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")
    except OSError:
        return None
    if ps.startswith("\\\\?\\"):
        ps = ps[4:]
    return ps if _PS_RE.match(ps) and os.path.isfile(ps) else None


def _str_env(env: Dict[str, Any]) -> Dict[str, str]:
    """Environment for a child process: every value a str (paths included), no entry without a value."""
    return {str(k): os.fspath(v) if isinstance(v, os.PathLike) else str(v) for k, v in env.items() if v is not None}


def _default_run(file: str, args: List[str], env: Dict[str, str]) -> Dict[str, Any]:
    child = {"SystemRoot": os.environ.get("SystemRoot") or os.environ.get("windir") or "C:\\Windows"}
    child["PSModulePath"] = ntpath.join(ntpath.dirname(file), "Modules")
    child.update(_str_env(env))
    try:
        r = subprocess.run([file] + args, capture_output=True, text=True, timeout=_TIMEOUT_S, env=child, shell=False,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.SubprocessError) as e:
        return {"status": 1, "stdout": "", "stderr": str(e)}
    return {"status": r.returncode, "stdout": r.stdout or "", "stderr": r.stderr or ""}


class Tools:
    """The commands used, with an injectable runner for tests."""

    def __init__(self, run: Optional[Runner] = None, powershell: Optional[str] = None) -> None:
        self.run: Runner = run or _default_run
        self.powershell = powershell if (run is not None or powershell is not None) else system_powershell()


def _why(r: Dict[str, Any]) -> str:
    t = re.sub(r"\s+", " ", str(r.get("stderr") or r.get("stdout") or "")).strip()[:160]
    return ": " + t if t else ""


def _fail(what: str, detail: str = "") -> OSError:
    return OSError(errno.EPERM, f"zn could not make {what} private to your Windows account" + (f" ({detail})" if detail else "")
                   + ", so it will not write the pack there. Next step: use a new folder on a local NTFS drive where you can change permissions.")


def _parse_sddl(sddl: str) -> Dict[str, Any]:
    s = str(sddl or "").strip()
    o = re.search(r"(?:^|[^A-Z])O:(S-1-\d+(?:-\d+)+|[A-Z]{2})", s)
    owner = o.group(1) if o else None
    d = s.find("D:")
    if d < 0:
        return {"owner": owner, "has_dacl": False, "flags": "", "aces": []}
    rest = s[d + 2:]
    sacl = rest.find("S:")
    if sacl >= 0:
        rest = rest[:sacl]
    first = rest.find("(")
    flags = rest if first < 0 else rest[:first]
    aces = []
    for m in re.finditer(r"\(([^()]*)\)", rest):
        f = m.group(1).split(";")
        aces.append({"type": f[0], "flags": f[1] if len(f) > 1 else "", "sid": f[5] if len(f) > 5 else ""})
    return {"owner": owner, "has_dacl": True, "flags": flags, "aces": aces}


def _dacl_malformed(sddl: str) -> bool:
    """True when the entries of the access list do not close properly (cut off or extra parentheses): the text cannot be trusted."""
    s = str(sddl or "").strip()
    d = s.find("D:")
    if d < 0:
        return False
    rest = s[d + 2:]
    sacl = rest.find("S:")
    if sacl >= 0:
        rest = rest[:sacl]
    depth = 0
    for ch in rest:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth < 0:
                return True
        if depth > 1:
            return True  # entries do not nest
    return depth != 0


def _once(fn: Optional[LocalSids]) -> Optional[LocalSids]:
    """fn, called at most once; an error counts as None (unknown)."""
    if fn is None:
        return None
    box: List[Optional[Dict[str, str]]] = []

    def get() -> Optional[Dict[str, str]]:
        if not box:
            try:
                box.append(fn())
            except Exception:  # noqa: BLE001 - unknown machine SIDs only mean the aliases match no account
                box.append(None)
        return box[0]
    return get


def _convert_string_sid(alias: str) -> Optional[str]:
    """The SID string that Windows gives an SDDL SID constant such as LA or LG (ConvertStringSidToSidW, which resolves LA and
    LG to this machine's own accounts); None off Windows or on any failure."""
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    try:
        advapi = ctypes.WinDLL("advapi32", use_last_error=True)
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        to_sid = advapi.ConvertStringSidToSidW
        to_sid.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(ctypes.c_void_p)]
        to_sid.restype = wintypes.BOOL
        to_text = advapi.ConvertSidToStringSidW
        to_text.argtypes = [ctypes.c_void_p, ctypes.POINTER(wintypes.LPWSTR)]
        to_text.restype = wintypes.BOOL
        local_free = kernel.LocalFree
        local_free.argtypes = [ctypes.c_void_p]
        local_free.restype = ctypes.c_void_p
        psid = ctypes.c_void_p()
        if not to_sid(alias, ctypes.byref(psid)) or not psid.value:
            return None
        try:
            text = wintypes.LPWSTR()
            if not to_text(psid, ctypes.byref(text)) or text.value is None:
                return None
            try:
                return str(text.value)
            finally:
                local_free(ctypes.cast(text, ctypes.c_void_p))
        finally:
            local_free(psid)
    except (OSError, AttributeError, ValueError):
        return None


def local_account_sids(convert: Optional[Callable[[str], Optional[str]]] = None) -> Optional[Dict[str, str]]:
    """{"LA": sid, "LG": sid}: this machine's built-in Administrator and Guest, as Windows resolves those SDDL constants;
    None when they cannot be read."""
    conv = convert or _convert_string_sid
    out: Dict[str, str] = {}
    for alias, rid in _MACHINE_RIDS.items():
        try:
            sid = str(conv(alias) or "").strip().upper()
        except Exception:  # noqa: BLE001 - unknown means unresolved
            return None
        if not re.fullmatch(rf"S-1-5-21-\d+-\d+-\d+-{rid}", sid):
            return None
        out[alias] = sid
    return out


def machine_alias_sid(alias: Any, user_sid: Any, local_sids: Optional[LocalSids] = None) -> str:
    """The SID that LA or LG (this machine's built-in Administrator, RID 500, or Guest, RID 501) stands for when it may be
    the current account; otherwise the alias itself, which matches no account and so is never trusted.

    The alias can only be the current account when that account's SID ends in the same RID. Its SID is then read from the
    system (local_sids), never built from the current account's SID prefix: for a domain account that prefix is the
    domain's, and the domain's Administrator or Guest would be taken for this machine's own. Unknown means unresolved."""
    t = str(alias or "").strip().upper()
    rid = _MACHINE_RIDS.get(t)
    me = str(user_sid or "").strip().upper()
    if rid is None or local_sids is None or not re.fullmatch(rf"S-1-5-21-\d+-\d+-\d+-{rid}", me):
        return t
    try:
        sids = local_sids()
    except Exception:  # noqa: BLE001 - unknown means unresolved
        return t
    sid = str((sids or {}).get(t) or "").strip().upper()
    return sid if re.fullmatch(rf"S-1-5-21-\d+-\d+-\d+-{rid}", sid) else t


def _norm(ident: Any, user_sid: Any = None, local_sids: Optional[LocalSids] = None) -> str:
    t = str(ident or "").strip().upper()
    if t in _ALIASES:
        return _ALIASES[t]
    if t in _MACHINE_RIDS:
        return machine_alias_sid(t, user_sid, local_sids)
    return t


def problems(sddl: str, user_sid: str, local_sids: Optional[LocalSids] = None) -> List[str]:
    """Problems with the SDDL of a folder, as short strings; an empty list means private.

    local_sids returns this machine's LA and LG SIDs (see local_account_sids); without it those aliases are never trusted."""
    acl = _parse_sddl(sddl)
    me = _norm(user_sid)
    local = _once(local_sids)

    def trusted(ident: Any) -> bool:
        n = _norm(ident, me, local)
        return n in (me, SYSTEM_SID, ADMINS_SID)

    if not acl["has_dacl"]:
        return ["no access list (open to everyone)"]
    if _dacl_malformed(sddl):
        return ["access list is malformed"]
    out: List[str] = []
    if not acl["owner"] or not trusted(acl["owner"]):
        out.append("owner is " + (acl["owner"] or "unknown"))
    if "P" not in re.sub(r"AI|AR|NO_ACCESS_CONTROL", "", acl["flags"]):
        out.append("inherits permissions from its parent")
    for a in acl["aces"]:
        if a["type"] in ("D", "XD"):
            continue  # a deny entry only narrows access
        if a["type"] not in ("A", "XA"):
            out.append("entry type " + a["type"])
            continue
        if "ID" in re.findall(r"[A-Z]{2}", a["flags"]):
            out.append("inherited entry for " + a["sid"])
            continue
        if a["sid"] == "" or not trusted(a["sid"]):
            out.append("allows " + (a["sid"] or "unknown"))
    return out


def owner_problems(sddl: str, user_sid: str, local_sids: Optional[LocalSids] = None) -> List[str]:
    """Problem with the owner of a file's SDDL (not the current account, SYSTEM or Administrators); empty when fine."""
    owner = _parse_sddl(sddl)["owner"]
    me = _norm(user_sid)
    if not owner:
        return ["owner is unknown"]
    return [] if _norm(owner, me, _once(local_sids)) in (me, SYSTEM_SID, ADMINS_SID) else ["owner is " + owner]


def _current_user_sid(tools: Tools) -> str:
    if not tools.powershell:
        raise _fail("the pack folder", "the system PowerShell was not found")
    r = tools.run(tools.powershell, ["-NoProfile", "-NonInteractive", "-Command", _SID_SCRIPT], {})
    m = re.match(r"^(S-1-\d+(?:-\d+)+)$", str(r.get("stdout") or "").strip())
    if r.get("status") != 0 or not m:
        raise _fail("the pack folder", "could not read the account SID")
    return m.group(1)


def _read_sddl(target: str, tools: Tools) -> str:
    if not tools.powershell:
        raise _fail(target, "the system PowerShell was not found")
    r = tools.run(tools.powershell, ["-NoProfile", "-NonInteractive", "-Command", _SDDL_SCRIPT], _str_env({"ZN_ACL_PATH": target}))
    text = str(r.get("stdout") or "").strip()
    if r.get("status") != 0 or "D:" not in text:
        raise _fail(target, "could not read its permissions" + _why(r))
    return text


def _apply(target: str, sid: str, tools: Tools) -> None:
    if not tools.powershell:
        raise _fail(target, "the system PowerShell was not found")
    r = tools.run(tools.powershell, ["-NoProfile", "-NonInteractive", "-Command", _PRIVATE_SCRIPT], _str_env({"ZN_ACL_PATH": target, "ZN_ACL_SID": sid}))
    if r.get("status") != 0:
        raise _fail(target, "could not set its permissions" + _why(r))


def ensure_private(target: str, tools: Optional[Tools] = None) -> None:
    """Make the folder `target` owner-only and check it; raises OSError if that cannot be done."""
    t = tools or Tools()
    sid = _current_user_sid(t)
    if not _SID_RE.match(sid):
        raise _fail(target, "unexpected account SID")
    local = _once(lambda: local_account_sids())
    issues = problems(_read_sddl(target, t), sid, local)
    if issues:
        _apply(target, sid, t)
        issues = problems(_read_sddl(target, t), sid, local)
        if issues:
            raise _fail(target, "; ".join(issues[:2]))
