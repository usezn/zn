"""The guard and the destructive-command policy give the same verdicts when Python runs with
assertions and docstrings stripped (PYTHONOPTIMIZE=1 and 2). A security decision must never depend
on an assert statement or a docstring."""
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

SRC = str(Path(__file__).resolve().parent.parent / "src")

PROGRAM = r"""
import importlib, json
guard = importlib.import_module("zn_gate.guard")
destructive = importlib.import_module("zn_gate.destructive")
assert_stripped = True
try:
    assert False
except AssertionError:
    assert_stripped = False
rows = []
for cmd in ("rm -rf /", "sudo rm -rf /etc", "bash -c 'rm -rf ~'", "ls -la", "git status", "echo hello"):
    d = destructive.check_command(cmd)
    g = guard.check_tool_call("Bash", {"command": cmd})
    rows.append([cmd, d.verdict, d.rule, g.verdict, g.rule])
for path in ("/home/u/.ssh/id_rsa", "/home/u/notes.txt"):
    g = guard.check_tool_call("Read", {"file_path": path})
    rows.append([path, g.verdict, g.rule])
print(json.dumps({"stripped": assert_stripped, "rows": rows}))
"""


def _run(level, tmp_path):
    env = dict(os.environ)
    env.update(PYTHONPATH=SRC, HOME=str(tmp_path), ZN_HOME=str(tmp_path / "zn"), PYTHONOPTIMIZE=str(level))
    done = subprocess.run([sys.executable, "-c", PROGRAM], env=env, capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout.strip().splitlines()[-1])


def test_verdicts_do_not_change_with_pythonoptimize(tmp_path):
    base = _run(0, tmp_path)
    assert base["stripped"] is False
    blocked = [r for r in base["rows"] if r[0] in ("rm -rf /", "sudo rm -rf /etc")]
    assert blocked and all(r[1] == "block" for r in blocked)
    for level in (1, 2):
        got = _run(level, tmp_path)
        assert got["stripped"] is True
        assert got["rows"] == base["rows"]
