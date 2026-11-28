"""stats summary ignores days after tomorrow (a wrong clock), as lib/stats.js isFutureDay does."""

import datetime
import json

from zn_gate import stats

TODAY = datetime.date(2026, 11, 28)
KEY = "hook:claude-code"


def _summary(tmp_path, days, window=30):
    path = tmp_path / "stats.json"
    path.write_text(json.dumps({"version": 1, "days": days, "events": {}}))
    return stats.summary(days=window, now=TODAY, path=str(path))


def test_a_day_after_tomorrow_is_not_counted(tmp_path):
    s = _summary(tmp_path, {"2026-11-27": {KEY: {"checked": 2}}, "2027-12-01": {KEY: {"checked": 5}}})
    assert s["total"]["checked"] == 2
    assert s["since"] == "2026-11-27"


def test_tomorrow_is_still_counted(tmp_path):
    s = _summary(tmp_path, {"2026-11-29": {KEY: {"checked": 3}}})
    assert s["total"]["checked"] == 3
    assert s["since"] == "2026-11-29"


def test_only_future_days_leave_nothing_to_count(tmp_path):
    s = _summary(tmp_path, {"2027-12-01": {KEY: {"checked": 5}}})
    assert s["total"]["checked"] == 0
    assert s["since"] is None
