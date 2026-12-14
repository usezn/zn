"""
_same_file tells whether a path still names the file that is open. One file reached through two different
paths is the same file; another file in the same folder is not. Only temporary folders and invented values.
"""

import os

import pytest

from zn_gate import evidence_timesketch as ts


def _two_files(tmp_path):
    first = tmp_path / "evidence.jsonl"
    other = tmp_path / "other.jsonl"
    first.write_text('{"event": "example"}\n', encoding="utf-8")
    other.write_text('{"event": "example"}\n', encoding="utf-8")
    return first, other


def _needs_file_identity(path):
    if not os.stat(path).st_ino:
        pytest.skip("this platform gives no file identity to compare")


def test_one_file_through_a_second_path_is_the_same_file(tmp_path):
    first, _ = _two_files(tmp_path)
    (tmp_path / "sub").mkdir()
    second_path = os.path.join(str(tmp_path), "sub", os.pardir, first.name)
    assert second_path != str(first)
    with open(first, "rb") as src:
        assert ts._same_file(src.fileno(), str(first)) is True
        assert ts._same_file(src.fileno(), second_path) is True


def test_one_file_through_a_symbolic_link_is_the_same_file(tmp_path):
    first, _ = _two_files(tmp_path)
    link = tmp_path / "link.jsonl"
    try:
        os.symlink(str(first), str(link))
    except (OSError, NotImplementedError, AttributeError):
        pytest.skip("this platform or user cannot create a symbolic link")
    with open(link, "rb") as src:
        assert ts._same_file(src.fileno(), str(first)) is True
    with open(first, "rb") as src:
        assert ts._same_file(src.fileno(), str(link)) is True


def test_another_file_in_the_same_folder_is_not_the_same_file(tmp_path):
    first, other = _two_files(tmp_path)
    _needs_file_identity(first)
    with open(first, "rb") as src:
        assert ts._same_file(src.fileno(), str(other)) is False
    with open(other, "rb") as src:
        assert ts._same_file(src.fileno(), str(first)) is False
