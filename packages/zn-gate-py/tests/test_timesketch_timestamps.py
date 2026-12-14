"""
timesketch_micros: UTC times ending in Z become microseconds since the epoch; a time with a
timezone offset, a date that does not exist or a malformed string gives ''.
Expected values come from datetime, so the test does not repeat the module's arithmetic.
"""
from datetime import datetime, timedelta, timezone

import pytest

from zn_gate.evidence_timesketch import timesketch_micros

EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def _micros(*args):
    dt = datetime(*args, tzinfo=timezone.utc)
    return str((dt - EPOCH) // timedelta(microseconds=1))


# ------------------------------------------------------------------ UTC (Z) timestamps

@pytest.mark.parametrize("text, expected", [
    ("1970-01-01T00:00:00Z", "0"),
    ("1970-01-01T00:00:01Z", "1000000"),
    ("1969-12-31T23:59:59Z", "-1000000"),
    ("2026-12-10T08:15:30Z", _micros(2026, 12, 10, 8, 15, 30)),
    ("2026-12-10T08:15:30.5Z", _micros(2026, 12, 10, 8, 15, 30, 500000)),
    ("2026-12-10T08:15:30.123Z", _micros(2026, 12, 10, 8, 15, 30, 123000)),
    ("2026-12-10T08:15:30.000001Z", _micros(2026, 12, 10, 8, 15, 30, 1)),
    ("2026-12-31T23:59:59.999999Z", _micros(2026, 12, 31, 23, 59, 59, 999999)),
])
def test_utc_z_timestamps(text, expected):
    assert timesketch_micros(text) == expected


def test_result_is_an_integer_string():
    out = timesketch_micros("2026-06-15T12:00:00.25Z")
    assert isinstance(out, str)
    assert out == str(int(out))


# ------------------------------------------------------------------ timezone offsets

@pytest.mark.parametrize("text", [
    "2026-12-10T08:15:30+00:00",
    "2026-12-10T08:15:30-00:00",
    "2026-12-10T08:15:30+01:00",
    "2026-12-10T08:15:30-05:30",
    "2026-12-10T08:15:30.123+09:00",
    "2026-12-10T08:15:30+0100",
    "2026-12-10T08:15:30Z+01:00",
    "2026-12-10T08:15:30",
    "2026-12-10T08:15:30z",
])
def test_offsets_and_missing_z_are_not_converted(text):
    # Only the UTC form the hook writes is accepted; an offset is never shifted to UTC.
    assert timesketch_micros(text) == ""


# ------------------------------------------------------------------ leap days

@pytest.mark.parametrize("year", [1972, 2000, 2024, 2028, 2400])
def test_leap_day_in_leap_years(year):
    assert timesketch_micros(f"{year}-02-29T00:00:00Z") == _micros(year, 2, 29)
    # The day after the leap day is exactly one day later.
    assert int(timesketch_micros(f"{year}-03-01T00:00:00Z")) - int(
        timesketch_micros(f"{year}-02-29T00:00:00Z")) == 86400 * 1000000


@pytest.mark.parametrize("year", [1900, 2023, 2025, 2100, 2200])
def test_leap_day_in_common_years_is_empty(year):
    assert timesketch_micros(f"{year}-02-29T00:00:00Z") == ""
    assert timesketch_micros(f"{year}-02-28T23:59:59Z") == _micros(year, 2, 28, 23, 59, 59)


def test_february_30_is_empty_even_in_a_leap_year():
    assert timesketch_micros("2024-02-30T00:00:00Z") == ""


# ------------------------------------------------------------------ malformed strings

@pytest.mark.parametrize("text", [
    "",
    " ",
    "not a date",
    "2026-12-10",
    "2026-12-10T08:15Z",
    "2026-12-10 08:15:30Z",
    "2026/12/10T08:15:30Z",
    "26-12-10T08:15:30Z",
    "2026-1-10T08:15:30Z",
    "2026-12-10T8:15:30Z",
    "2026-12-10T08:15:30.Z",
    "2026-12-10T08:15:30.1234567Z",
    " 2026-12-10T08:15:30Z",
    "2026-12-10T08:15:30Z ",
    "2026-12-10T08:15:30Z\n",
    "+2026-12-10T08:15:30Z",
    "2026-13-10T08:15:30Z",
    "2026-00-10T08:15:30Z",
    "2026-12-00T08:15:30Z",
    "2026-12-32T08:15:30Z",
    "2026-11-31T08:15:30Z",
    "2026-12-10T24:00:00Z",
    "2026-12-10T08:60:00Z",
    "2026-12-10T08:15:60Z",
    "1765354530",
])
def test_malformed_strings_return_empty(text):
    assert timesketch_micros(text) == ""


@pytest.mark.parametrize("value", [None, 0, 1765354530, 1.5, True, b"2026-12-10T08:15:30Z", [], {}])
def test_non_string_values_return_empty(value):
    assert timesketch_micros(value) == ""
