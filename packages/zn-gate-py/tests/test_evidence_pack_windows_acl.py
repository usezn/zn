"""evidence pack on Windows: the output folder gets an owner-only access list that is read back and checked, and the pack
is refused (nothing written) when that cannot be done. The runner of the system PowerShell is replaced by a fake that keeps an
invented access list; one test uses the real folder on a Windows host. Only temporary folders and invented values."""
import hashlib
import sys

import pytest

from zn_gate import _winacl
from zn_gate import evidence as py_ev
from zn_gate import evidence_pack as ep

ME = "S-1-5-21-1111111111-2222222222-3333333333-1001"
OTHER = "S-1-5-21-1111111111-2222222222-3333333333-1002"
OPEN_SDDL = f"O:{ME}G:DUD:AI(A;OICI;FA;;;{ME})(A;OICI;FR;;;BU)(A;OICI;FA;;;SY)"
PRIVATE_SDDL = f"O:{ME}G:DUD:PAI(A;OICI;FA;;;{ME})"
GENESIS = "0" * 64


def _ledger(path):
    base = {"id": "ev_test_0", "timestamp": "2026-11-01T10:00:00.000Z", "agent_environment": "agent-a", "phase": "tool-call",
            "tool_name": "shell", "payload_sha256": "0" * 64, "payload_preview": "p", "verdict": "allow", "rule": None,
            "reason": None, "confidence": 1, "latency_us": 3, "engine": "e", "prev_hash": GENESIS}
    h = hashlib.sha256((GENESIS + ":" + py_ev._canonical(base)).encode("utf-8")).hexdigest()
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(py_ev._canonical({**base, "record_hash": h}) + "\n")


class FakeShell:
    def __init__(self, sddl, after_apply=None, apply_status=0):
        self.sddl = sddl
        self.after_apply = after_apply
        self.apply_status = apply_status
        self.applied = 0
        self.reads = 0

    def __call__(self, file, args, env):
        script = args[-1]
        if "WindowsIdentity" in script:
            return {"status": 0, "stdout": ME, "stderr": ""}
        if "SetAccessControl" in script:
            self.applied += 1
            if self.apply_status:
                return {"status": 1, "stdout": "", "stderr": "Attempted to perform an unauthorized operation."}
            self.sddl = self.after_apply or PRIVATE_SDDL
            return {"status": 0, "stdout": "", "stderr": ""}
        self.reads += 1
        return {"status": 0, "stdout": self.sddl, "stderr": ""}


@pytest.fixture
def win(monkeypatch):
    monkeypatch.setattr(ep, "_is_windows", lambda: True)
    monkeypatch.setattr(_winacl, "system_powershell", lambda: "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe")

    def install(shell):
        monkeypatch.setattr(_winacl, "_default_run", shell)
        return shell
    return install


@pytest.fixture
def log(tmp_path):
    p = tmp_path / "log.jsonl"
    _ledger(str(p))
    return str(p)


def _run(log, out):
    return ep.write_evidence_pack(log, str(out), generator="test", now=None)


def test_existing_shared_folder_gets_an_owner_only_acl_that_is_checked(win, log, tmp_path):
    shell = win(FakeShell(OPEN_SDDL))
    out = tmp_path / "shared"
    out.mkdir()
    res = _run(log, out)
    assert shell.applied == 1 and shell.reads == 2  # read, set, read back
    assert shell.sddl == PRIVATE_SDDL
    assert res["files"] and any(out.iterdir())


def test_already_private_folder_is_not_changed(win, log, tmp_path):
    shell = win(FakeShell(PRIVATE_SDDL))
    out = tmp_path / "mine"
    _run(log, out)
    assert shell.applied == 0


def test_other_principals_after_the_change_refuse_the_pack_and_write_nothing(win, log, tmp_path):
    shell = win(FakeShell(OPEN_SDDL, after_apply=f"O:{ME}G:DUD:PAI(A;OICI;FA;;;{ME})(A;OICI;FR;;;{OTHER})"))
    out = tmp_path / "shared"
    out.mkdir()
    with pytest.raises(OSError) as e:
        _run(log, out)
    assert "is not private to your account and zn could not make it so" in str(e.value)
    assert "allows " + OTHER in str(e.value)
    assert getattr(e.value, "pack_started") is False  # noqa: B009
    assert list(out.iterdir()) == []
    assert shell.applied == 1


