"""Text serialised as JSON (the evidence preview of a tool call's arguments): a secret that starts a line or
follows a tab is preceded by the two characters of the escape, so it must still be redacted. Fake values only.
The Node.js package reads the same fixture (test/redact_json_escape.test.js)."""
import hashlib
import json
from pathlib import Path

import pytest

from zn_gate import evidence
from zn_gate.rules import redact_secrets

FIXTURE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "redact_json_escape_cases.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES["cases"], ids=lambda c: c["name"])
def test_redact_secrets_masks_it(case):
    out = redact_secrets(case["input"])[0]
    assert case["secret"] not in out, out
    assert case["keep"] in out, out
    assert "[REDACTED_" in out, out


@pytest.mark.parametrize("case", CASES["negatives"], ids=lambda c: c["name"])
def test_redact_secrets_leaves_it_alone(case):
    assert redact_secrets(case["input"])[0] == case["input"]


def test_preview_of_object_payload_and_json_text_hides_a_secret_at_line_start():
    key = "AKIAIOSFODNN7EXAMPLE"
    obj = {"text": "line one\n" + key, "nested": {"list": ["x\n" + key]}}
    text = json.dumps(obj, separators=(",", ":"))
    for raw, as_str in ((obj, text), (text, text), ({"a": "b\n" + key}, json.dumps({"a": "b\n" + key}, separators=(",", ":")))):
        preview = evidence._preview_of(raw, as_str)
        assert key not in preview, preview
        assert "[REDACTED_AWS_KEY]" in preview, preview


def test_payload_hash_is_still_the_hash_of_the_unredacted_json():
    obj = {"text": "line one\nAKIAIOSFODNN7EXAMPLE"}
    rec = evidence._build_record({"agent": "t", "phase": "tool-call", "tool_name": "x", "payload": obj, "verdict": "allow"}, "0" * 64)
    want = hashlib.sha256(json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
    assert rec["payload_sha256"] == want
    assert "AKIAIOSFODNN7EXAMPLE" not in rec["payload_preview"]


def test_a_colored_secret_at_the_start_of_a_line_of_json_text_is_masked():
    key = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"
    for value in ("x\n\x1b[31m" + key + "\x1b[0m", "x\n" + key[:9] + "\x1b[1m" + key[9:], "x\t" + key[:9] + "\u200b" + key[9:]):
        obj = {"text": value}
        text = json.dumps(obj, ensure_ascii=False)
        for out in (redact_secrets(text)[0], evidence._preview_of(obj, text), evidence._preview_of(text, text)):
            assert key[:9] not in out and key[9:] not in out, out
            assert "[REDACTED_" in out, out
