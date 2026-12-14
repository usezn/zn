"""evidence_pack._pack_line: the bytes written for one record of an evidence pack. Without the payload preview
the key is dropped and the other keys keep their order, with it the original bytes come back, a line that is not
a JSON object is copied as it is, and the ocsf format gives one JSON line. Only invented values."""
import json

from zn_gate.evidence_pack import _pack_line
from zn_gate.evidence_timesketch import ocsf_event

REC = {
    "id": "ev_test_1",
    "timestamp": "2026-11-01T10:00:00.000Z",
    "tool_name": "shell",
    "payload_preview": "echo example",
    "verdict": "block",
    "rule": "example-rule",
}
CHUNK = json.dumps(REC, separators=(",", ":")).encode("utf-8")


def test_without_preview_drops_payload_preview_and_keeps_key_order():
    out = _pack_line("jsonl", CHUNK, dict(REC), False, 0, True)
    assert out.endswith(b"\n")
    assert out.count(b"\n") == 1
    parsed = json.loads(out.decode("utf-8"))
    assert "payload_preview" not in parsed
    assert list(parsed) == ["id", "timestamp", "tool_name", "verdict", "rule"]
    assert parsed == {k: v for k, v in REC.items() if k != "payload_preview"}


def test_without_preview_and_no_preview_key_returns_original_bytes():
    rec = {k: v for k, v in REC.items() if k != "payload_preview"}
    chunk = b'{"id": "ev_test_2",  "verdict": "allow"}'
    assert _pack_line("jsonl", chunk, rec, False, 0, True) == chunk + b"\n"


def test_with_preview_returns_original_bytes_and_newline():
    chunk = b'{"id":"ev_test_1", "payload_preview":"echo example"}'
    out = _pack_line("jsonl", chunk, {"id": "ev_test_1", "payload_preview": "echo example"}, True, 0, True)
    assert out == chunk + b"\n"


def test_record_that_is_not_a_json_object_is_passed_through():
    chunk = b"not json at all"
    assert _pack_line("jsonl", chunk, None, False, 3, False) == chunk + b"\n"
    assert _pack_line("jsonl", b"[1,2,3]", None, False, 4, True) == b"[1,2,3]\n"


def test_ocsf_format_returns_one_json_line():
    out = _pack_line("ocsf", CHUNK, dict(REC), False, 5, True)
    assert out.endswith(b"\n")
    assert out.count(b"\n") == 1
    event = json.loads(out.decode("utf-8"))
    assert event == ocsf_event(dict(REC), 5, True, False)
    assert event["class_uid"] == 2004
    assert "echo example" not in out.decode("utf-8")


def test_ocsf_format_with_preview_matches_ocsf_event():
    out = _pack_line("ocsf", CHUNK, dict(REC), True, 0, False)
    assert out.count(b"\n") == 1 and out.endswith(b"\n")
    assert json.loads(out.decode("utf-8")) == ocsf_event(dict(REC), 0, False, True)
