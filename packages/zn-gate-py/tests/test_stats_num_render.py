"""stats._num with negative, text and float counts, and stats.render of an empty summary (fake values only)."""

import datetime
import json

import pytest

from zn_gate import stats

DAY = datetime.date(2026, 10, 14)
NOTHING = "  Nothing recorded yet. Counts are written by zn-gate's agent hooks, MCP tools and shield proxy (npm package)."
LOCAL = "  These counts stay on this machine. Sharing pseudonymous daily counts is opt-in: `npx zn-gate stats share show`."
ZERO = {"checked": 0, "blocked": 0, "warned": 0, "redacted": 0}


def empty_summary(days=30):
    return {"days": days, "since": None, "total": dict(ZERO), "byKey": {}, "detections": {}, "events": {}}


@pytest.mark.parametrize("value", [
    -3, -10 ** 20, -2.5, -1e300, " -12 ", "-1_000", None, "1e3", "12abc", "4.0",
    float("inf"), float("-inf"),
])
def test_num_negative_text_and_float_inputs_give_zero(value):
    n = stats._num(value)
    assert type(n) is int and n == 0


@pytest.mark.parametrize("value,expected", [
    (2.0, 2), (2.999, 2), (1e3, 1000), ("007", 7), ("\t9\n", 9), (b"5", 5), (bytearray(b"6"), 6),
])
def test_num_positive_text_and_float_inputs_give_a_whole_count(value, expected):
    n = stats._num(value)
    assert type(n) is int and n == expected


def test_num_always_returns_a_non_negative_int():
    values = [-7, -0.1, 0, 0.5, 3, 3.9, "-4", "4", "x", "", None, [], {}, float("nan"), float("inf"), 10 ** 30]
    for value in values:
        n = stats._num(value)
        assert type(n) is int and n >= 0, value


def test_summary_sums_mixed_fake_counts_without_going_negative(tmp_path):
    path = tmp_path / "stats.json"
    path.write_text(json.dumps({"version": 1, "events": {}, "days": {DAY.isoformat(): {
        "hook:example-agent": {"checked": "5", "blocked": -3, "warned": 2.7, "redacted": "-1",
                               "detections": {"FAKE_KEY": -2, "FAKE_TOKEN": "3"}},
        "mcp:example-client": {"checked": 1.9, "blocked": "2", "warned": "abc", "redacted": 1e400},
    }}}))
    s = stats.summary(days=1, now=DAY, path=str(path))
    assert s["total"] == {"checked": 6, "blocked": 2, "warned": 2, "redacted": 0}
    assert s["detections"] == {"FAKE_KEY": 0, "FAKE_TOKEN": 3}
    for counts in [s["total"]] + list(s["byKey"].values()):
        assert all(type(v) is int and v >= 0 for v in counts.values())


def test_render_of_an_empty_summary_prints_the_no_activity_line():
    assert stats.render(empty_summary()) == "\n".join([
        "zn-gate on this machine, last 30 days:", "", NOTHING, "", LOCAL]) + "\n"


def test_render_of_an_empty_one_day_summary_uses_singular_wording():
    text = stats.render(empty_summary(days=1))
    assert text.splitlines()[0] == "zn-gate on this machine, last 1 day:"
    assert NOTHING in text.splitlines()


def test_render_with_zero_totals_ignores_keys_detections_and_top_rules():
    s = empty_summary(days=7)
    s["since"] = DAY.isoformat()
    s["byKey"] = {"hook:example-agent": dict(ZERO)}
    s["detections"] = {"FAKE_KEY": 0}
    top = {"days": 7, "rules": [{"id": "FAKE_KEY", "name": stats.GENERIC_RULE_NAME, "count": 1}]}
    lines = stats.render(s, top).splitlines()
    assert lines == ["zn-gate on this machine, last 7 days (counting since 2026-10-14):", "", NOTHING, "", LOCAL]


def test_render_of_a_summary_from_a_missing_file_prints_the_no_activity_line(tmp_path):
    s = stats.summary(days=30, now=DAY, path=str(tmp_path / "missing" / "stats.json"))
    assert s["total"] == ZERO and s["since"] is None
    assert stats.render(s) == stats.render(empty_summary())
