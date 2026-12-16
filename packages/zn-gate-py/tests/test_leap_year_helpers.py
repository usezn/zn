"""The leap year rule of zn_gate.evidence_pack and zn_gate.evidence_timesketch.

Both modules keep their own copy of _is_leap. The same cases run against both
copies so they cannot drift apart: a year divisible by 4 is a leap year,
except a century year, unless that century year is divisible by 400."""

import pytest

from zn_gate import evidence_pack, evidence_timesketch

HELPERS = [
    pytest.param(evidence_pack._is_leap, id="evidence_pack"),
    pytest.param(evidence_timesketch._is_leap, id="evidence_timesketch"),
]

CASES = [
    (1900, False),
    (2100, False),
    (2000, True),
    (2400, True),
    (2024, True),
    (2026, False),
]


@pytest.mark.parametrize("is_leap", HELPERS)
@pytest.mark.parametrize("year, expected", CASES)
def test_is_leap_follows_gregorian_rule(is_leap, year, expected):
    assert is_leap(year) is expected


@pytest.mark.parametrize("year", [1900, 2000, 2024, 2026, 2100, 2400])
def test_both_copies_agree(year):
    assert evidence_pack._is_leap(year) == evidence_timesketch._is_leap(year)
