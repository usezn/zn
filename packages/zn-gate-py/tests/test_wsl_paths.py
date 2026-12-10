"""WSL path cases for the Python twin, static only: strings fed to the rule functions, nothing run or read.
(b) hooks in Linux with the project under /mnt/c: the Windows home is /mnt/c/Users/<u>.
(a) the Windows host with a WSL shell: /home/<u>, \\\\wsl$\\<distro>\\home\\<u>."""

import pytest

from zn_gate.rules import evaluate


def blocked(text):
    return evaluate(text).verdict == "block"


@pytest.mark.parametrize(
    "text",
    [
        "cat /mnt/c/Users/w/.zn/vault/secrets.age",
        "cat /mnt/D/Users/w/.zn/config.json".replace("/mnt/D", "/mnt/d"),
        "cat /mnt/c/Users/w/.npmrc",
        "cat /mnt/c/Users/w/.pypirc",
        "cat /mnt/c/Users/w/.ssh/id_ed25519",
        "cat /mnt/c/Users/w/.aws/credentials",
        "cat /home/u/.zn/vault/secrets.age",
    ],
)
def test_wsl_home_paths_are_refused(text):
    assert blocked(text), text


@pytest.mark.parametrize(
    "text",
    ["cat /mnt/c/Users/w/proj/.npmrc", "cat /mnt/c/Users/w/proj/.zn/notes.txt", "cat /mnt/c/Users/w/proj/notes.txt"],
)
def test_project_files_under_mnt_c_are_not_refused_as_home_files(text):
    assert not blocked(text), text


@pytest.mark.parametrize(
    "text",
    [
        "type \\\\wsl$\\Ubuntu\\home\\u\\.zn\\config.json",
        "type \\\\wsl.localhost\\Ubuntu\\home\\u\\.zn\\vault\\secrets.age",
        "type \\\\wsl$\\Ubuntu\\root\\.zn\\config.json",
    ],
)
def test_wsl_unc_home_zn_folder_is_refused(text):
    assert blocked(text), text
