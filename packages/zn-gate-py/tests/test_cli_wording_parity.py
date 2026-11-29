"""
Shared CLI events print the same message and exit with the same code in the
Python package and in the npm package. The table mirrors
test/cli_wording_parity.test.js on the Node side.
"""
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

NODE = shutil.which("node")
ROOT = Path(__file__).resolve().parents[2]
NODE_CLI = ROOT / "zn-gate" / "bin" / "cli.js"
SRC = Path(__file__).resolve().parents[1] / "src"

pytestmark = pytest.mark.skipif(
    NODE is None or not NODE_CLI.is_file(), reason="Node CLI not available"
)

# [name, argv (the scan folder is {scan}), exit code, first stderr line]
EVENTS = [
    ("analyze without text", ["analyze"], 2,
     'Error: Please provide text to analyze: zn-gate analyze "<text>"'),
    ("scan with an unknown --format", ["scan", "{scan}", "--format", "xml"], 2,
     "Error: --format for scan must be text, json or github"),
    ("analyze with an unknown --long-input", ["analyze", "hello", "--long-input", "bogus"], 2,
     "Error: --long-input needs windows or off"),
    ("stats --days 0", ["stats", "--days", "0"], 2,
     "Error: --days must be between 1 and 90"),
    ("stats --days 91", ["stats", "--days", "91"], 2,
     "Error: --days must be between 1 and 90"),
    ("stats --days with a word", ["stats", "--days", "abc"], 2,
     "Error: --days must be between 1 and 90"),
]


def _env(home):
    env = dict(os.environ, PYTHONPATH=str(SRC), NO_COLOR="1")
    env.update(HOME=str(home), USERPROFILE=str(home), ZN_HOME=str(home / ".zn"))
    env.pop("ZN_STATS", None)
    return env


def _argv(args, scan):
    return [scan if a == "{scan}" else a for a in args]


@pytest.mark.parametrize("name,args,code,message", EVENTS, ids=[e[0] for e in EVENTS])
def test_python_and_node_agree_on_code_and_message(tmp_path, name, args, code, message):
    home = tmp_path / "home"
    home.mkdir()
    scan = str(tmp_path)
    node = subprocess.run(
        [NODE, str(NODE_CLI), *_argv(args, scan)],
        capture_output=True, text=True, env=_env(home), timeout=60,
    )
    py = subprocess.run(
        [sys.executable, "-m", "zn_gate.cli", *_argv(args, scan)],
        capture_output=True, text=True, env=_env(home), timeout=60,
    )
    assert node.returncode == py.returncode == code
    assert node.stderr.split("\n")[0] == py.stderr.split("\n")[0] == message


def test_secret_is_flagged_not_allowed_in_python_test(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    py = subprocess.run(
        [sys.executable, "-m", "zn_gate.cli", "test", "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE"],
        capture_output=True, text=True, env=_env(home), timeout=60,
    )
    assert py.returncode == 1
    assert "Verdict: FLAGGED" in py.stdout
    assert "Verdict: ALLOW" not in py.stdout
