"""The words of `evidence --verify`: one plain text for each outcome, never "None" or "undefined"."""
import argparse
from unittest import mock

from zn_gate import cli
from zn_gate.evidence import verify_summary


def test_success_text():
    assert verify_summary({"valid": True, "total": 3}) == "Evidence log verified: 3 records, chain intact."
    assert verify_summary({"valid": True, "total": 1}) == "Evidence log verified: 1 record, chain intact."
    assert verify_summary({"valid": True, "total": 0}) == "Evidence log verified: 0 records, chain intact."


def test_failure_text_has_the_line_and_the_next_step():
    res = {"valid": False, "total": 3, "verified": 1, "broken_index": 1,
           "error": "Broken chain link at line 2 (record None): expected abc... found def..."}
    text = verify_summary(res, "/x/.zn/evidence.jsonl")
    assert text.startswith("The evidence log was changed or damaged at line 2: it does not match the line before it. "
                           "This can be a broken file, not only tampering. To keep the old log and start a new one, move it aside: ")
    assert "evidence.damaged.jsonl" in text
    assert "None" not in text and "undefined" not in text


def test_truncated_tail_text():
    res = {"valid": False, "total": 3, "verified": 2, "broken_index": 2, "truncated_tail": True, "error": "x"}
    text = verify_summary(res, "/x/.zn/evidence.jsonl")
    assert "The last line of the evidence log is incomplete" in text and "The first 2 records verified." in text
    assert "move it aside" in text


def test_result_without_fields_never_prints_none(capsys):
    with mock.patch.object(cli, "verify_evidence_ledger", return_value={"valid": False, "error": "bad link"}):
        assert cli.cmd_evidence(argparse.Namespace(verify=True)) == 1
    cap = capsys.readouterr()
    assert cap.out == ""
    assert "changed or damaged: it does not match" in cap.err
    assert "None" not in cap.err
