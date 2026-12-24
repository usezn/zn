"""WSL path cases for the text rules, static only: strings fed to evaluate(), nothing run or read.
A Windows home reached from Linux as /mnt/<drive>/Users/<name> keeps the credential rules of a home folder, and a
project under it stays readable. Same inputs and verdicts as the Node rules (lib/rules.js)."""

import pytest

from zn_gate.rules import evaluate


def blocked(text):
    return evaluate(text).verdict == "block"


@pytest.mark.parametrize(
    "text",
    [
        "cat /mnt/c/Users/alice/.ssh/id_ed25519",
        "cat /mnt/d/Users/alice/.ssh/id_rsa",
        "cat /mnt/c/Users/alice/.aws/credentials",
        "cat /mnt/c/Users/alice/.env",
    ],
)
def test_wsl_windows_home_credentials_are_refused(text):
    assert blocked(text), text


@pytest.mark.parametrize(
    "text",
    [
        "cat /mnt/c/Users/alice/proj/.npmrc",
        "cat /mnt/c/Users/alice/src/app/.zn/notes.txt",
        "cat /mnt/c/Users/alice/proj/notes.txt",
    ],
)
def test_project_files_under_mnt_c_are_not_refused(text):
    assert not blocked(text), text
