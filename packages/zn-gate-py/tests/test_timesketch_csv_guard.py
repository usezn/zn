"""The Timesketch CSV formula guard leaves pure numbers alone (a pre-1970 timestamp is a number) and still
guards every other cell that starts with a formula character."""

import pytest

from zn_gate.evidence_timesketch import csv_cell, timesketch_micros


def test_pre_1970_timestamp_stays_a_number():
    micros = timesketch_micros("1969-12-31T23:59:59.5Z")
    assert micros == "-500000"
    assert csv_cell(micros) == '"-500000"'


@pytest.mark.parametrize("val", ["=1+1", "+1", "-1+1", "@SUM(A1)", "-", "-x", "\t=1", "\r"])
def test_formula_cells_are_still_guarded(val):
    assert csv_cell(val) == '"' + "'" + val.replace('"', '""') + '"'


def test_plain_text_is_unchanged():
    assert csv_cell("zn-gate hook decision") == '"zn-gate hook decision"'
