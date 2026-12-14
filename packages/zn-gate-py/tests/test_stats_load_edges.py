"""stats.load through ZN_HOME (no path argument) when the stats file is missing, empty, corrupt or not a dict.

Each case must return a fresh, usable empty dict and never raise. Temporary directories and fake counts only.
"""

import json

import pytest

from zn_gate import stats

EMPTY = {"version": 1, "days": {}, "events": {}}
FAKE_DAY = {"2026-10-14": {"hook:example-agent": {"checked": 3, "blocked": 1, "warned": 0, "redacted": 0}}}

CASES = {
    "empty": b"",
    "whitespace": b" \n\t\n",
    "invalid_json": b"{not json",
    "truncated_json": b'{"version": 1, "days": {',
    "json_list": json.dumps([{"days": FAKE_DAY}]).encode("utf-8"),
    "json_null": b"null",
    "json_number": b"42",
    "utf8_bom": b"\xef\xbb\xbf" + json.dumps({"version": 1, "days": FAKE_DAY}).encode("utf-8"),
    "not_utf8": b"\xff\xfe\x80\x81",
}


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("ZN_HOME", str(tmp_path))
    return tmp_path


def test_missing_file_is_empty_and_is_not_created(home):
    assert stats.load() == EMPTY
    assert not (home / "stats.json").exists()


def test_missing_zn_home_folder_is_empty_and_is_not_created(tmp_path, monkeypatch):
    monkeypatch.setenv("ZN_HOME", str(tmp_path / "absent"))
    assert stats.load() == EMPTY
    assert not (tmp_path / "absent").exists()


@pytest.mark.parametrize("content", list(CASES.values()), ids=list(CASES))
def test_unreadable_content_is_empty(home, content):
    (home / "stats.json").write_bytes(content)
    assert stats.load() == EMPTY


@pytest.mark.parametrize("content", list(CASES.values()), ids=list(CASES))
def test_file_is_left_as_it_was(home, content):
    (home / "stats.json").write_bytes(content)
    stats.load()
    assert (home / "stats.json").read_bytes() == content


def test_bom_file_drops_its_counts(home):
    (home / "stats.json").write_bytes(CASES["utf8_bom"])
    assert stats.load()["days"] == {}
    assert stats.summary(days=90)["total"]["checked"] == 0


def test_empty_result_is_usable_and_fresh_each_call(home):
    first = stats.load()
    first["days"]["2026-10-14"] = {"hook:example-agent": {"checked": 1}}
    first["events"]["example"] = 1
    first["version"] = 99
    assert stats.load() == EMPTY


def test_explicit_path_wins_over_zn_home(home, tmp_path_factory):
    (home / "stats.json").write_text(json.dumps({"version": 1, "days": FAKE_DAY}), encoding="utf-8")
    other = tmp_path_factory.mktemp("other") / "stats.json"
    other.write_text("[]", encoding="utf-8")
    assert stats.load(str(other)) == EMPTY
    assert stats.load()["days"] == FAKE_DAY
