"""recovery_hint with a ledger path in a temporary folder: the hint names that exact
path and gives the same text every time it is called."""
import os

import pytest

from zn_gate import evidence


@pytest.mark.parametrize("os_name, verb", [("posix", "mv"), ("nt", "move")])
def test_hint_is_the_full_expected_text(tmp_path, monkeypatch, os_name, verb):
    p = str(tmp_path / "evidence.jsonl")
    damaged = os.path.join(str(tmp_path), "evidence.damaged.jsonl")
    monkeypatch.setattr(evidence.os, "name", os_name)
    assert evidence.recovery_hint(p) == (
        "To start a new log and keep the old file for review, move it aside "
        f'({verb} "{p}" "{damaged}"); the next event starts a new chain.'
    )


@pytest.mark.parametrize("os_name", ["posix", "nt"])
def test_repeated_calls_return_the_same_text(tmp_path, monkeypatch, os_name):
    p = str(tmp_path / "evidence.jsonl")
    monkeypatch.setattr(evidence.os, "name", os_name)
    first = evidence.recovery_hint(p)
    assert all(evidence.recovery_hint(p) == first for _ in range(5))


def test_hint_names_the_path_once_and_touches_no_files(tmp_path):
    p = str(tmp_path / "evidence.jsonl")
    hint = evidence.recovery_hint(p)
    evidence.recovery_hint(p)
    assert hint.count(f'"{p}"') == 1
    assert list(tmp_path.iterdir()) == []


def test_hint_keeps_a_path_with_spaces_inside_quotes(tmp_path, monkeypatch):
    folder = tmp_path / "example folder"
    p = str(folder / "evidence.jsonl")
    monkeypatch.setattr(evidence.os, "name", "posix")
    hint = evidence.recovery_hint(p)
    assert f'mv "{p}" "{os.path.join(str(folder), "evidence.damaged.jsonl")}"' in hint
    assert not folder.exists()


def test_hints_for_two_paths_differ_only_in_the_paths(tmp_path):
    a = str(tmp_path / "a" / "evidence.jsonl")
    b = str(tmp_path / "b" / "evidence.jsonl")
    hint_a = evidence.recovery_hint(a)
    hint_b = evidence.recovery_hint(b)
    assert hint_a != hint_b
    assert hint_a.replace(str(tmp_path / "a"), "X") == hint_b.replace(str(tmp_path / "b"), "X")
