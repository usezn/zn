"""verify decides whether the last line is a cut-off write from the bytes it has already read.

A malformed line that ends with a newline is still damage; only an unterminated last line is an
incomplete tail. Mirrors packages/zn-gate/test/evidence_verify_tail_from_read.test.js.
"""

from zn_gate import evidence
from zn_gate.evidence import _read_ledger_tail, log_evidence, verify_evidence_ledger


def _seed(tmp_path, n):
    p = str(tmp_path / "evidence.jsonl")
    for i in range(n):
        assert log_evidence({"payload": "example-%d" % i, "tool_name": "bash"}, file_path=p)
    return p


def _read(p):
    with open(p, "rb") as f:
        return f.read()


def _write(p, data):
    with open(p, "wb") as f:
        f.write(data)


def test_bytes_that_end_mid_record_are_an_incomplete_tail(tmp_path):
    p = _seed(tmp_path, 3)
    data = _read(p)
    _write(p, data[: len(data) - 30])
    lines, bad, ends_with_newline = _read_ledger_tail(p)
    assert len(lines) == 3 and not bad
    assert ends_with_newline is False
    res = verify_evidence_ledger(p)
    assert res["valid"] is False
    assert res["truncated_tail"] is True, res
    assert res["verified"] == 2 == res["broken_index"]


def test_garbage_line_ending_with_newline_is_malformed(tmp_path):
    p = _seed(tmp_path, 2)
    with open(p, "ab") as f:
        f.write(b'{"id":"ev_not json at all\n')
    assert _read_ledger_tail(p)[2] is True
    res = verify_evidence_ledger(p)
    assert res["valid"] is False
    assert "truncated_tail" not in res
    assert res["broken_index"] == 2
    assert res["error"].startswith("Malformed JSON at line 3")


def test_empty_file(tmp_path):
    p = str(tmp_path / "evidence.jsonl")
    _write(p, b"")
    assert _read_ledger_tail(p) == ([], {}, True)
    res = verify_evidence_ledger(p)
    assert res["valid"] is True, res
    assert res["total"] == 0


def test_file_that_ends_with_exactly_one_newline(tmp_path):
    p = _seed(tmp_path, 3)
    data = _read(p)
    assert data.endswith(b"\n") and not data.endswith(b"\n\n")
    lines, bad, ends_with_newline = _read_ledger_tail(p)
    assert len(lines) == 3 and not bad and ends_with_newline is True
    res = verify_evidence_ledger(p)
    assert res["valid"] is True, res
    assert res["total"] == 3


def test_verify_opens_the_log_once(tmp_path, monkeypatch):
    p = _seed(tmp_path, 2)
    data = _read(p)
    _write(p, data[: len(data) - 30])
    real = evidence.open_regular
    opens = []

    def counting(path):
        opens.append(path)
        return real(path)

    monkeypatch.setattr(evidence, "open_regular", counting)
    res = verify_evidence_ledger(p)
    assert res["truncated_tail"] is True, res
    assert opens == [p]
