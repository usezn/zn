"""scan lists findings in the same order as the npm package, and the evidence stats screen has the same fields."""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from zn_gate import cli

NODE = shutil.which("node")
NODE_CLI = Path(__file__).resolve().parents[2] / "zn-gate" / "bin" / "cli.js"
SRC = Path(__file__).resolve().parents[1] / "src"
needs_node = pytest.mark.skipif(NODE is None or not NODE_CLI.is_file(), reason="Node CLI not available")

FAKE_KEY = "AKIA" + "IOSFODNN7EXAMPLE"


def _make_tree(root: Path) -> None:
    (root / "sub").mkdir()
    (root / "sub.txt").write_text("key=" + FAKE_KEY + "\n", encoding="utf-8")
    for rel in (".env", "README.md", "notes.md", "sub/a.md", "sub/B.md", "zeta.md", "\u00e9clair.md"):
        (root / rel).write_text("aws_access_key_id=" + FAKE_KEY + "\n", encoding="utf-8")


def _run(cmd, home: Path, *args):
    env = dict(os.environ, PYTHONPATH=str(SRC), NO_COLOR="1", HOME=str(home), USERPROFILE=str(home), ZN_HOME=str(home))
    return subprocess.run([*cmd, *args], capture_output=True, text=True, env=env, timeout=60, cwd=str(home))


def _py(home, *args):
    return _run([sys.executable, "-m", "zn_gate.cli"], home, *args)


def _node(home, *args):
    return _run([NODE, str(NODE_CLI)], home, *args)


def test_scan_order_key_is_byte_order_depth_first(tmp_path):
    base = tmp_path
    paths = [base / "sub.txt", base / "sub" / "z.md", base / "README.md", base / ".env", base / "\u00e9.md", base / "sub" / "A.md"]
    ordered = sorted(paths, key=lambda p: cli._scan_order_key(p, base))
    assert [str(p.relative_to(base)) for p in ordered] == [
        ".env", "README.md", "sub/A.md", "sub/z.md", "sub.txt", "\u00e9.md"]


def test_scan_json_lists_files_sorted(tmp_path):
    tree = tmp_path / "t"
    tree.mkdir()
    _make_tree(tree)
    home = tmp_path / "home"
    home.mkdir()
    out = _py(home, "scan", str(tree), "--format", "json")
    files = [v["file"] for v in json.loads(out.stdout)["threats"]]
    assert len(files) == 8
    names = [os.path.relpath(f, str(tree)).replace(os.sep, "/") for f in files]
    assert names == sorted(set(names), key=lambda n: [c.encode() for c in n.split("/")])


@needs_node
@pytest.mark.parametrize("fmt", ["text", "json", "github"])
def test_scan_order_matches_node(tmp_path, fmt):
    tree = tmp_path / "t"
    tree.mkdir()
    _make_tree(tree)
    home = tmp_path / "home"
    home.mkdir()

    def order(res):
        # Path display differs between the two CLIs (cwd-relative or not); file names and their order must not.
        text = res.stdout
        if fmt == "json":
            text = "\n".join(t["file"] for t in json.loads(text)["threats"])
        seen = []
        for name in re.findall(r"([^\s/\\:\"=,]+\.(?:md|txt)|\.env)", text):
            if name not in seen:
                seen.append(name)
        return seen

    n = _node(home, "scan", str(tree), "--format", fmt)
    p = _py(home, "scan", str(tree), "--format", fmt)
    assert order(n), n.stdout + n.stderr
    assert order(n) == order(p)


def test_stats_screen_has_shadow_alerts_and_recent_events(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    out = _py(home, "evidence")
    assert out.returncode == 0
    for needle in ("Total Events  : 0", "Blocked Drops : 0", "Allowed Passes: 0", "Shadow Alerts : 0",
                   "Integrity     : VALID", "Recent Events (last 0):", "  No events recorded yet."):
        assert needle in out.stdout, out.stdout


def test_stats_screen_lists_recent_events(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    seed = ("from zn_gate.evidence import log_evidence\n"
            "log_evidence({'verdict': 'block', 'rule': 'example_rule', 'tool_name': 'Bash'})\n"
            "log_evidence({'verdict': 'shadow', 'rule': 'example_rule', 'tool_name': 'Bash'})\n"
            "log_evidence({'verdict': 'allow', 'tool_name': 'Read'})\n")
    env = dict(os.environ, PYTHONPATH=str(SRC), HOME=str(home), USERPROFILE=str(home), ZN_HOME=str(home))
    subprocess.run([sys.executable, "-c", seed], env=env, check=True, timeout=60)
    out = _py(home, "evidence").stdout
    assert "Total Events  : 3" in out and "Shadow Alerts : 1" in out, out
    assert "Recent Events (last 3):" in out, out
    assert re.search(r"\d\d:\d\d:\d\d \[BLOCK\] tool=Bash rule=example_rule hash=\w{10}\.\.\.", out), out
    assert re.search(r"\[SHADOW\] tool=Bash", out) and re.search(r"\[ALLOW\] tool=Read rule=none", out), out
    assert "zn-gate evidence --ui" in out


@needs_node
def test_stats_screen_empty_ledger_matches_node(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    n = _node(home, "evidence").stdout
    p = _py(home, "evidence").stdout

    def norm(text):
        return re.sub(r"\(.*[\\/]evidence[^)]*\)", "(LEDGER)", text).replace("\U0001f6e1\ufe0f", "").strip()

    nl = [x.strip() for x in norm(n).splitlines() if x.strip()]
    pl = [x.strip() for x in norm(p).splitlines() if x.strip()]
    assert [x for x in nl if "zn Evidence" not in x] == [x for x in pl if "zn Evidence" not in x]
