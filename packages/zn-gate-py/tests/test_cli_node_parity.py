"""The Python CLI and the Node CLI agree on the version and on basic exit codes."""
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

NODE = shutil.which("node")
NODE_CLI = Path(__file__).resolve().parents[2] / "zn-gate" / "bin" / "cli.js"
SRC = Path(__file__).resolve().parents[1] / "src"

pytestmark = pytest.mark.skipif(
    NODE is None or not NODE_CLI.is_file(), reason="Node CLI not available"
)


def _run(cmd, *args):
    env = dict(os.environ, PYTHONPATH=str(SRC), NO_COLOR="1")
    return subprocess.run(
        [*cmd, *args], capture_output=True, text=True, env=env, timeout=60
    )


def _node(*args):
    return _run([NODE, str(NODE_CLI)], *args)


def _py(*args):
    return _run([sys.executable, "-m", "zn_gate.cli"], *args)


def test_version_starts_with_the_same_name_and_number():
    node, py = _node("--version"), _py("--version")
    assert node.returncode == py.returncode == 0
    pattern = r"zn-gate \d+\.\d+\.\d+"
    node_head = re.match(pattern, node.stdout)
    py_head = re.match(pattern, py.stdout)
    assert node_head and py_head
    assert node_head.group(0) == py_head.group(0)


@pytest.mark.parametrize("flag", ["--help", "-h"])
def test_help_exits_0_in_both(flag):
    assert _node(flag).returncode == 0
    assert _py(flag).returncode == 0


def test_unknown_command_exits_1_with_the_same_message():
    node, py = _node("bogus"), _py("bogus")
    assert node.returncode == py.returncode == 1
    assert node.stderr == py.stderr
    assert "Unknown command: bogus" in py.stderr


def test_analyze_without_text_exits_1_in_both(tmp_path):
    node, py = _node("analyze"), _py("analyze")
    assert node.returncode == py.returncode == 1
    assert "Error" in py.stderr


def test_check_with_a_stray_word_exits_2_in_both():
    node, py = _node("check", "bogus"), _py("check", "bogus")
    assert node.returncode == py.returncode == 2


def test_scan_no_fail_exits_0_in_both(tmp_path):
    (tmp_path / "notes.md").write_text("AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n", encoding="utf-8")
    plain_node, plain_py = _node("scan", str(tmp_path)), _py("scan", str(tmp_path))
    assert plain_node.returncode == plain_py.returncode == 1
    node, py = _node("scan", str(tmp_path), "--no-fail"), _py("scan", str(tmp_path), "--no-fail")
    assert node.returncode == py.returncode == 0


def test_scan_no_fail_keeps_exit_1_for_a_missing_path(tmp_path):
    missing = str(tmp_path / "nope")
    assert _node("scan", missing, "--no-fail").returncode == 1
    assert _py("scan", missing, "--no-fail").returncode == 1


def test_scan_default_does_not_read_source_code_in_either(tmp_path):
    (tmp_path / "notes.md").write_text("hello world\n", encoding="utf-8")
    (tmp_path / "app.py").write_text("AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n", encoding="utf-8")
    assert _node("scan", str(tmp_path)).returncode == 0
    assert _py("scan", str(tmp_path)).returncode == 0


def test_scan_code_flag_reads_source_code_in_both(tmp_path):
    (tmp_path / "app.py").write_text("AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n", encoding="utf-8")
    assert _node("scan", str(tmp_path), "--code").returncode == 1
    assert _py("scan", str(tmp_path), "--code").returncode == 1