def test_inheriting_folder_is_refused(win, log, tmp_path):
    win(FakeShell(OPEN_SDDL, after_apply=f"O:{ME}G:DUD:AI(A;OICI;FA;;;{ME})"))
    out = tmp_path / "shared"
    out.mkdir()
    with pytest.raises(OSError, match="inherits permissions"):
        _run(log, out)
    assert list(out.iterdir()) == []


def test_failing_tool_refuses_the_pack_and_removes_a_folder_the_pack_created(win, log, tmp_path):
    shell = win(FakeShell(OPEN_SDDL, apply_status=1))
    out = tmp_path / "new"
    with pytest.raises(OSError, match="could not set its permissions"):
        _run(log, out)
    assert not out.exists()  # created by the pack, so it is removed
    assert shell.applied == 1


def test_failing_tool_leaves_an_existing_folder_empty(win, log, tmp_path):
    win(FakeShell(OPEN_SDDL, apply_status=1))
    out = tmp_path / "shared"
    out.mkdir()
    with pytest.raises(OSError):
        _run(log, out)
    assert out.exists() and list(out.iterdir()) == []


def test_missing_powershell_refuses_the_pack(monkeypatch, log, tmp_path):
    monkeypatch.setattr(ep, "_is_windows", lambda: True)
    monkeypatch.setattr(_winacl, "system_powershell", lambda: None)
    out = tmp_path / "shared"
    out.mkdir()
    with pytest.raises(OSError, match="system PowerShell was not found"):
        _run(log, out)
    assert list(out.iterdir()) == []


def test_unreadable_acl_refuses_the_pack(win, log, tmp_path):
    def broken(file, args, env):
        if "WindowsIdentity" in args[-1]:
            return {"status": 0, "stdout": ME, "stderr": ""}
        return {"status": 1, "stdout": "", "stderr": "denied"}
    win(broken)
    out = tmp_path / "shared"
    out.mkdir()
    with pytest.raises(OSError, match="could not read its permissions"):
        _run(log, out)
    assert list(out.iterdir()) == []


@pytest.mark.skipif(sys.platform != "win32", reason="needs real Windows permissions")
def test_real_shared_folder_becomes_owner_only(log, tmp_path):
    out = tmp_path / "shared"
    out.mkdir()
    _run(log, out)
    tools = _winacl.Tools()
    sid = _winacl._current_user_sid(tools)
    assert _winacl.problems(_winacl._read_sddl(str(out), tools), sid, _winacl.local_account_sids) == []
    assert any(out.iterdir())


def test_runner_environment_holds_only_strings_even_for_a_path_target(win, log, tmp_path):
    import pathlib
    seen = []

    class Strict(FakeShell):
        def __call__(self, file, args, env):
            seen.append(dict(env))
            assert all(isinstance(k, str) and isinstance(v, str) for k, v in env.items())
            return super().__call__(file, args, env)

    win(Strict(OPEN_SDDL))
    _winacl.ensure_private(pathlib.Path(tmp_path))
    assert seen and all(set(e) <= {"ZN_ACL_PATH", "ZN_ACL_SID"} for e in seen)
    assert _winacl._str_env({"A": pathlib.Path("x"), "B": None, "C": 3}) == {"A": "x", "C": "3"}



LOCAL_ADMIN = "S-1-5-21-1111111111-2222222222-3333333333-500"
LOCAL_GUEST = "S-1-5-21-1111111111-2222222222-3333333333-501"
DOMAIN_ADMIN = "S-1-5-21-4444444444-5555555555-6666666666-500"
DOMAIN_GUEST = "S-1-5-21-4444444444-5555555555-6666666666-501"
LOCAL = {"LA": LOCAL_ADMIN, "LG": LOCAL_GUEST}


