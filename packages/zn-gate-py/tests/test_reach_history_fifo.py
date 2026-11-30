"""A named pipe inside the home folder is skipped by the history scan, never opened for reading."""

import os
import subprocess
import sys
import time

import pytest

from zn_gate import reach_history


@pytest.mark.skipif(sys.platform == "win32", reason="no named pipes on Windows")
def test_history_returns_with_a_pipe_in_the_session_folder(tmp_path):
    home = tmp_path / "example-home"
    folder = home / ".claude" / "projects" / "example"
    folder.mkdir(parents=True)
    if subprocess.run(["mkfifo", str(folder / "session.jsonl")]).returncode != 0:
        pytest.skip("mkfifo not available")
    start = time.monotonic()
    result = reach_history.history(home=str(home), env={}, max_seconds=10)
    assert time.monotonic() - start < 8
    assert isinstance(result["findings"], list)
