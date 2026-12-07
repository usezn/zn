"""evidence, check and stats refuse an unknown option and an extra argument with exit 2 and one plain line,
in the Python CLI and in the Node CLI alike (same cases as test/cli_extra_argument_errors.test.js)."""
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

NODE = shutil.which("node")
NODE_CLI = Path(__file__).resolve().parents[2] / "zn-gate" / "bin" / "cli.js"
SRC = Path(__file__).resolve().parents[1] / "src"

CASES = [
    (["evidence", "verify"], 'unexpected argument "verify". Run zn-gate evidence --help for the options.'),
    (["evidence", "--verify", "extra"], 'unexpected argument "extra". Run zn-gate evidence --help for the options.'),
    (["evidence", "pack", "extra"], 'unexpected argument "extra". Run zn-gate evidence --help for the options.'),
    (["check", "extra"], 'unexpected argument "extra". Run zn-gate check --help for the options.'),
    (["evidence", "--bogus"], 'unknown option "--bogus". The options of zn-gate evidence are '),
    (["check", "--bogus"], 'unknown option "--bogus". '),
    (["stats", "--bogus"], 'unknown option "--bogus". The options of zn-gate stats are --days, --json.'),
]


def _run(cmd, home, args):
    env = dict(os.environ, PYTHONPATH=str(SRC), NO_COLOR="1", ZN_LOCAL_ONLY="true",
               HOME=str(home), USERPROFILE=str(home), ZN_HOME=str(home))
    return subprocess.run([*cmd, *args], capture_output=True, text=True, env=env, cwd=home, timeout=60, input="")


def _node(home, args):
    return _run([NODE, str(NODE_CLI)], home, args)


def _py(home, args):
    return _run([sys.executable, "-m", "zn_gate.cli"], home, args)


RUNNERS = [
    pytest.param(_node, id="node", marks=pytest.mark.skipif(NODE is None or not NODE_CLI.is_file(), reason="Node CLI not available")),
    pytest.param(_py, id="python"),
]


@pytest.mark.parametrize("run", RUNNERS)
@pytest.mark.parametrize("args,expected", CASES, ids=[" ".join(c[0]) for c in CASES])
def test_argument_error_is_one_plain_line_with_exit_2(run, args, expected, tmp_path):
    r = run(tmp_path, args)
    assert r.returncode == 2, r.stderr
    assert r.stdout == ""
    lines = r.stderr.rstrip("\n").split("\n")
    assert len(lines) == 1, r.stderr
    assert lines[0].startswith("zn-gate: " + expected), lines[0]
