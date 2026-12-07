"""`zn-gate evidence --verify` prints the same report in the Node and the Python package.

A verified chain goes to stdout; a failure goes to stderr, with the ledger path, the number of
records, the same wording and the same exit code (0 intact, 1 truncated or tampered).
"""
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

NODE = shutil.which("node")
ROOT = Path(__file__).resolve().parents[2]
NODE_CLI = ROOT / "zn-gate" / "bin" / "cli.js"
SRC = Path(__file__).resolve().parents[1] / "src"

pytestmark = pytest.mark.skipif(NODE is None or not NODE_CLI.is_file(), reason="Node package not available")

sys.path.insert(0, str(SRC))
from zn_gate.evidence import log_evidence  # noqa: E402


def _env(home):
    env = dict(os.environ)
    env.update(ZN_HOME=str(home), HOME=str(home / "_h"), USERPROFILE=str(home / "_h"), NO_COLOR="1",
               ZN_NO_UPDATE_CHECK="1", ZN_STATS="off", ZN_LOCAL_ONLY="true", PYTHONPATH=str(SRC))
    (home / "_h").mkdir(exist_ok=True)
    return env


def _ledger(home, n=4):
    p = home / "evidence.jsonl"
    for i in range(n):
        log_evidence({"payload": f"example-{i}", "tool_name": "bash", "agent": "a", "engine": "e"}, file_path=str(p))
    return p


def _cut(p):
    data = p.read_bytes()
    p.write_bytes(data[:-40])


def _tamper(p):
    p.write_text(p.read_text(encoding="utf-8").replace('"allow"', '"deny"', 1), encoding="utf-8")


def _run(home):
    out = {}
    for name, cmd in (("node", [NODE, str(NODE_CLI), "evidence", "--verify"]),
                      ("python", [sys.executable, "-m", "zn_gate", "evidence", "--verify"])):
        r = subprocess.run(cmd, env=_env(home), capture_output=True, text=True, timeout=120, cwd=str(home))
        out[name] = r
    return out


def _norm(text, home):
    """The report with the record ids, the home folder and the symbol markers (which differ per
    package) removed, so the rest can be compared character by character."""
    text = text.replace(str(home), "<HOME>")
    text = re.sub(r"ev_[0-9a-z]+_[0-9a-f]+", "ev_ID", text)
    text = re.sub(r"\[(?:ok|x|!)\] ", "", text)
    text = re.sub(r"[^\x00-\x7f]\s*", "", text)
    return text


@pytest.mark.parametrize("mutate,rc,needle", [
    (_cut, 1, "LAST RECORD INCOMPLETE"),
    (_tamper, 1, "TAMPER DETECTED AT RECORD 0"),
])
def test_failure_report_is_the_same_on_stderr(tmp_path, mutate, rc, needle):
    mutate(_ledger(tmp_path))
    out = _run(tmp_path)
    for name, r in out.items():
        assert r.returncode == rc, name
        assert r.stdout == "", name
        assert needle in r.stderr, name
        assert "Total Records : 4" in r.stderr, name
    assert _norm(out["node"].stderr, tmp_path) == _norm(out["python"].stderr, tmp_path)
    if mutate is _cut:
        assert "The first 3 of 4 records verified" in out["node"].stderr


def test_intact_chain_goes_to_stdout_with_the_count(tmp_path):
    _ledger(tmp_path)
    for name, r in _run(tmp_path).items():
        assert r.returncode == 0, name
        assert r.stderr == "", name
        assert "CHAIN INTACT" in r.stdout, name
        assert re.search(r"\b4\b", r.stdout), name
