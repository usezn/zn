"""
timesketch_csv_headers: the CSV header with and without the payload preview column.
No files are written; only the module constants are compared.
"""
from zn_gate import evidence_timesketch as ts


def test_default_header_equals_the_module_constant():
    headers = ts.timesketch_csv_headers()
    assert headers == list(ts.TIMESKETCH_CSV_HEADERS)
    assert ts.timesketch_csv_headers(include_preview=False) == headers
    assert "zn_payload_preview" not in headers
    assert ",".join(headers) == ts.TIMESKETCH_CSV_HEADER_LINE


def test_preview_column_goes_just_before_the_last_two_columns():
    base = list(ts.TIMESKETCH_CSV_HEADERS)
    headers = ts.timesketch_csv_headers(include_preview=True)
    assert len(headers) == len(base) + 1
    assert headers[-3] == "zn_payload_preview"
    assert headers[-2:] == ["zn_chain_index", "zn_chain_verified"]
    assert headers[:-3] == base[:-2]
    assert headers.count("zn_payload_preview") == 1


def test_result_is_a_new_list_each_call():
    before = list(ts.TIMESKETCH_CSV_HEADERS)
    for include_preview in (False, True):
        first = ts.timesketch_csv_headers(include_preview)
        second = ts.timesketch_csv_headers(include_preview)
        assert first is not ts.TIMESKETCH_CSV_HEADERS
        assert first is not second
        first.append("example_extra")
        first[0] = "changed"
        assert second[0] == "message"
    assert list(ts.TIMESKETCH_CSV_HEADERS) == before
    assert ts.timesketch_csv_headers() == before
