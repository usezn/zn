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
    assert _winacl.problems(_winacl._read_sddl(str(out), tools), sid) == []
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

