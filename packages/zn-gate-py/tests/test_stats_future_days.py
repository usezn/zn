"""Days written under a wrong clock are not counted, the same rule as the npm package (lib/stats.js isFutureDay).

A day up to one day ahead of today still counts (time zones and a clock a few hours fast). A day further ahead
is skipped, and so is a far-future day, whatever the window.
"""

import datetime
import json

import pytest

from zn_gate import stats

TODAY = datetime.date(2026, 10, 14)


def one(n):
    return {"hook:claude-code": {"checked": n, "blocked": 0, "warned": 0, "redacted": 0}}


def day(offset):
    return (TODAY + datetime.timedelta(days=offset)).isoformat()


@pytest.fixture
def stats_file(tmp_path):
    path = tmp_path / "stats.json"
    path.write_text(json.dumps({"version": 1, "days": {
        day(-1): one(10),
        day(0): one(100),
        day(1): one(1000),
        day(2): one(10000),
        "2027-06-01": one(100000),
    }, "events": {}}))
    return str(path)


def test_day_one_ahead_counts_and_later_days_do_not(stats_file):
    s = stats.summary(days=30, now=TODAY, path=stats_file)
    assert s["total"]["checked"] == 10 + 100 + 1000
    assert s["since"] == day(-1)


def test_future_days_do_not_count_in_a_one_day_window(stats_file):
    s = stats.summary(days=1, now=TODAY, path=stats_file)
    assert s["total"]["checked"] == 100 + 1000


def test_future_days_do_not_leak_into_by_key_or_detections(tmp_path):
    path = tmp_path / "stats.json"
    path.write_text(json.dumps({"version": 1, "days": {
        "2027-06-01": {"hook:codex": {"checked": 5, "blocked": 0, "warned": 0, "redacted": 0,
                                      "detections": {"AWS_KEY": 5}}},
    }, "events": {}}))
    s = stats.summary(days=30, now=TODAY, path=str(path))
    assert s["total"]["checked"] == 0
    assert s["byKey"] == {}
    assert s["detections"] == {}
    assert s["since"] is None
    assert "Nothing recorded yet" in stats.render(s)
