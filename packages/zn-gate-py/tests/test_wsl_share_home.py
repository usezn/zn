"""WSL file share cases for the text rules, static only: strings fed to evaluate(), nothing run or read.
A Linux home of WSL reached from Windows through the WSL file share (\\\\wsl$\\<distro>\\home\\<name>,
\\\\wsl.localhost\\..., and \\root for root) keeps the zn folder and registry token rules of a home folder, and a
project under it stays readable. Same inputs and verdicts as the Node rules (test/rules_wsl_share_home.test.js)."""

import pytest

from zn_gate.rules import evaluate

HOMES = [
    "\\\\wsl$\\Ubuntu\\home\\pposix",
    "\\\\wsl.localhost\\Ubuntu\\home\\pposix",
    "\\\\wsl$\\Ubuntu\\root",
    "//wsl$/Ubuntu/home/pposix",
    "//wsl.localhost/Ubuntu/root",
    "\\\\WSL$\\Ubuntu\\HOME\\pposix",
]


def blocked(text):
    return evaluate(text).verdict == "block"


def sep(home):
    return "/" if home.startswith("//") else "\\"


@pytest.mark.parametrize("home", HOMES)
@pytest.mark.parametrize("name", [".npmrc", ".pypirc", ".NPMRC"])
def test_registry_tokens_of_a_wsl_home_are_refused(home, name):
    assert blocked("cat " + home + sep(home) + name)


@pytest.mark.parametrize("home", HOMES)
@pytest.mark.parametrize("rel", [".zn", ".zn/config.json", ".ZN/vault/secrets.age"])
def test_zn_folder_of_a_wsl_home_is_refused(home, rel):
    s = sep(home)
    assert blocked("cat " + home + s + rel.replace("/", s))


@pytest.mark.parametrize("home", HOMES)
@pytest.mark.parametrize("rel", ["proj/.npmrc", "proj/.pypirc", "proj/.zn/notes.txt", "proj/notes.txt", "notes.txt"])
def test_project_files_under_a_wsl_home_are_not_refused(home, rel):
    s = sep(home)
    assert not blocked("cat " + home + s + rel.replace("/", s))


@pytest.mark.parametrize("text", [
    "cat \\\\wsl$\\Ubuntu\\srv\\app\\.npmrc",
    "cat \\\\wsl$\\Ubuntu\\home\\.zn\\x",
    "cat \\\\server\\share\\home\\pposix\\.npmrc",
])
def test_other_share_folders_are_not_refused(text):
    assert not blocked(text)
