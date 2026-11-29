"""zn-gate stats: a missing file says nothing is recorded; a file that exists but cannot be read says so on stderr."""

import datetime
import json
import sys
from unittest import mock

import pytest

from zn_gate import cli


def _run(argv, capsys):
    with mock.patch.object(sys, "argv", ["zn-gate", *argv]):
        code = cli.main()
    captured = capsys.readouterr()
    return code, captured.out, captured.err


def _today():
    return datetime.datetime.now(datetime.timezone.utc).date().isoformat()


@pytest.fixture(autouse=True)
def _home(tmp_path, monkeypatch):
    monkeypatch.setenv("ZN_HOME", str(tmp_path))
    return tmp_path


def test_missing_file_says_nothing_recorded_with_no_error(capsys):
    code, out, err = _run(["stats"], capsys)
    assert code == 0
    assert "Nothing recorded yet" in out
    assert err == ""


@pytest.mark.parametrize("content", ["", "not json", "[]", '"text"', "NaN"])
def test_damaged_file_says_it_could_not_be_read(_home, capsys, content):
    (_home / "stats.json").write_text(content, encoding="utf-8")
    code, out, err = _run(["stats"], capsys)
    assert code == 0
    assert out == ""
    assert err.startswith("zn-gate: could not read ")
    assert err.endswith("stats.json (unsupported or damaged format); nothing to show\n")
    assert "Nothing recorded yet" not in err


def test_newer_version_says_it_could_not_be_read_and_shows_no_counts(_home, capsys):
    counts = {"checked": 9, "blocked": 0, "warned": 0, "redacted": 0}
    data = {"version": 99, "days": {_today(): {"agent:claude": counts}}, "events": {}}
    (_home / "stats.json").write_text(json.dumps(data), encoding="utf-8")
    code, out, err = _run(["stats"], capsys)
    assert code == 0
    assert out == ""
    assert "could not read" in err
    code, out, err = _run(["stats", "--json"], capsys)
    assert code == 0
    assert json.loads(out)["days"] == 30
    assert json.loads(out)["total"]["checked"] == 0
    assert "could not read" in err


def test_valid_file_shows_its_counts_with_no_error(_home, capsys):
    counts = {"checked": 4, "blocked": 1, "warned": 0, "redacted": 0}
    data = {"version": 1, "days": {_today(): {"agent:claude": counts}}, "events": {}}
    (_home / "stats.json").write_text(json.dumps(data), encoding="utf-8")
    code, out, err = _run(["stats"], capsys)
    assert code == 0
    assert err == ""
    assert "4 events checked" in out