def test_machine_aliases_come_from_the_system_never_from_the_account_sid():
    sddl = "O:LAG:DUD:PAI(A;OICI;FA;;;LA)"
    assert _winacl.problems(sddl, LOCAL_ADMIN, lambda: LOCAL) == []
    # A domain account with RID 500 or 501 is not this machine's Administrator or Guest.
    assert _winacl.problems(sddl, DOMAIN_ADMIN, lambda: LOCAL) == ["owner is LA", "allows LA"]
    assert _winacl.problems("O:LGG:DUD:PAI(A;OICI;FA;;;LG)", DOMAIN_GUEST, lambda: LOCAL) == ["owner is LG", "allows LG"]
    assert _winacl.owner_problems("O:LGG:DUD:PAI", DOMAIN_GUEST, lambda: LOCAL) == ["owner is LG"]
    assert _winacl.owner_problems("O:LAG:DUD:PAI", LOCAL_ADMIN, lambda: LOCAL) == []

    # Unknown machine SIDs: fail closed.
    def broken():
        raise OSError("no PowerShell")

    for local in (None, lambda: None, broken, lambda: {"LA": DOMAIN_ADMIN, "LG": DOMAIN_GUEST}):
        assert _winacl.problems(sddl, LOCAL_ADMIN, local) == ["owner is LA", "allows LA"]
    # Read once per check, and only when the account's RID could match.
    calls = []
    _winacl.problems(sddl, ME, lambda: calls.append(1) or LOCAL)
    assert calls == []
    _winacl.problems(sddl, LOCAL_ADMIN, lambda: calls.append(1) or LOCAL)
    assert calls == [1]


def test_local_account_sids_reads_the_system_and_refuses_odd_output():
    def conv(table):
        return lambda alias: table.get(alias)

    assert _winacl.local_account_sids(conv({"LA": LOCAL_ADMIN.lower(), "LG": LOCAL_GUEST + " "})) == LOCAL
    for table in ({"LA": LOCAL_GUEST, "LG": LOCAL_ADMIN}, {"LA": LOCAL_ADMIN}, {}, {"LA": "S-1-5-32-544", "LG": LOCAL_GUEST},
                  {"LA": LOCAL_ADMIN + " x", "LG": LOCAL_GUEST}):
        assert _winacl.local_account_sids(conv(table)) is None

    def broken(_alias):
        raise OSError("advapi32 missing")

    assert _winacl.local_account_sids(broken) is None
    if sys.platform != "win32":
        assert _winacl.local_account_sids() is None  # nothing to ask off Windows


@pytest.mark.skipif(sys.platform != "win32", reason="needs the real Windows lookup")
def test_real_lookup_resolves_this_machines_administrator_and_guest():
    sids = _winacl.local_account_sids()
    assert sids is not None, "ConvertStringSidToSidW did not resolve LA and LG"
    assert sids["LA"].endswith("-500") and sids["LG"].endswith("-501")
    assert sids["LA"].rsplit("-", 1)[0] == sids["LG"].rsplit("-", 1)[0]  # one machine domain
    # The built-in accounts get exactly those SIDs from the system's own SDDL parser and writer.
    tools = _winacl.Tools()
    me = _winacl._current_user_sid(tools)
    expect = [] if me.upper() == sids["LA"] else ["owner is LA"]
    assert _winacl.owner_problems("O:LAG:SYD:PAI", me, _winacl.local_account_sids) == expect


class MachineShell(FakeShell):
    """FakeShell for an account `me` on a machine whose built-in Administrator and Guest are LOCAL."""

    def __init__(self, me, sddl, after_apply):
        super().__init__(sddl, after_apply)
        self.me = me
        self.local_reads = 0

    def convert(self, alias):
        if alias == "LA":
            self.local_reads += 1
        return LOCAL.get(alias)

    def __call__(self, file, args, env):
        if "WindowsIdentity" in args[-1]:
            return {"status": 0, "stdout": self.me, "stderr": ""}
        return super().__call__(file, args, env)


def test_folder_of_this_machines_administrator_is_not_private_to_a_domain_administrator(win, log, tmp_path, monkeypatch):
    mine = f"O:{DOMAIN_ADMIN}G:DUD:PAI(A;OICI;FA;;;{DOMAIN_ADMIN})"
    shell = win(MachineShell(DOMAIN_ADMIN, "O:LAG:DUD:PAI(A;OICI;FA;;;LA)", mine))
    monkeypatch.setattr(_winacl, "_convert_string_sid", shell.convert)
    out = tmp_path / "shared"
    out.mkdir()
    _run(log, out)
    assert shell.applied == 1 and shell.sddl == mine  # replaced, not taken as already private
    assert shell.local_reads == 1


def test_folder_of_this_machines_administrator_is_private_to_that_administrator(win, log, tmp_path, monkeypatch):
    shell = win(MachineShell(LOCAL_ADMIN, "O:LAG:DUD:PAI(A;OICI;FA;;;LA)", None))
    monkeypatch.setattr(_winacl, "_convert_string_sid", shell.convert)
    out = tmp_path / "mine"
    out.mkdir()
    _run(log, out)
    assert shell.applied == 0 and shell.local_reads == 1
