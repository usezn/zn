"""
Direct checks of the day count used by the Timesketch export: days from 1970-01-01 to a
proleptic Gregorian date, computed with integer arithmetic only.
"""
from datetime import date

import pytest

from zn_gate import evidence_timesketch as ts

# date.toordinal() of 1970-01-01.
EPOCH_ORDINAL = 719163


@pytest.mark.parametrize(
    "year, month, day, expected",
    [
        (1970, 1, 1, 0),
        (1969, 12, 31, -1),
        (2000, 3, 1, 11017),
        (2024, 2, 29, 19782),
    ],
)
def test_days_from_civil_known_values(year, month, day, expected):
    assert ts._days_from_civil(year, month, day) == expected


def test_days_from_civil_matches_ordinal_for_first_day_of_each_month():
    for year in range(1970, 2101):
        for month in range(1, 13):
            expected = date(year, month, 1).toordinal() - EPOCH_ORDINAL
            assert ts._days_from_civil(year, month, 1) == expected, (year, month)
