"""
_csv_row: one quoted cell per plain csv header, in header order. Only invented values.
"""
from zn_gate import evidence_timesketch as ts


def test_csv_row_object_gives_one_cell_per_header_in_order():
    rec = {
        "verdict": "allow",
        "timestamp": "2026-01-02T03:04:05.000Z",
        "tool_name": "Bash",
        "latency_us": 42,
        "not_a_header": "ignored",
    }
    row = ts._csv_row(rec)
    expected = []
    for header in ts.PLAIN_CSV_HEADERS:
        if header == "timestamp":
            expected.append('"2026-01-02T03:04:05.000Z"')
        elif header == "verdict":
            expected.append('"allow"')
        elif header == "tool_name":
            expected.append('"Bash"')
        elif header == "latency_us":
            expected.append('"42"')
        else:
            expected.append('""')
    assert row == ",".join(expected)
    assert row.count(",") == len(ts.PLAIN_CSV_HEADERS) - 1
    assert "ignored" not in row


def test_csv_row_record_that_is_not_an_object_gives_empty_cells():
    empty = ",".join(['""'] * len(ts.PLAIN_CSV_HEADERS))
    assert ts._csv_row(["allow", "Bash"]) == empty
    assert ts._csv_row("timestamp,verdict") == empty


def test_csv_row_value_starting_with_equals_gets_a_single_quote():
    row = ts._csv_row({"reason": "=SUM(A1:A2)"})
    cells = row.split(",")
    assert cells[ts.PLAIN_CSV_HEADERS.index("reason")] == "\"'=SUM(A1:A2)\""
