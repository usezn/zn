"""A run under a changed HOME and ZN_HOME never touches the account's own ~/.zn/evidence.jsonl, and the state folder is
read when it is used. The account's folder is taken from the account record, before the suite changed HOME."""

import json
import os
import pwd
import shutil
import subprocess
import sys

import pytest

REAL_LEDGER = os.path.join(pwd.getpwuid(os.getuid()).pw_dir, ".zn", "evidence.jsonl") if os.name != "nt" else None
SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src")
NODE_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "zn-gate"))


def _snapshot(path):
    try:
        st = os.stat(path)
        return (st.st_size, st.st_mtime_ns)
    except FileNotFoundError:
        return None


def _env(tmp_path, **extra):
    env = {k: v for k, v in os.environ.items() if k not in ("ZN_HOME", "HOME", "USERPROFILE", "NODE_OPTIONS")}
    env.update({"PYTHONPATH": SRC, "ZN_NO_COMPILE_CACHE": "1", "PYTHONDONTWRITEBYTECODE": "1"})
    env.update(extra)
    return env


def test_suite_runs_with_its_own_home():
    assert "ZN_HOME" not in os.environ
    assert os.environ["HOME"] == os.environ["USERPROFILE"]
    if REAL_LEDGER:
        assert os.path.dirname(os.path.dirname(REAL_LEDGER)) != os.environ["HOME"]


@pytest.mark.skipif(REAL_LEDGER is None, reason="needs the POSIX account record")
def test_python_ledger_under_fake_home_leaves_the_account_ledger_alone(tmp_path):
    before = _snapshot(REAL_LEDGER)
    home, zn = tmp_path / "h", tmp_path / "z"
    code = "from zn_gate import evidence; evidence.log_evidence({'agent': 't', 'payload': 'x', 'verdict': 'allow'})"
    r = subprocess.run([sys.executable, "-c", code], env=_env(tmp_path, HOME=str(home), USERPROFILE=str(home), ZN_HOME=str(zn)),
                       capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    assert len((zn / "evidence.jsonl").read_text().splitlines()) == 1
    assert _snapshot(REAL_LEDGER) == before


@pytest.mark.skipif(REAL_LEDGER is None or not shutil.which("node") or not os.path.isdir(os.path.join(NODE_ROOT, "lib")),
                    reason="needs node and the Node package in the repo")
@pytest.mark.parametrize("late", [False, True])
def test_node_hook_under_fake_home_leaves_the_account_ledger_alone(tmp_path, late):
    before = _snapshot(REAL_LEDGER)
    home, zn = tmp_path / "h", tmp_path / "z"
    script = (
        "const path=require('path');const root=process.env.ZN_TEST_ROOT;"
        "const runner=require(path.join(root,'lib','hooks','runner'));const {getAdapter}=require(path.join(root,'lib','agents'));"
        "if(process.env.ZN_TEST_LATE){const l=JSON.parse(process.env.ZN_TEST_LATE);for(const k of Object.keys(l))process.env[k]=l[k];}"
        "const ev={session_id:'s',cwd:process.cwd(),hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command:'cat ~/.aws/credentials'},tool_use_id:'t'};"
        "runner.handle(getAdapter('claude-code'),ev,{}).then(r=>{if(r.decision.decision!=='deny')process.exit(3);},()=>process.exit(4));"
    )
    fake = {"HOME": str(home), "USERPROFILE": str(home), "ZN_HOME": str(zn)}
    extra = {"ZN_TEST_ROOT": NODE_ROOT}
    if late:
        extra["ZN_TEST_LATE"] = json.dumps(fake)
    else:
        extra.update(fake)
    empty = tmp_path / "cwd"
    empty.mkdir()
    r = subprocess.run([shutil.which("node"), "-e", script], cwd=str(empty), env=_env(tmp_path, **extra),
                       capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    assert len((zn / "evidence.jsonl").read_text().splitlines()) == 1
    assert _snapshot(REAL_LEDGER) == before
