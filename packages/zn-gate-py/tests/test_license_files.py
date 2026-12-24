"""The package declares its license with PEP 639 fields, and every license-files pattern matches a file next to
pyproject.toml (a pattern that matches nothing makes the build fail). The file is the repository's MIT license."""
import glob
import os
import re

PKG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(os.path.dirname(PKG))


def _pyproject():
    with open(os.path.join(PKG, "pyproject.toml"), encoding="utf-8") as f:
        return f.read()


def test_license_is_an_spdx_expression():
    text = _pyproject()
    assert re.search(r'^license = "MIT"$', text, re.M)
    assert "License :: OSI Approved" not in text


def test_every_license_files_pattern_matches_a_file_in_the_package():
    m = re.search(r"^license-files = \[([^\]]*)\]$", _pyproject(), re.M)
    assert m, "license-files is declared"
    patterns = re.findall(r'"([^"]+)"', m.group(1))
    assert patterns
    for p in patterns:
        assert glob.glob(os.path.join(PKG, p)), p


def test_package_license_is_the_repository_license():
    with open(os.path.join(PKG, "LICENSE"), encoding="utf-8") as f:
        pkg = f.read()
    assert pkg.startswith("MIT License")
    root = os.path.join(ROOT, "LICENSE")
    if os.path.exists(root):
        with open(root, encoding="utf-8") as f:
            assert f.read() == pkg
