"""Layouts: plain repo, git work tree, submodule, monorepo package. The Python package has no project root, vault or
project policy of its own (those are Node.js); its evidence log and stats are one per account (~/.zn or ZN_HOME), so
every layout and every sub-folder must append to the same chain without a fork or an overwrite."""
import json
import os
import shutil
import subprocess
import sys

import pytest

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src")
HAS_GIT = shutil.which("git") is not None

WRITER = (
    "import sys\n"
    "from zn_gate.evidence import log_evidence, verify_evidence_ledger\n"
    "log_evidence({'agent':'t','phase':'tool-call','tool_name':'bash','payload':sys.argv[1],'verdict':'allow',"
    "'rule':'none','confidence':1.0,'latency_us':1,'engine':'x'})\n"
    "import json\n"
    "print(json.dumps(verify_evidence_ledger()))\n"
)


def git(cwd, *args):
    subprocess.run(["git", "-c", "protocol.file.allow=always", "-c", "user.name=t", "-c", "user.email=t@example.com",
                    "-c", "commit.gpgsign=false", *args], cwd=cwd, check=True, capture_output=True)


@pytest.fixture
def layouts(tmp_path):
    base = str(tmp_path.resolve())
    repo = os.path.join(base, "repo")
    os.makedirs(os.path.join(repo, "packages", "a", "src"))
    open(os.path.join(repo, "packages", "a", "src", "x.txt"), "w").write("x")
    git(repo, "init", "-q", "-b", "main")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "first")
    lib = os.path.join(base, "lib-origin")
    os.makedirs(lib)
    open(os.path.join(lib, "y.txt"), "w").write("y")
    git(lib, "init", "-q", "-b", "main")
    git(lib, "add", "-A")
    git(lib, "commit", "-q", "-m", "lib")
    git(repo, "submodule", "add", "-q", lib, "vendor/lib")
    git(repo, "commit", "-q", "-m", "add submodule")
    wt = os.path.join(base, "wt")
    git(repo, "worktree", "add", "-q", "-b", "feature", wt)
    return {"base": base, "repo": repo, "wt": wt, "sub": os.path.join(repo, "vendor", "lib"),
            "pkg": os.path.join(repo, "packages", "a", "src"), "wtpkg": os.path.join(wt, "packages", "a", "src")}


@pytest.mark.skipif(not HAS_GIT, reason="git is not available")
def test_evidence_and_stats_are_one_per_account_in_every_layout(layouts):
    zhome = os.path.join(layouts["base"], "zn")
    env = dict(os.environ, ZN_HOME=zhome, HOME=layouts["base"], USERPROFILE=layouts["base"], PYTHONPATH=SRC)
    last = None
    for i, key in enumerate(["repo", "pkg", "wt", "wtpkg", "sub"], start=1):
        r = subprocess.run([sys.executable, "-c", WRITER, "from " + key], cwd=layouts[key], env=env,
                           capture_output=True, text=True)
        assert r.returncode == 0, r.stderr
        last = json.loads(r.stdout.strip().splitlines()[-1])
        assert last["valid"] is True and last["total"] == i
    lines = open(os.path.join(zhome, "evidence.jsonl"), encoding="utf-8").read().strip().splitlines()
    assert len(lines) == 5
    assert not os.path.exists(os.path.join(layouts["wt"], ".zn"))
    assert not os.path.exists(os.path.join(layouts["repo"], ".zn"))


@pytest.mark.skipif(not HAS_GIT, reason="git is not available")
def test_python_package_has_no_project_root_so_layout_cannot_change_a_result(layouts, monkeypatch):
    """No find-project-root in the Python package: the state folder does not depend on the folder it runs in."""
    monkeypatch.setenv("ZN_HOME", os.path.join(layouts["base"], "zn"))
    from zn_gate.stats import zn_home
    expected = zn_home()
    for key in ("repo", "pkg", "wt", "wtpkg", "sub"):
        monkeypatch.chdir(layouts[key])
        assert zn_home() == expected
