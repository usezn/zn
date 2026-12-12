"""parse_day in the evidence pack: leap day rules, text that is not a date, and input that is not a string.
Pure function calls with invented dates, no file access."""
import pytest

from zn_gate.evidence_pack import parse_day


def test_leap_day_in_a_leap_year_is_accepted():
    assert parse_day("2028-02-29") == "2028-02-29"


@pytest.mark.parametrize("text", ["1900-02-29", "2027-02-29"])
def test_leap_day_outside_a_leap_year_is_rejected(text):
    # 1900 is divisible by 100 but not by 400; 2027 is not divisible by 4.
    assert parse_day(text) is None


@pytest.mark.parametrize("text", ["", "not a date", "2028/02/29", "28-02-29", "2028-02-29T00:00:00Z", " 2028-02-29"])
def test_text_that_is_not_a_date_gives_no_day(text):
    assert parse_day(text) is None


@pytest.mark.parametrize("value", [None, 20280229, 2028.0, b"2028-02-29", ["2028-02-29"], {"day": "2028-02-29"}])
def test_input_that_is_not_a_string_gives_no_day(value):
    assert parse_day(value) is None
