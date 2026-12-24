"""
csv_cell, sha256_file and export_plain from evidence_timesketch. Only invented values and
temporary folders.
"""
import hashlib

from zn_gate import evidence as ev
from zn_gate import evidence_timesketch as ts


def _ledger(tmp_path, records):
    p = tmp_path / "evidence.jsonl"
    for r in records:
        ev.log_evidence(r, str(p))
    return p


# ------------------------------------------------------------------ csv_cell

def test_csv_cell_quotes_comma_quote_and_newline():
    assert ts.csv_cell('a,b "c"\nd') == '"a,b ""c""\nd"'


def test_csv_cell_plain_value_is_only_wrapped_in_quotes():
    assert ts.csv_cell("allow") == '"allow"'
    assert ts.csv_cell("") == '""'


# ------------------------------------------------------------------ sha256_file

def test_sha256_file_matches_hashlib(tmp_path):
    data = b"example line one\nexample line two\n" * 100
    p = tmp_path / "sample.bin"
    p.write_bytes(data)
    assert ts.sha256_file(str(p)) == hashlib.sha256(data).hexdigest()


def test_sha256_file_of_empty_file(tmp_path):
    p = tmp_path / "empty.bin"
    p.write_bytes(b"")
    assert ts.sha256_file(str(p)) == hashlib.sha256(b"").hexdigest()


# ------------------------------------------------------------------ export_plain

def test_export_plain_jsonl_has_one_line_per_record(tmp_path):
    p = _ledger(tmp_path, [{"verdict": "allow", "tool_name": "a"}, {"verdict": "block", "tool_name": "b"},
                           {"verdict": "allow", "tool_name": "c"}])
    res = ts.export_plain(str(p), "jsonl")
    assert res["format"] == "jsonl"
    assert res["valid"] is True and res["total"] == 3
    assert len(res["content"].splitlines()) == 3
    assert res["content"] == p.read_text(encoding="utf-8")


def test_export_plain_csv_has_header_and_one_row_per_record(tmp_path):
    p = _ledger(tmp_path, [{"verdict": "allow", "tool_name": "a"}, {"verdict": "block", "tool_name": "b"}])
    res = ts.export_plain(str(p), "csv")
    lines = res["content"].splitlines()
    assert len(lines) == 3
    assert lines[0] == ",".join(ts.PLAIN_CSV_HEADERS)
    assert res["valid"] is True and res["total"] == 2
