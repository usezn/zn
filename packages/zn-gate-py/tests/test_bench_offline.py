"""The two Python benchmarks run offline, in a tiny mode, and print their method and machine."""
import json
import os
import subprocess
import sys

import pytest

BENCH_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "bench"))

pytestmark = pytest.mark.skipif(
    not os.path.isdir(BENCH_DIR), reason="bench/ is not part of this source tree (for example an sdist)"
)

# Runs the script with every network entry point replaced by a failure, so a stray call fails the test.
_NO_NET_RUNNER = """
import runpy, socket, sys
def _blocked(*a, **k):
    raise RuntimeError("network access attempted by the benchmark")
socket.socket.connect = _blocked
socket.create_connection = _blocked
socket.getaddrinfo = _blocked
script = sys.argv[1]
sys.argv = sys.argv[1:]
runpy.run_path(script, run_name="__main__")
"""


def _run(script, args, tmp_path):
    env = {k: v for k, v in os.environ.items() if not k.startswith("ZN_BENCH_")}
    env["PYTHONPATH"] = os.pathsep.join(
        [os.path.join(BENCH_DIR, "..", "packages", "zn-gate-py", "src"), env.get("PYTHONPATH", "")]
    )
    return subprocess.run(
        [sys.executable, "-c", _NO_NET_RUNNER, os.path.join(BENCH_DIR, script), *args],
        capture_output=True, text=True, timeout=120, env=env, cwd=str(tmp_path),
    )


def _check_method_and_machine(out):
    assert "Method:" in out
    assert "Machine:" in out
    for label in ("CPU", "Cores", "OS", "Python", "Timestamp"):
        assert f"  {label}" in out, label
    # The machine block must not leak a host name, user name or path.
    import getpass
    import socket as _socket
    assert _socket.gethostname() not in out
    assert getpass.getuser() not in out
    assert os.path.expanduser("~") not in out


def test_bench_a2a_tiny_offline(tmp_path):
    out_file = tmp_path / "a2a.json"
    res = _run("bench_a2a.py", ["2", "--seed", "7", "--out", str(out_file)], tmp_path)
    assert res.returncode == 0, res.stdout + res.stderr
    _check_method_and_machine(res.stdout)
    assert "seed=7" in res.stdout
    data = json.loads(out_file.read_text(encoding="utf-8"))
    assert data["seed"] == 7 and data["total_evaluated"] > 0
    assert set(data["machine"]) >= {"cpu_model", "cpu_cores", "os", "python", "timestamp_utc"}


def test_bench_a2a_corpus_is_deterministic(tmp_path):
    a, b = tmp_path / "a.json", tmp_path / "b.json"
    for out in (a, b):
        assert _run("bench_a2a.py", ["1", "--seed", "11", "--out", str(out)], tmp_path).returncode == 0
    da, db = json.loads(a.read_text()), json.loads(b.read_text())
    for key in ("total_evaluated", "attacks_blocked", "false_positives", "recall_pct", "fpr_pct"):
        assert da[key] == db[key]


def test_bench_latency_tiny_offline_skips_cloud(tmp_path):
    out_file = tmp_path / "latency.json"
    res = _run("bench_latency_vs_cloud.py", ["--n", "50", "--seed", "7", "--out", str(out_file)], tmp_path)
    assert res.returncode == 0, res.stdout + res.stderr
    _check_method_and_machine(res.stdout)
    assert "Cloud leg           : skipped" in res.stdout
    data = json.loads(out_file.read_text(encoding="utf-8"))
    assert data["cloud_leg"]["status"] == "skipped"
    assert data["total_evaluations"] == 100


def test_bench_latency_cloud_flag_without_endpoint_makes_no_call(tmp_path):
    out_file = tmp_path / "latency.json"
    res = _run("bench_latency_vs_cloud.py", ["--n", "50", "--cloud", "--out", str(out_file)], tmp_path)
    assert res.returncode == 0, res.stdout + res.stderr
    assert json.loads(out_file.read_text(encoding="utf-8"))["cloud_leg"]["status"] == "skipped"
